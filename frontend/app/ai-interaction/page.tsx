"use client";

import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { getAuthHeaders, hasAuthToken, isSessionExpiredHttpStatus, redirectToLogin } from "../lib/auth";
import { parseContentDispositionFilename } from "../lib/downloadFilename";
import { KnowledgeWorkspacePanel } from "../components/KnowledgeWorkspacePanel";
import {
  OgCustomScrollbar,
  OgScrollArea,
  OG_SCROLL_HOST_CLASS,
} from "../components/OgCustomScrollbar";
import { PdfPackagesPanel } from "../knowledge/components/PdfPackagesPanel";
import {
  emptyKbScopeCapsule,
  parseKbScopeFromSearchParams,
  readKbScopeCapsule,
  writeKbScopeCapsule,
  buildKbScopeRequestPayload,
  normalizeKbScopeCapsule,
} from "../lib/kb_scope_capsule";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileText,
  Folder,
  History,
  MoreHorizontal,
  Plus,
  ScrollText,
  Sparkles,
  Table,
  Trash2,
  Square,
  Upload,
  Wrench,
  Workflow,
  X,
} from "lucide-react";
import {
  AGENT_CHART_ACCENT_CLASS,
  BUSINESS_CHART_COLORS,
  CHART_POSITIVE_CLASS,
} from "../lib/business_chart_colors";
import AiInlineChart from "./AiInlineChart";
import AiInlineTable from "./AiInlineTable";
import AiAvatar from "./AiAvatar";
import AgentReasoningPanel from "./AgentReasoningPanel";
import AgentTracePanel from "./AgentTracePanel";
import {
  agentTraceStepsEqual,
  appendAgentTraceStep,
  buildAgentMetaFromDone,
  chatMessagesSnapshotEqual,
  hydrateChatMessage,
  mergeAssistantOnAgentDone,
  salvageHermesDraftOnStreamFail,
  traceFromLegacyStreamStatus,
  upsertAgentToolTrace,
} from "./agentTraceUtils";
import {
  mapToolProgressToTraceStep,
  shouldSkipRedundantToolCall,
} from "./agentSseTrace";
import {
  assistantMessageBubbleWrapClass,
  assistantMessageRowClass,
} from "./agentLayoutUtils";
import { normalizeAgentDisplayText, UI_AGENT, UI_REPORT_ASSISTANT } from "../lib/ui_labels";
import { useAuth } from "../contexts/AuthContext";
import { MarkdownBubble } from "./MarkdownBubble";
import TypingIndicator from "./TypingIndicator";
import type {
  AgentMeta,
  AgentTraceStep,
  AskResponse,
  ChatMessage,
  ChatSession,
  Citation,
  ComposerAttachment,
  KnowledgeCollection,
  KnowledgeOptionsResponse,
  KnowledgeTable,
  PromptConfig,
  SkillCatalogDoc,
  SkillConfig,
  ToolConfig,
  WorkflowConfig,
} from "./types";
import {
  BIG_PDF_PAGES,
  BIG_PDF_SIZE_MB,
  PROMPT_CONFIGS_LS_KEY,
  SESSIONS_LS_KEY,
  SKILL_CONFIGS_LS_KEY,
  TOOL_CONFIGS_LS_KEY,
  WF_DATA_PARSE_EXCEL_ID,
  WF_COMPETITOR_FINANCE_ID,
  COMPETITOR_FINANCE_FOLDER_ID,
  FINANCE_ANNUAL_REPORT_SKILL_ID,
  WORKFLOW_CONFIGS_LS_KEY,
} from "./constants";
import {
  resolveQuickWorkflowPicks,
  resolveQuickWorkflowChipPicks,
  SIDEBAR_HISTORY_PREVIEW,
  WORKFLOW_STATUS_LABEL,
  workflowStatusUiClass,
  type ResolvedQuickWorkflowPick,
} from "./workflowQuickPicks";
import {
  WORK_REPORT_QUICK_PICKS,
  WORK_REPORT_QUICK_PICKS_DEMOTED,
  type WorkReportQuickPick,
} from "./workReportQuickPicks";
import { extractWorkReportPublicCard } from "./workReportPublicCard";
import WorkReportResultCard from "./WorkReportResultCard";
import ReportAssistantPanel from "./ReportAssistantPanel";
import AiPanelHeaderBar from "./AiPanelHeaderBar";
import {
  deleteReportAssistantSession,
  listReportSidebarStubs,
  type ReportSidebarStub,
} from "./reportAssistantSessions";
import {
  COMPOSER_DOCK_CLASS,
  COMPOSER_INNER_CLASS,
  COMPOSER_SHELL_CLASS,
  COMPOSER_TEXTAREA_CLASS,
  adjustComposerTextareaHeight,
} from "./composerChrome";

const WORK_REPORT_SKILL_ID = "skill.finance.work_report.v1";

/** 内置工作流与 localStorage 合并：新条目插入，同 id 以本地覆盖字段 */
function mergeConfigById<T extends { id: string }>(builtins: T[], saved: T[] | null | undefined): T[] {
  if (!saved?.length) return builtins.slice();
  const sm = new Map(saved.map((x) => [x.id, x]));
  const out: T[] = [];
  for (const b of builtins) {
    const s = sm.get(b.id);
    out.push(s ? ({ ...b, ...s } as T) : b);
  }
  for (const s of saved) {
    if (!builtins.some((b) => b.id === s.id)) out.push(s);
  }
  return out;
}

function formatMb(bytes: number) {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

function sessionCreatedAt(s: ChatSession): number {
  return s.created_at ?? s.updated_at ?? 0;
}

/** 历史列表固定按创建时间排序，不用 updated_at（避免仅切换会话就顶到最上） */
function sessionModeOf(s: ChatSession): "chat" | "agent" | "report" {
  if (s.session_mode === "agent") return "agent";
  if (s.session_mode === "report") return "report";
  return "chat";
}

/**
 * 无用户消息且无附件：空白草稿可留在内存，但不进「历史对话」、不落盘。
 * 仅有助手占位/空数组仍视为 blank。
 */
function isBlankSession(s: Pick<ChatSession, "messages" | "attachments">): boolean {
  const hasUser = (s.messages || []).some(
    (m) => m.role === "user" && (m.content || "").trim(),
  );
  const atts = s.attachments;
  return !hasUser && (!atts || atts.length === 0);
}

function compareSessionsForList(a: ChatSession, b: ChatSession): number {
  return sessionCreatedAt(b) - sessionCreatedAt(a);
}

/** @deprecated use chatMessagesSnapshotEqual from agentTraceUtils */
function chatMessagesEqual(a: ChatMessage[], b: ChatMessage[]): boolean {
  return chatMessagesSnapshotEqual(a, b);
}

async function estimatePdfPages(file: File): Promise<number | null> {
  // 轻量估算：统计 PDF 内容中 `/Type /Page` 出现次数（排除 `/Type /Pages`）。
  // 只用于“大小+页数阈值分流”，不用于精确展示。
  try {
    const buf = await file.arrayBuffer();
    const text = new TextDecoder("latin1").decode(buf);
    const pages = (text.match(/\/Type\s*\/Page\b/g) || []).length;
    const pagesContainer = (text.match(/\/Type\s*\/Pages\b/g) || []).length;
    const approx = Math.max(0, pages - pagesContainer);
    return approx > 0 ? approx : null;
  } catch {
    return null;
  }
}

function formatBytes(n: number) {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function activeExcelParseSessionId(attachments: ComposerAttachment[]): string | null {
  const row = attachments.find(
    (a) =>
      a.kind === "excel_parse" &&
      a.phase === "done" &&
      typeof a.dataParseSessionId === "string" &&
      a.dataParseSessionId.trim().length > 0
  );

  return row?.dataParseSessionId?.trim() ?? null;
}

/** 与 fetch 等价的 my-documents 上传，支持 upload 进度（XHR）。 */
function uploadMyDocumentWithProgress(
  file: File,
  opts: { folderId?: string; onProgress: (pct: number) => void }
): Promise<{ doc_id?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/knowledge/my-documents/upload");
    const headers = getAuthHeaders();
    for (const [k, v] of Object.entries(headers)) {
      if (v) xhr.setRequestHeader(k, v);
    }
    let indeterminateBump = 5;
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        opts.onProgress(Math.min(100, Math.round((100 * ev.loaded) / ev.total)));
      } else {
        indeterminateBump = Math.min(90, indeterminateBump + 3);
        opts.onProgress(indeterminateBump);
      }
    };
    xhr.onload = () => {
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(xhr.responseText || "{}") as Record<string, unknown>;
      } catch {
        reject(new Error("响应解析失败"));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(typeof json.detail === "string" ? json.detail : `HTTP ${xhr.status}`));
        return;
      }
      const doc_id = typeof json.doc_id === "string" ? json.doc_id : undefined;
      resolve({ doc_id });
    };
    xhr.onerror = () => reject(new Error("网络错误"));
    xhr.onabort = () => reject(new Error("已取消"));
    const fd = new FormData();
    fd.append("file", file);
    if (opts.folderId) fd.append("folder_id", opts.folderId);
    opts.onProgress(1);
    xhr.send(fd);
  });
}

type LeftView = "chat" | "workspace" | "agent" | "report_assistant";

export default function AiInteractionPage() {
  const sp = useSearchParams();
  const { view_business_dashboard, is_admin } = useAuth();
  /** 财务 + 管理层（与经营数据可见性同源）；管理员亦可。 */
  const canUseReportAssistant = Boolean(view_business_dashboard || is_admin);
  const scopeHydratedRef = useRef(false);
  const sessionsHydratedRef = useRef(false);
  const [activeLeftView, setActiveLeftView] = useState<LeftView>("chat");
  const [workspaceTab, setWorkspaceTab] = useState<"knowledge" | "pdf_packages" | "prompts" | "skills" | "tools" | "workflows">("knowledge");
  const [showDemotedWorkReportPicks, setShowDemotedWorkReportPicks] = useState(false);
  const [startAreaHint, setStartAreaHint] = useState<string | null>(null);
  const [sessionMenuOpenId, setSessionMenuOpenId] = useState<string | null>(null);
  const [historySidebarExpanded, setHistorySidebarExpanded] = useState(false);
  const suppressNextSessionClickRef = useRef(false);
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const workspaceScrollRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [options, setOptions] = useState<KnowledgeOptionsResponse | null>(null);
  const [selectedCollectionIds, setSelectedCollectionIds] = useState<string[]>([]);
  const [selectedTableIds, setSelectedTableIds] = useState<string[]>([]);
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);

  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef<ChatMessage[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  /** Agent/对话流式期间跳过 session 写回，结束后再 flush，避免 setSessions 与高频 setMessages 叠加触发 depth 循环 */
  const panelStreamingRef = useRef(false);
  const [agentLoading, setAgentLoading] = useState(false);
  const agentRunIdRef = useRef<string | null>(null);
  const agentAbortRef = useRef<AbortController | null>(null);
  const agentDeferDraftRef = useRef(false);
  const agentReplacedReplyRef = useRef("");
  const [hermesSessionId, setHermesSessionId] = useState<string | null>(null);
  const hermesSessionIdRef = useRef<string | null>(null);
  useEffect(() => {
    hermesSessionIdRef.current = hermesSessionId;
  }, [hermesSessionId]);
  const [agentMode, setAgentMode] = useState<import("./types").AgentMode>("standard");
  /** 深度档「写库」UI 暂禁（产品侧未开放 MCP 写库） */
  const agentKbWriteUiEnabled = false;
  const [allowKbWrite, setAllowKbWrite] = useState(false);
  useEffect(() => {
    if (agentMode !== "deep" || !agentKbWriteUiEnabled) setAllowKbWrite(false);
  }, [agentMode, agentKbWriteUiEnabled]);
  const lastChatSessionIdRef = useRef<string | null>(null);
  const lastAgentSessionIdRef = useRef<string | null>(null);
  /** 空白草稿元数据：active 视图可用，有实质内容前不入 sessions / 历史对话 */
  const draftSessionMetaRef = useRef<{
    id: string;
    mode: "chat" | "agent";
    created_at: number;
  } | null>(null);
  const pendingAgentFromUrlRef = useRef(false);
  const [llmModelLabel, setLlmModelLabel] = useState("");
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [uploadHint, setUploadHint] = useState<string | null>(null);
  const [composerAttachments, setComposerAttachments] = useState<ComposerAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [ragItems, setRagItems] = useState<Array<{ package_id: string; name: string; created_at?: string | null }>>([]);
  const [ragBusyId, setRagBusyId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  /** 上传解析完成后立即发消息时，React state 可能尚未提交；优先用 ref 携带 session_id */
  const excelParseSidRef = useRef<string | null>(null);

  const [plusOpen, setPlusOpen] = useState(false);
  const [plusTab, setPlusTab] = useState<"" | "kb" | "kb_advanced">("");
  const plusBtnRef = useRef<HTMLButtonElement>(null);

  const [toolsOpen, setToolsOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const toolsBtnRef = useRef<HTMLButtonElement>(null);
  const skillsBtnRef = useRef<HTMLButtonElement>(null);
  const promptsBtnRef = useRef<HTMLButtonElement>(null);
  const workflowBtnRef = useRef<HTMLButtonElement>(null);

  const [skillConfigs, setSkillConfigs] = useState<SkillConfig[]>([]);
  const [toolConfigs, setToolConfigs] = useState<ToolConfig[]>([]);
  const [workflowConfigs, setWorkflowConfigs] = useState<WorkflowConfig[]>([]);
  const [promptConfigs, setPromptConfigs] = useState<PromptConfig[]>([]);
  const [skillCatalog, setSkillCatalog] = useState<SkillCatalogDoc[] | null>(null);
  const [skillCatalogLoading, setSkillCatalogLoading] = useState(false);
  const [skillCatalogError, setSkillCatalogError] = useState<string | null>(null);

  const [configModal, setConfigModal] = useState<null | { kind: "skills" | "tools" | "workflows" | "prompts"; draftJson: string; error?: string }>(null);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  /** 侧栏点选汇报历史时，交给 ReportAssistantPanel 恢复该会话 */
  const [reportRestoreSessionId, setReportRestoreSessionId] = useState<string | null>(null);
  /** 侧栏点「汇报助理」时递增，强制面板挂载为空白新会话（不续上次） */
  const [reportEntryNonce, setReportEntryNonce] = useState(0);

  // Persist sessions to localStorage as a side-effect of state changes.
  // Keeping persistence out of the state-update path avoids update loops.
  // 汇报 stub 权威在 report_assistant.sessions；勿写入智能体 SESSIONS_LS_KEY。
  useEffect(() => {
    if (!sessionsHydratedRef.current) return;
    const persistable = sessions.filter(
      (s) => sessionModeOf(s) !== "report" && !isBlankSession(s),
    );
    // 防御：若读取阶段异常导致 sessions 为空，避免把现有 localStorage 覆盖成 []
    if (persistable.length === 0) {
      try {
        const existing = localStorage.getItem(SESSIONS_LS_KEY);
        if (existing && existing.trim() && existing.trim() !== "[]") return;
      } catch {
        // ignore
      }
    }
    try {
      localStorage.setItem(SESSIONS_LS_KEY, JSON.stringify(persistable));
    } catch {
      // ignore
    }
  }, [sessions]);

  const ensureActiveSession = useCallback(
    (mode: "chat" | "agent" = "chat"): { id: string; isNew: boolean } => {
      if (activeSessionId) {
        const cur = sessions.find((s) => s.id === activeSessionId);
        if (cur && sessionModeOf(cur) === mode) return { id: activeSessionId, isNew: false };
        // 内存空白草稿：复用 id，等首条内容由 sync effect upsert 进历史
        const draft = draftSessionMetaRef.current;
        if (!cur && draft && draft.id === activeSessionId && draft.mode === mode) {
          return { id: activeSessionId, isNew: false };
        }
        if (
          !cur &&
          ((mode === "agent" && lastAgentSessionIdRef.current === activeSessionId) ||
            (mode === "chat" && lastChatSessionIdRef.current === activeSessionId))
        ) {
          return { id: activeSessionId, isNew: false };
        }
      }
      const id = `s_${Date.now()}_${Math.random().toString(16).slice(2)}`;
      const now = Date.now();
      draftSessionMetaRef.current = { id, mode, created_at: now };
      setActiveSessionId(id);
      // 不写入 sessions：空白草稿不进「历史对话」
      setMessages([]);
      setHermesSessionId(null);
      setComposerAttachments([]);
      setDataParseSessionId(null);
      excelParseSidRef.current = null;
      setActiveWorkflowId(null);
      setEnabledSkills([]);
      setEnabledTools([]);
      setEnabledPromptIds([]);
      setStartAreaHint(null);
      if (mode === "agent") lastAgentSessionIdRef.current = id;
      else lastChatSessionIdRef.current = id;
      return { id, isNew: true };
    },
    [activeSessionId, sessions]
  );

  const refreshKnowledgeOptions = useCallback(async () => {
    const res = await fetch("/api/knowledge/options", { credentials: "include", headers: getAuthHeaders() });
    if (!res.ok) return;
    const data = (await res.json()) as KnowledgeOptionsResponse;
    setOptions(data);
    // 方案 B：不在此页自动合并 default_selected_*，避免未操作即开启 RAG。
  }, []);

  const refreshRagPackages = useCallback(async () => {
    try {
      const res = await fetch("/api/knowledge/rag-packages", { credentials: "include", headers: getAuthHeaders() });
      const data = (await res.json().catch(() => ({}))) as { items?: Array<{ package_id: string; name: string; created_at?: string | null }> };
      const items = Array.isArray(data.items) ? data.items : [];
      setRagItems(items);
    } catch {
      // ignore
    }
  }, []);

  const downloadRagExport = useCallback(async (pkgId: string, profile: "openwebui" | "cn_kb" | "standard") => {
    setRagBusyId(pkgId);
    try {
      const res = await fetch(
        `/api/knowledge/rag-packages/${encodeURIComponent(pkgId)}/export?profile=${encodeURIComponent(profile)}`,
        { credentials: "include", headers: getAuthHeaders() },
      );
      if (!res.ok) {
        let errMsg = `导出失败（HTTP ${res.status}）`;
        try {
          const ct = res.headers.get("content-type") || "";
          if (ct.includes("application/json")) {
            const j = (await res.json()) as { detail?: unknown };
            if (typeof j.detail === "string" && j.detail.trim()) errMsg = j.detail.trim();
          }
        } catch {
          // ignore parse errors
        }
        alert(errMsg);
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition");
      const filename = parseContentDispositionFilename(cd, `${pkgId}_${profile}.zip`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setRagBusyId(null);
    }
  }, []);

  const deleteRagPackage = useCallback(async (pkgId: string) => {
    if (!confirm("确定删除该大文档 RAG 包？（将同时删除磁盘产物）")) return;
    setRagBusyId(pkgId);
    try {
      const res = await fetch(`/api/knowledge/rag-packages/${encodeURIComponent(pkgId)}`, {
        method: "DELETE",
        credentials: "include",
        headers: getAuthHeaders(),
      });
      if (!res.ok) return;
      await refreshRagPackages();
    } finally {
      setRagBusyId(null);
    }
  }, [refreshRagPackages]);

  const isAgentView = activeLeftView === "agent";
  const isConversationView = activeLeftView === "chat" || isAgentView;

  useEffect(() => {
    if (activeLeftView === "report_assistant" && !canUseReportAssistant) {
      setActiveLeftView("chat");
    }
  }, [activeLeftView, canUseReportAssistant]);
  const panelMessages = messages;
  const panelLoading = isAgentView ? agentLoading : chatLoading;

  const showScrollToBottomRef = useRef(false);
  const updateScrollToBottomFab = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el || panelMessages.length === 0) {
      if (showScrollToBottomRef.current) {
        showScrollToBottomRef.current = false;
        setShowScrollToBottom(false);
      }
      return;
    }
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const next = dist > 80;
    if (next !== showScrollToBottomRef.current) {
      showScrollToBottomRef.current = next;
      setShowScrollToBottom(next);
    }
  }, [panelMessages.length]);

  const scrollChatToBottom = useCallback(
    (behavior: ScrollBehavior = "auto") => {
      const end = chatEndRef.current;
      if (end) {
        end.scrollIntoView({ block: "end", behavior });
      } else {
        const el = chatContainerRef.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior });
      }
      if (behavior === "auto") {
        requestAnimationFrame(() => updateScrollToBottomFab());
      } else {
        window.setTimeout(() => updateScrollToBottomFab(), 280);
      }
    },
    [updateScrollToBottomFab],
  );

  /** 流式贴底：正文 + agentTrace 长度（深度档过程稿在 trace 里，仅跟 content 会漏滚） */
  const lastMessageScrollSig = useMemo(() => {
    const last = panelMessages[panelMessages.length - 1];
    if (!last || last.role !== "assistant") return 0;
    const trace = last.agentTrace || [];
    const traceChars = trace.reduce((n, t) => n + (t.message?.length || 0), 0);
    return (last.content || "").length + traceChars + trace.length * 48;
  }, [panelMessages]);

  const agentLoadingRef = useRef(agentLoading);
  const lastStickScrollAtRef = useRef(0);
  useEffect(() => {
    agentLoadingRef.current = agentLoading;
  }, [agentLoading]);

  const stickScrollToBottomIfNear = useCallback(() => {
    const el = chatContainerRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Agent 流式：仅在贴底时跟进 trace/正文变长；节流避免 Maximum update depth
    if (isAgentView && agentLoadingRef.current) {
      if (dist > 240) return;
      const now = performance.now();
      if (now - lastStickScrollAtRef.current < 160) return;
      lastStickScrollAtRef.current = now;
      scrollChatToBottom("auto");
      return;
    }
    if (dist > 160) return;
    scrollChatToBottom("auto");
  }, [scrollChatToBottom, isAgentView]);

  // 流式贴底：chat 模式跟进正文；Agent 模式不在 trace 变长时自动贴底（Hermes 高频 tool 会触发 depth 循环）
  useEffect(() => {
    if (!isConversationView || panelMessages.length === 0 || isAgentView) return;
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => scrollChatToBottom("smooth"));
    });
    return () => cancelAnimationFrame(id);
  }, [isConversationView, isAgentView, panelMessages.length, panelLoading, scrollChatToBottom]);

  useEffect(() => {
    if (!isConversationView || !panelLoading || isAgentView) return;
    const id = requestAnimationFrame(() => stickScrollToBottomIfNear());
    return () => cancelAnimationFrame(id);
  }, [isConversationView, isAgentView, panelLoading, lastMessageScrollSig, stickScrollToBottomIfNear]);

  useEffect(() => {
    const root = chatContainerRef.current;
    if (!root || !isConversationView || panelMessages.length === 0) return;
    const ro = new ResizeObserver(() => {
      updateScrollToBottomFab();
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, [isConversationView, panelMessages.length, panelLoading, updateScrollToBottomFab]);

  useEffect(() => {
    const el = chatContainerRef.current;
    if (!el || !isConversationView) return;
    const onScroll = () => updateScrollToBottomFab();
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, [isConversationView, panelMessages.length, updateScrollToBottomFab]);

  // 清理已消费的 URL 参数（同页面「带到 AI 互动」会通过 router.push 改变 search params）
  const replaceConsumedParams = useCallback((keys: string[]) => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      for (const k of keys) url.searchParams.delete(k);
      const qs = url.searchParams.toString();
      window.history.replaceState({}, "", qs ? `${url.pathname}?${qs}` : url.pathname);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (workspaceTab !== "pdf_packages") return;
    void refreshRagPackages();
  }, [workspaceTab, refreshRagPackages]);

  // 首次加载：合并「范围胶囊」localStorage + URL 参数 → 显式范围（仅执行一次）
  useEffect(() => {
    if (loading || scopeHydratedRef.current) return;
    const fromUrl = parseKbScopeFromSearchParams(new URLSearchParams(sp.toString()));
    const fromLs = readKbScopeCapsule() || emptyKbScopeCapsule();
    const merged = {
      folder_ids: fromUrl.folder_ids ?? fromLs.folder_ids,
      collection_ids: fromUrl.collection_ids ?? fromLs.collection_ids,
      table_ids: fromUrl.table_ids ?? fromLs.table_ids,
    };
    if (merged.folder_ids.length) setSelectedFolderIds(merged.folder_ids);
    if (merged.collection_ids.length) setSelectedCollectionIds(merged.collection_ids);
    if (merged.table_ids.length) setSelectedTableIds(merged.table_ids);
    writeKbScopeCapsule(merged);
    const hadUrlScope = Boolean(
      (fromUrl.folder_ids && fromUrl.folder_ids.length) ||
        (fromUrl.collection_ids && fromUrl.collection_ids.length) ||
        (fromUrl.table_ids && fromUrl.table_ids.length)
    );
    if (hadUrlScope) {
      replaceConsumedParams(["folder_id", "folders", "collections", "tables"]);
    }
    scopeHydratedRef.current = true;
  }, [loading, sp, replaceConsumedParams]);

  // 响应后续 URL 参数变化（如从工作空间「带到 AI 互动」按钮）：处理 doc_ids / view / scope
  useEffect(() => {
    if (loading || !scopeHydratedRef.current) return;
    const docIdsRaw = (sp.get("doc_ids") || "").trim();
    const view = (sp.get("view") || "").trim().toLowerCase();
    const fromUrl = parseKbScopeFromSearchParams(new URLSearchParams(sp.toString()));
    const hadUrlScope = Boolean(
      (fromUrl.folder_ids && fromUrl.folder_ids.length) ||
        (fromUrl.collection_ids && fromUrl.collection_ids.length) ||
        (fromUrl.table_ids && fromUrl.table_ids.length)
    );

    let consumed = false;

    // 响应 tab 参数（从大 PDF 工具页跳转过来，指定工作空间中的标签页）
    const tab = (sp.get("tab") || "").trim();
    if (tab) {
      if (tab === "pdf_packages") {
        setActiveLeftView("workspace");
        setWorkspaceTab("pdf_packages");
      }
      replaceConsumedParams(["tab"]);
    }

    // 响应 scope 参数（folder_id/collections/tables）
    if (hadUrlScope) {
      if (fromUrl.folder_ids?.length) setSelectedFolderIds(fromUrl.folder_ids);
      if (fromUrl.collection_ids?.length) setSelectedCollectionIds(fromUrl.collection_ids);
      if (fromUrl.table_ids?.length) setSelectedTableIds(fromUrl.table_ids);
      writeKbScopeCapsule({
        folder_ids: fromUrl.folder_ids ?? [],
        collection_ids: fromUrl.collection_ids ?? [],
        table_ids: fromUrl.table_ids ?? [],
      });
      replaceConsumedParams(["folder_id", "folders", "collections", "tables"]);
      consumed = true;
    }

    // v3：从 Knowledge「带到 AI」带入 doc_ids，直接在输入区显示引用（不隐式绑定 RAG 范围）
    if (docIdsRaw) {
      const ids = Array.from(new Set(docIdsRaw.split(",").map((x) => x.trim()).filter(Boolean)));
      void (async () => {
        try {
          const res = await fetch("/api/knowledge/my-documents", { credentials: "include", headers: getAuthHeaders() });
          const data = (await res.json().catch(() => ({}))) as { items?: Array<{ doc_id: string; title?: string; original_filename?: string; size_bytes?: number }> };
          const items = Array.isArray(data.items) ? data.items : [];
          const byId = new Map(items.map((d) => [String(d.doc_id || "").trim(), d]));
          const now = Date.now();
          const atts: ComposerAttachment[] = ids.map((id, idx) => {
            const d = byId.get(id);
            const name = String(d?.original_filename || d?.title || id);
            return {
              localId: `kb_${now}_${idx}`,
              name,
              size: Number(d?.size_bytes ?? 0) || 0,
              phase: "done",
              progress: 100,
              docId: id,
              kind: "kb_doc",
            };
          });
          setComposerAttachments((prev) => {
            const existed = new Set(prev.map((p) => String(p.docId || "")));
            const mergedAtts = [...prev];
            for (const a of atts) {
              if (a.docId && existed.has(a.docId)) continue;
              mergedAtts.push(a);
            }
            return mergedAtts;
          });
        } catch {
          // ignore
        }
      })();
      replaceConsumedParams(["doc_ids", "view"]);
      consumed = true;
    }
    if (view === "agent") {
      pendingAgentFromUrlRef.current = true;
      replaceConsumedParams(["view"]);
    } else if (view === "report" || view === "report_assistant") {
      if (canUseReportAssistant) {
        setActiveLeftView("report_assistant");
        const sid = (sp.get("session") || "").trim();
        if (sid) setReportRestoreSessionId(sid);
      }
      replaceConsumedParams(["view", "session"]);
    } else if ((view === "chat" || consumed) && !tab) {
      // 如果 URL 明确指定 view=chat，或带入 scope/doc_ids，优先回到聊天界面
      setActiveLeftView("chat");
    }
  }, [loading, sp, replaceConsumedParams, canUseReportAssistant]);

  // 用户调整范围后写回胶囊（hydrate 之后）
  useEffect(() => {
    if (!scopeHydratedRef.current || loading) return;
    writeKbScopeCapsule(
      normalizeKbScopeCapsule({
        folder_ids: selectedFolderIds,
        collection_ids: selectedCollectionIds,
        table_ids: selectedTableIds,
      }),
    );
  }, [selectedFolderIds, selectedCollectionIds, selectedTableIds, loading]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        // sessions（本地对话历史）
        try {
          const raw = localStorage.getItem(SESSIONS_LS_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as ChatSession[];
            if (Array.isArray(parsed)) {
              const cleaned = parsed
                .filter(
                  (x) =>
                    x &&
                    typeof (x as { id?: unknown }).id === "string" &&
                    Array.isArray((x as { messages?: unknown }).messages)
                )
                .map((x) => {
                  const obj = x as {
                    id: string;
                    title?: unknown;
                    updated_at?: unknown;
                    messages?: unknown;
                    attachments?: unknown;
                  };
                  const rawMessages = (obj.messages as unknown[] | undefined) || [];
                  const messages = rawMessages
                    .map((m) => hydrateChatMessage(m))
                    .filter((m): m is ChatMessage => m !== null);
                  const attachmentsRaw = Array.isArray(obj.attachments) ? (obj.attachments as unknown[]) : [];
                  const attachments = attachmentsRaw
                    .filter((a): a is ComposerAttachment => {
                      if (!a || typeof a !== "object") return false;
                      const aa = a as {
                        localId?: unknown;
                        name?: unknown;
                        size?: unknown;
                        phase?: unknown;
                        docId?: unknown;
                        error?: unknown;
                        kind?: unknown;
                        dataParseSessionId?: unknown;
                      };
                      const phaseOk = aa.phase === "done" || aa.phase === "error";
                      const kindOk =
                        aa.kind === undefined || aa.kind === "kb_doc" || aa.kind === "excel_parse";
                      return (
                        typeof aa.localId === "string" &&
                        typeof aa.name === "string" &&
                        typeof aa.size === "number" &&
                        phaseOk &&
                        kindOk &&
                        (aa.docId === undefined || typeof aa.docId === "string") &&
                        (aa.error === undefined || typeof aa.error === "string") &&
                        (aa.dataParseSessionId === undefined || typeof aa.dataParseSessionId === "string")
                      );
                    })
                    .map((a) => {
                      const aa = a as ComposerAttachment & { kind?: unknown; dataParseSessionId?: unknown };
                      return {
                        localId: a.localId,
                        name: a.name,
                        size: a.size,
                        phase: a.phase as "done" | "error",
                        progress: 100,
                        docId: a.docId,
                        error: a.error,
                        ...(aa.kind === "excel_parse" || aa.kind === "kb_doc" ? { kind: aa.kind } : {}),
                        ...(typeof aa.dataParseSessionId === "string" ? { dataParseSessionId: aa.dataParseSessionId } : {}),
                      };
                    });
                  const wf = obj as {
                    session_mode?: unknown;
                    hermes_session_id?: unknown;
                    data_parse_session_id?: unknown;
                    active_workflow_id?: unknown;
                    enabled_skills?: unknown;
                    enabled_tools?: unknown;
                    enabled_prompt_ids?: unknown;
                    start_area_hint?: unknown;
                  };
                  const sessionMode =
                    wf.session_mode === "agent" ||
                    wf.session_mode === "chat" ||
                    wf.session_mode === "report"
                      ? wf.session_mode
                      : "chat";
                  const updatedAt = typeof obj.updated_at === "number" ? obj.updated_at : Date.now();
                  const rawCreated = (obj as { created_at?: unknown }).created_at;
                  const createdAt = typeof rawCreated === "number" ? rawCreated : updatedAt;
                  return {
                    id: obj.id,
                    title: typeof obj.title === "string" && obj.title.trim() ? obj.title : "对话",
                    session_mode: sessionMode,
                    hermes_session_id:
                      typeof wf.hermes_session_id === "string" ? wf.hermes_session_id : null,
                    created_at: createdAt,
                    updated_at: updatedAt,
                    messages,
                    attachments,
                    data_parse_session_id: typeof wf.data_parse_session_id === "string" ? wf.data_parse_session_id : null,
                    active_workflow_id: typeof wf.active_workflow_id === "string" ? wf.active_workflow_id : null,
                    enabled_skills: Array.isArray(wf.enabled_skills)
                      ? (wf.enabled_skills as unknown[]).filter((x): x is string => typeof x === "string")
                      : undefined,
                    enabled_tools: Array.isArray(wf.enabled_tools)
                      ? (wf.enabled_tools as unknown[]).filter((x): x is string => typeof x === "string")
                      : undefined,
                    enabled_prompt_ids: Array.isArray(wf.enabled_prompt_ids)
                      ? (wf.enabled_prompt_ids as unknown[]).filter((x): x is string => typeof x === "string")
                      : undefined,
                    start_area_hint: typeof wf.start_area_hint === "string" ? wf.start_area_hint : null,
                  } satisfies ChatSession;
                })
                // 剔除空白草稿与旧 LS report stub（汇报改从专属 store 合并）
                .filter((s) => sessionModeOf(s) !== "report" && !isBlankSession(s));
              const reportStubs = listReportSidebarStubs().map(
                (stub: ReportSidebarStub) =>
                  ({
                    id: stub.id,
                    title: stub.title,
                    session_mode: "report" as const,
                    created_at: stub.created_at,
                    updated_at: stub.updated_at,
                    messages: [],
                  }) satisfies ChatSession,
              );
              const merged = [...cleaned, ...reportStubs].sort(compareSessionsForList);
              setSessions(merged);
              // 仅填充历史列表与 last* ref；不自动续聊——恢复只走「历史对话」点选 / URL session=
              if (merged.length) {
                for (const s of merged) {
                  if (sessionModeOf(s) === "agent") lastAgentSessionIdRef.current = s.id;
                  else if (sessionModeOf(s) === "chat") lastChatSessionIdRef.current = s.id;
                }
              }
            } else {
              const reportStubs = listReportSidebarStubs().map(
                (stub: ReportSidebarStub) =>
                  ({
                    id: stub.id,
                    title: stub.title,
                    session_mode: "report" as const,
                    created_at: stub.created_at,
                    updated_at: stub.updated_at,
                    messages: [],
                  }) satisfies ChatSession,
              );
              if (reportStubs.length) setSessions(reportStubs.sort(compareSessionsForList));
            }
          } else {
            const reportStubs = listReportSidebarStubs().map(
              (stub: ReportSidebarStub) =>
                ({
                  id: stub.id,
                  title: stub.title,
                  session_mode: "report" as const,
                  created_at: stub.created_at,
                  updated_at: stub.updated_at,
                  messages: [],
                }) satisfies ChatSession,
            );
            if (reportStubs.length) setSessions(reportStubs.sort(compareSessionsForList));
          }
        } catch {
          // ignore
        }
        sessionsHydratedRef.current = true;
        await refreshKnowledgeOptions();
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [refreshKnowledgeOptions]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/ai-interaction/models", {
          credentials: "include",
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as {
          default?: string;
          items?: Array<{ id?: string; label?: string }>;
        };
        if (!res.ok || cancelled) return;
        const def = (data.default || "").trim();
        const first = (data.items?.[0]?.label || data.items?.[0]?.id || "").trim();
        setLlmModelLabel(def || first || "");
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (loading || activeLeftView !== "workspace" || workspaceTab !== "skills") return;
    let cancelled = false;
    void (async () => {
      setSkillCatalogLoading(true);
      setSkillCatalogError(null);
      try {
        const res = await fetch("/api/ai-interaction/skills", {
          credentials: "include",
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { skills?: SkillCatalogDoc[]; detail?: string };
        if (!res.ok) {
          throw new Error(typeof data.detail === "string" ? data.detail : `HTTP ${res.status}`);
        }
        if (!cancelled) setSkillCatalog(Array.isArray(data.skills) ? data.skills : []);
      } catch (e) {
        if (!cancelled) setSkillCatalogError(e instanceof Error ? e.message : "加载技能文档失败");
      } finally {
        if (!cancelled) setSkillCatalogLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, activeLeftView, workspaceTab]);

  const groupedCollections = useMemo(() => {
    const map = new Map<string, KnowledgeCollection[]>();
    for (const c of options?.collections ?? []) {
      const k = c.space_type || "Unknown";
      map.set(k, [...(map.get(k) ?? []), c]);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [options]);

  const groupedTables = useMemo(() => {
    const map = new Map<string, KnowledgeTable[]>();
    for (const t of options?.tables ?? []) {
      const k = t.space_type || "Unknown";
      map.set(k, [...(map.get(k) ?? []), t]);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [options]);

  const folders = useMemo(() => {
    return (options?.folders ?? []).slice().sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }, [options]);

  const composerUploading = useMemo(() => composerAttachments.some((a) => a.phase === "uploading"), [composerAttachments]);

  const adjustTextareaHeight = useCallback(() => {
    adjustComposerTextareaHeight(textareaRef.current);
  }, []);

  useEffect(() => {
    adjustTextareaHeight();
  }, [chatInput, adjustTextareaHeight]);

  const removeComposerAttachment = useCallback((localId: string) => {
    setComposerAttachments((prev) => {
      const victim = prev.find((a) => a.localId === localId);
      const next = prev.filter((a) => a.localId !== localId);
      if (victim?.kind === "excel_parse") {
        const still = next.some((a) => a.kind === "excel_parse" && a.phase === "done" && a.dataParseSessionId);
        if (!still) {
          setDataParseSessionId(null);
          excelParseSidRef.current = null;
        }
      }
      return next;
    });
  }, []);

  const toggleFolder = (id: string) => {
    setSelectedFolderIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (!prev.includes(id) && next.length) {
        setSelectedCollectionIds([]);
        setSelectedTableIds([]);
      }
      return next;
    });
  };

  const toggleCollection = (id: string) => {
    setSelectedCollectionIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleTable = (id: string) => {
    setSelectedTableIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // v1.2.2：skills/tools allow-list（UI 先落地；后端执行后续补齐）
  const ALL_SKILLS: SkillConfig[] = [
    {
      id: "skill.project_accounting_table.v1",
      label: "基础数据生成项目核算表",
      description: "根据项目与期间生成项目核算表（示例技能）。",
      trigger_hint: "勾选技能后，在提问中包含“项目核算表/生成核算表”等关键词。",
      example: "请生成项目核算表 projA 2026-04",
    },
    {
      id: "skill.data_parse.interpret.v1",
      label: "电子表解读（聚合指标 + 工具调用）",
      description: "与「数据解析」后端会话配合：仅基于 read_metrics 等工具返回作答（工作流默认勾选）。",
      trigger_hint: "上传 Excel 并存在解析会话后，在提问中描述分析或画图需求。",
      example: "根据当前表做收入趋势分析，并提示主要风险。",
    },
    {
      id: "skill.data_parse.playbook.v1",
      label: "数据解析 Playbook（口径与话术包）",
      description: "原「Playbook」口径类内容的工作流封装：注入只读合规话术，与 kanban_skills 及 prompt.* 勾选项协同。",
      trigger_hint: "工作流「电子表数据解析」默认勾选；也可单独勾选后上传表格解读。",
      example: "按 Playbook 口径总结各表可信度与缺失项。",
    },
    {
      id: "skill.data_parse.xlsx.v1",
      label: "电子表解析工作流（XLSX）",
      description:
        "中文版工作流技能：清洗/口径/汇总/制图等行为约束；与「电子表解读」「Playbook」叠加注入 System；仅基于 read_metrics 等工具结果，禁止编造与行级明文外泄。",
      trigger_hint: "工作流「电子表数据解析」默认勾选；走 /api/data-parse/chat 时随 enabled_skills 生效。",
      example: "根据当前上传表格，列出各工作表用途与主要风险（勿编造具体数值）。",
    },
    {
      id: FINANCE_ANNUAL_REPORT_SKILL_ID,
      label: "年报财务分析（竞品 KB）",
      description:
        "按 A 股/新三板/港股/SEC 披露制度检索年报证据；对比时按科目类型（资产负债表/利润表/现金流）路由，非默认利润表。",
      trigger_hint: "勾选后须选择知识库文件夹（如竞品财报25）；工作流「竞品财报分析」默认勾选。",
      example: "可比公司E 2024、2025 应收账款期末余额对比",
    },
  ];
  const ALL_TOOLS: ToolConfig[] = [
    { id: "tool.docling.convert", label: "Docling（文档解析/转换）", description: "在对话中引用 ud_xxx 并提到“docling/解析”时触发（最小闭环）。" },
    {
      id: "tool.data_parse.read_metrics",
      label: "read_metrics（聚合指标）",
      description: "数据解析会话内只读：表结构摘要、列画像、聚合指标（与规划 1.2.2.f §6.1 一致；走 /api/data-parse/chat 时由模型侧工具调用）。",
    },
    {
      id: "tool.data_parse.template_render",
      label: "template_render（模板短文本）",
      description: "数据解析链路内按白名单模板渲染结论/风险/建议片段（§6.2）。",
    },
    { id: "tool.mcp.*", label: "MCP 工具（按配置）", description: "占位：后续可在此编辑/管理 MCP 工具配置。" },
  ];
  const ALL_WORKFLOWS: WorkflowConfig[] = [
    {
      id: "wf.nl_finance_process.v1",
      label: "自然语言生成财务流程",
      description: "把自然语言需求整理为可执行的财务流程步骤（占位工作流）。",
      example_prompt: "把“月末结账”整理为可执行的财务流程清单，包含角色、输入输出与检查点。",
      start_hint: "把需求整理为可执行步骤时可直接发送；未选知识库范围时为纯对话。",
    },
    {
      id: WF_DATA_PARSE_EXCEL_ID,
      label: "电子表数据解析",
      description: "上传 Excel → 解析会话 → 基于聚合指标与工具解读/画图；与 /utils/excel-kanban 同源后端。",
      start_hint: "请先通过「+ → 上传文件」选择 .xlsx/.xls；上传成功后可提问或要求画图。未上传前发送将提示先上传表格。",
      example_prompt: "请根据已上传的表格，用要点列出各工作表用途与主要风险（勿编造具体数值）。",
      default_enabled_prompt_ids: [
        "prompt.data_parse.lexicon.financial_terms.v1",
        "prompt.data_parse.lexicon.industry_metrics.v1",
        "prompt.data_parse.table_layout_conventions.v1",
        "prompt.data_parse.risk_and_missing_data_copy.v1",
        "prompt.data_parse.output_shape.v1",
      ],
      default_enabled_skill_ids: [
        "skill.data_parse.interpret.v1",
        "skill.data_parse.playbook.v1",
        "skill.data_parse.xlsx.v1",
      ],
      default_enabled_tool_ids: ["tool.data_parse.read_metrics", "tool.data_parse.template_render"],
    },
    {
      id: WF_COMPETITOR_FINANCE_ID,
      label: "竞品财报分析",
      description:
        "针对七家竞品年报 KB：自动勾选财报 Skill、切换智能体视图，并默认选中「竞品财报25」文件夹。",
      start_hint:
        "请先确认左侧知识库范围已包含竞品财报文件夹；未选范围时发送将提示先选 KB。建议使用智能体标准/深度模式。",
      example_prompt: "可比公司E 2024、2025 应收账款期末余额对比，并说明两期变动。",
      default_enabled_skill_ids: [FINANCE_ANNUAL_REPORT_SKILL_ID],
    },
  ];
  /** 与规划文档 `规划/1.2.2.f_数据解析设计.md` 第五节 prompt.* 表一致 */
  const ALL_PROMPTS: PromptConfig[] = [
    {
      id: "prompt.data_parse.lexicon.financial_terms.v1",
      label: "财务术语（lexicon）",
      role: "system",
      scope: "data_parse",
      description: "一行一条财务术语定义，供拼接 system。",
      summary: "无真实金额/人名；仅定义。",
      body: "",
    },
    {
      id: "prompt.data_parse.lexicon.industry_metrics.v1",
      label: "指标口径（lexicon）",
      role: "system",
      scope: "data_parse",
      description: "流水、毛利、同比等口径，与经营看板一致。",
      summary: "与经营看板口径一致，变更走评审。",
      body: "",
    },
    {
      id: "prompt.data_parse.table_layout_conventions.v1",
      label: "表格布局约定",
      role: "system",
      scope: "data_parse",
      description: "汇总/分组/透视等布局约定。",
      summary: "指导重排表格结构，不提供可执行脚本。",
      body: "",
    },
    {
      id: "prompt.data_parse.risk_and_missing_data_copy.v1",
      label: "缺失与风险提示话术",
      role: "system",
      scope: "data_parse",
      description: "缺失/异常时的表述模板。",
      summary: "缺数据不说有数据。",
      body: "",
    },
    {
      id: "prompt.data_parse.output_shape.v1",
      label: "输出 JSON 形状说明",
      role: "system",
      scope: "data_parse",
      description: "与解读 JSON Schema 一致的人类可读摘要。",
      summary: "conclusion / risks[] / suggestions[] 等字段说明。",
      body: "",
    },
  ];
  const [enabledSkills, setEnabledSkills] = useState<string[]>([]);
  const [enabledTools, setEnabledTools] = useState<string[]>([]);
  const [enabledPromptIds, setEnabledPromptIds] = useState<string[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);
  const [dataParseSessionId, setDataParseSessionId] = useState<string | null>(null);
  const toggleEnabledSkill = (id: string) =>
    setEnabledSkills((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleEnabledTool = (id: string) =>
    setEnabledTools((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleEnabledPrompt = (id: string) =>
    setEnabledPromptIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  useEffect(() => {
    excelParseSidRef.current = activeExcelParseSessionId(composerAttachments) ?? dataParseSessionId ?? null;
  }, [composerAttachments, dataParseSessionId]);

  const applyWorkflow = useCallback((wf: WorkflowConfig) => {
    setActiveWorkflowId(wf.id);
    setStartAreaHint((wf.start_hint ?? wf.description ?? "").trim() || null);
    setEnabledPromptIds([...(wf.default_enabled_prompt_ids ?? [])]);
    setEnabledSkills([...(wf.default_enabled_skill_ids ?? [])]);
    setEnabledTools([...(wf.default_enabled_tool_ids ?? [])]);
    if (wf.id === WF_COMPETITOR_FINANCE_ID) {
      setActiveLeftView("agent");
      setSelectedFolderIds((prev) =>
        prev.includes(COMPETITOR_FINANCE_FOLDER_ID) ? prev : [COMPETITOR_FINANCE_FOLDER_ID, ...prev],
      );
    } else {
      // 切换工作流时移除电子表附件，进入新工作流的「等待上传 / 重新绑定」态
      setComposerAttachments((prev) => prev.filter((a) => a.kind !== "excel_parse"));
      setDataParseSessionId(null);
      excelParseSidRef.current = null;
    }
    const prompt = (wf.example_prompt || "").trim();
    if (prompt) setChatInput((prev) => (prev ? `${prev}\n${prompt}` : prompt));
    setWorkflowOpen(false);
    setToolsOpen(false);
    setSkillsOpen(false);
    setPromptsOpen(false);
  }, []);

  const deactivateWorkflow = useCallback(() => {
    setActiveWorkflowId(null);
    setStartAreaHint(null);
    // 不主动清空 enabled_*：避免用户误触后丢失已勾选能力；仅解除“工作流门禁/路由”。
    setWorkflowOpen(false);
  }, []);

  const quickWorkflowPicks = useMemo(
    () => resolveQuickWorkflowPicks(workflowConfigs),
    [workflowConfigs],
  );

  const quickWorkflowChipPicks = useMemo(
    () => resolveQuickWorkflowChipPicks(workflowConfigs, { compact: panelMessages.length > 0 }),
    [workflowConfigs, panelMessages.length],
  );

  const sortedSessionsForSidebar = useMemo(
    () =>
      [...sessions]
        .filter((s) => sessionModeOf(s) === "report" || !isBlankSession(s))
        .sort(compareSessionsForList),
    [sessions],
  );

  const sidebarHistorySessions = useMemo(() => {
    if (historySidebarExpanded) return sortedSessionsForSidebar;
    return sortedSessionsForSidebar.slice(0, SIDEBAR_HISTORY_PREVIEW);
  }, [sortedSessionsForSidebar, historySidebarExpanded]);

  const hasMoreSidebarHistory = sortedSessionsForSidebar.length > SIDEBAR_HISTORY_PREVIEW;

  const handleWorkReportQuickPick = useCallback((it: WorkReportQuickPick) => {
    setActiveWorkflowId(null);
    setDataParseSessionId(null);
    setEnabledPromptIds([]);
    setEnabledTools([]);
    setEnabledSkills((prev) =>
      prev.includes(WORK_REPORT_SKILL_ID) ? prev : [...prev, WORK_REPORT_SKILL_ID],
    );
    const p = (it.prompt || "").trim();
    if (p) setChatInput((prev) => (prev ? `${prev}\n${p}` : p));
    if (it.subtitle) setStartAreaHint(it.subtitle);
  }, []);

  const handleQuickWorkflowPick = useCallback(
    (it: ResolvedQuickWorkflowPick, options?: { toggleIfActive?: boolean }) => {
      const full = workflowConfigs.find((w) => w.id === it.key);
      if (full) {
        if (options?.toggleIfActive && activeWorkflowId === full.id) {
          deactivateWorkflow();
        } else {
          applyWorkflow(full);
        }
        return;
      }
      setActiveWorkflowId(null);
      setDataParseSessionId(null);
      setEnabledPromptIds([]);
      setEnabledTools([]);
      if (it.key === "wf.project_accounting_table.quick") {
        setEnabledSkills(["skill.project_accounting_table.v1"]);
      } else {
        setEnabledSkills([]);
      }
      const p = (it.prompt || "").trim();
      if (p) setChatInput((prev) => (prev ? `${prev}\n${p}` : p));
      if (it.subtitle) setStartAreaHint(it.subtitle);
    },
    [workflowConfigs, activeWorkflowId, applyWorkflow, deactivateWorkflow],
  );

  const buildPromptAddon = useCallback(() => {
    const parts: string[] = [];
    for (const pid of enabledPromptIds) {
      const p = promptConfigs.find((x) => x.id === pid);
      if (!p) continue;
      const head = [p.id, p.label].filter(Boolean).join(" — ");
      const bits = [p.summary, p.body].filter((x) => typeof x === "string" && x.trim());
      parts.push(bits.length ? `${head}\n${bits.join("\n")}` : head);
    }
    return parts.join("\n\n---\n\n");
  }, [enabledPromptIds, promptConfigs]);

  const handleAsk = async () => {
    const q = chatInput.trim();
    if (!q || chatLoading || composerUploading) return;
    const excelSid =
      excelParseSidRef.current?.trim() ||
      activeExcelParseSessionId(composerAttachments) ||
      dataParseSessionId ||
      null;
    setChatLoading(true);
    setChatInput("");
    const { isNew: newChatSession } = ensureActiveSession("chat");
    const chatBase = newChatSession ? [] : messages;
    setMessages([...chatBase, { role: "user", content: q }]);
    try {
      if (activeWorkflowId === WF_DATA_PARSE_EXCEL_ID && !excelSid) {
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content:
              "当前为「电子表数据解析」工作流：请先用下方「+」→「上传文件」选择 .xlsx 或 .xls，等待解析完成后再提问。",
            citations: [],
          },
        ]);
        return;
      }

      // 电子表数据解析：已存在解析会话时走 /api/data-parse/chat（与 excel-kanban 同源）
      if (excelSid && activeWorkflowId === WF_DATA_PARSE_EXCEL_ID) {
        const dpSkills = enabledSkills.filter((id) => id.startsWith("skill.data_parse."));
        const prompt_addon = buildPromptAddon().trim() || undefined;
        const extra_session_ids = composerAttachments
          .filter((a) => a.kind === "excel_parse" && a.phase === "done" && a.dataParseSessionId && a.dataParseSessionId !== excelSid)
          .map((a) => String(a.dataParseSessionId || "").trim())
          .filter(Boolean);
        const res = await fetch("/api/data-parse/chat", {
          method: "POST",
          headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            session_id: excelSid,
            extra_session_ids: extra_session_ids.length ? extra_session_ids : undefined,
            message: q,
            enabled_skills: dpSkills.length ? dpSkills : undefined,
            prompt_addon,
          }),
        });
        const raw = (await res.json().catch(() => ({}))) as {
          detail?: string;
          reply?: string;
          chart_spec?: Record<string, unknown> | null;
          table_spec?: { columns: string[]; rows: string[][] } | null;
        };
        if (!res.ok) {
          const deny = typeof raw.detail === "string" ? raw.detail : "数据解析对话失败";
          setMessages((prev) => [...prev, { role: "assistant", content: deny, citations: [] }]);
          return;
        }
        const reply = raw.reply ?? "";
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: reply,
            citations: [],
            chart_spec: raw.chart_spec ?? null,
            table_spec: raw.table_spec ?? null,
          },
        ]);
        return;
      }

      const nextMessages = [...chatBase, { role: "user" as const, content: q }];
      // 收集 composerAttachments 中 kb_doc 类型的文档引用，作为 attached_doc_ids 发送
      const attachedIds = composerAttachments
        .filter((a) => a.kind === "kb_doc" && a.docId)
        .map((a) => String(a.docId!).trim())
        .filter(Boolean);
      const res = await fetch("/api/ai-interaction/chat", {
        method: "POST",
        headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          messages: nextMessages,
          kb_scope: buildKbScopeRequestPayload({
            folder_ids: selectedFolderIds,
            collection_ids: selectedCollectionIds,
            table_ids: selectedTableIds,
          }),
          enabled_skills: enabledSkills.length ? enabledSkills : undefined,
          enabled_tools: enabledTools.length ? enabledTools : undefined,
          attached_doc_ids: attachedIds.length ? attachedIds : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as AskResponse;
      if (!res.ok) {
        const deny = data?.deny_reason || data?.detail || "权限拒绝";
        setMessages((prev) => [...prev, { role: "assistant", content: deny, deny_reason: deny, citations: [] }]);
        return;
      }
      const reply = data.reply ?? "";
      const citations = (data.citations ?? []) as Citation[];
      if ((data.llm_model || "").trim()) setLlmModelLabel((data.llm_model || "").trim());
      setMessages((prev) => [...prev, { role: "assistant", content: reply, citations }]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "请求失败";
      setMessages((prev) => [...prev, { role: "assistant", content: msg, citations: [] }]);
    } finally {
      setChatLoading(false);
    }
  };

  const appendAgentTrace = useCallback((step: Omit<AgentTraceStep, "at">) => {
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last?.role !== "assistant") return prev;
      const nextTrace = appendAgentTraceStep(last.agentTrace || [], step);
      if (nextTrace === (last.agentTrace || []) || agentTraceStepsEqual(nextTrace, last.agentTrace || [])) {
        return prev;
      }
      const copy = [...prev];
      copy[copy.length - 1] = { ...last, agentTrace: nextTrace };
      return copy;
    });
  }, []);

  const appendAgentStreamStatus = useCallback(
    (line: string, step?: string) => {
      appendAgentTrace({ kind: "status", message: line, step });
    },
    [appendAgentTrace],
  );

  const handleAgentStop = useCallback(async () => {
    const runId = agentRunIdRef.current;
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    if (runId) {
      try {
        await fetch("/api/agent/cancel", {
          method: "POST",
          credentials: "include",
          headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ run_id: runId }),
        });
      } catch {
        /* 忽略取消请求失败 */
      }
    }
    agentRunIdRef.current = null;
    agentDeferDraftRef.current = false;
    setAgentLoading(false);
    appendAgentStreamStatus("已请求停止（Hermes 侧可能仍需数十秒才会完全结束）");
    setMessages((prev) => {
      const copy = [...prev];
      const last = copy[copy.length - 1];
      if (last?.role === "assistant" && !last.content?.trim()) {
        copy[copy.length - 1] = { ...last, content: "（已停止）" };
      }
      return copy;
    });
  }, [appendAgentStreamStatus]);

  // 深度轮 Hermes 可跑 2–3 分钟：仅用户点「停止」或离开页面时取消，切到其他浏览器 Tab 不中断。
  useEffect(() => {
    return () => {
      const rid = agentRunIdRef.current;
      if (!rid) return;
      agentAbortRef.current?.abort();
      void fetch("/api/agent/cancel", {
        method: "POST",
        credentials: "include",
        headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ run_id: rid }),
      }).catch(() => undefined);
    };
  }, []);

  const handleAgentAsk = async () => {
    const q = chatInput.trim();
    if (!q || agentLoading || composerUploading) return;
    if (!hasAuthToken()) {
      redirectToLogin(true);
      return;
    }
    if (
      activeWorkflowId === WF_COMPETITOR_FINANCE_ID &&
      !selectedFolderIds.length &&
      !selectedCollectionIds.length &&
      !selectedTableIds.length &&
      !composerAttachments.some((a) => a.kind === "kb_doc" && a.docId)
    ) {
      setMessages((prev) => [
        ...prev,
        { role: "user", content: q },
        {
          role: "assistant",
          content:
            "当前为「竞品财报分析」工作流：请先在左侧知识库范围中选择「竞品财报25」文件夹（或附带具体年报文档）后再提问。",
          citations: [],
        },
      ]);
      setChatInput("");
      return;
    }
    setAgentLoading(true);
    setChatInput("");
    const runId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `run_${Date.now()}`;
    agentRunIdRef.current = runId;
    agentDeferDraftRef.current = false;
    agentReplacedReplyRef.current = "";
    const abortCtrl = new AbortController();
    agentAbortRef.current = abortCtrl;
    const { isNew: newAgentSession, id: agentChatSessionId } = ensureActiveSession("agent");
    const agentBase = newAgentSession ? [] : messages;
    const nextMessages: ChatMessage[] = [...agentBase, { role: "user", content: q }];
    setMessages([
      ...nextMessages,
      {
        role: "assistant",
        content: "",
        agentTrace: [{ at: Date.now(), kind: "status", message: "已提交任务，连接流式通道…" }],
      },
    ]);
    try {
      const attachedIds = composerAttachments
        .filter((a) => a.kind === "kb_doc" && a.docId)
        .map((a) => String(a.docId!).trim())
        .filter(Boolean);
      const kbScopePayload = buildKbScopeRequestPayload({
        folder_ids: selectedFolderIds,
        collection_ids: selectedCollectionIds,
        table_ids: selectedTableIds,
      });
      const hasKbScope = Boolean(kbScopePayload) || attachedIds.length > 0;
      const payload = {
        messages: nextMessages,
        kb_scope: hasKbScope ? kbScopePayload : undefined,
        attached_doc_ids: attachedIds.length ? attachedIds : undefined,
        allow_kb_write: agentKbWriteUiEnabled && agentMode === "deep" && allowKbWrite,
        hermes_session_id: hermesSessionId,
        orientg_chat_session_id: agentChatSessionId,
        enabled_skills: enabledSkills.length ? enabledSkills : undefined,
        agent_mode: agentMode,
      };
      const headers = {
        ...getAuthHeaders(),
        "Content-Type": "application/json",
        "X-Agent-Run-Id": runId,
      };
      const tryStream = async (): Promise<"ok" | "auth" | "fail"> => {
        const res = await fetch("/api/agent/chat/stream", {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify(payload),
          signal: abortCtrl.signal,
        });
        const ct = res.headers.get("content-type") || "";
        if (!res.ok || !ct.includes("text/event-stream") || !res.body) {
          if (isSessionExpiredHttpStatus(res.status)) {
            redirectToLogin(true);
            return "auth";
          }
          if (!res.ok) {
            const errBody = (await res.json().catch(() => ({}))) as { detail?: string };
            const msg =
              typeof errBody.detail === "string"
                ? errBody.detail
                : `Agent 流式请求失败（HTTP ${res.status}）`;
            appendAgentStreamStatus(msg.slice(0, 500));
            setMessages((prev) => {
              const copy = [...prev];
              const last = copy[copy.length - 1];
              if (last?.role === "assistant" && !last.content?.trim()) {
                copy[copy.length - 1] = { ...last, content: msg.slice(0, 800) };
              }
              return copy;
            });
          }
          return "fail";
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let doneMeta: {
          hermes_session_id?: string;
          citations?: Citation[];
          chart_spec?: Record<string, unknown> | null;
          table_spec?: { columns: string[]; rows: string[][] } | null;
          public_card?: ChatMessage["public_card"];
          agentMeta?: AgentMeta;
        } = {};
        let gotDone = false;
        let gotDelta = false;
        let lastDoneEvt: Record<string, unknown> | null = null;
        let batchedTrace: AgentTraceStep[] | null = null;
        let streamTrace: AgentTraceStep[] | null = null;
        /** 本流已提交/与 UI 一致的 trace，避免 messagesRef 滞后导致重复 setMessages */
        let committedTrace: AgentTraceStep[] | null = null;
        let flushTraceRaf: number | null = null;

        const traceBase = (): AgentTraceStep[] => {
          if (batchedTrace) return batchedTrace;
          if (streamTrace) return streamTrace;
          if (committedTrace) return committedTrace;
          const prev = messagesRef.current;
          const last = prev[prev.length - 1];
          return last?.role === "assistant" ? last.agentTrace || [] : [];
        };

        const assistantTraceUpToDate = (next: AgentTraceStep[]): boolean => {
          if (committedTrace && agentTraceStepsEqual(committedTrace, next)) return true;
          const snap = messagesRef.current;
          const snapLast = snap[snap.length - 1];
          return (
            snapLast?.role === "assistant" && agentTraceStepsEqual(snapLast.agentTrace || [], next)
          );
        };

        const commitAssistantTrace = (
          next: AgentTraceStep[],
          opts?: { clearContent?: boolean },
        ): void => {
          if (
            !opts?.clearContent &&
            committedTrace &&
            agentTraceStepsEqual(committedTrace, next)
          ) {
            batchedTrace = null;
            return;
          }
          committedTrace = next;
          streamTrace = next;
          batchedTrace = null;
          startTransition(() => {
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role !== "assistant") return prev;
              const updatedLast: ChatMessage = opts?.clearContent
                ? { ...last, content: "", agentTrace: next }
                : { ...last, agentTrace: next };
              if (
                !opts?.clearContent &&
                agentTraceStepsEqual(last.agentTrace || [], next) &&
                (last.content || "") === (updatedLast.content || "")
              ) {
                return prev;
              }
              const copy = [...prev];
              copy[copy.length - 1] = updatedLast;
              return copy;
            });
          });
        };

        const queueAssistantTrace = (next: AgentTraceStep[]) => {
          streamTrace = next;
          if (assistantTraceUpToDate(next)) {
            batchedTrace = null;
            if (flushTraceRaf !== null) {
              clearTimeout(flushTraceRaf);
              flushTraceRaf = null;
            }
            return;
          }
          batchedTrace = next;
          scheduleFlushBatchedTrace();
        };

        const batchTraceStep = (step: Omit<AgentTraceStep, "at">) => {
          const base = traceBase();
          const next = appendAgentTraceStep(base, step);
          if (next === base || agentTraceStepsEqual(next, base)) return;
          queueAssistantTrace(next);
        };

        const flushBatchedTrace = () => {
          if (flushTraceRaf !== null) {
            clearTimeout(flushTraceRaf);
            flushTraceRaf = null;
          }
          if (!batchedTrace) return;
          const next = batchedTrace;
          batchedTrace = null;
          if (assistantTraceUpToDate(next)) return;
          commitAssistantTrace(next);
        };

        let lastTraceFlushAt = 0;
        const scheduleFlushBatchedTrace = () => {
          if (flushTraceRaf !== null) return;
          if (!batchedTrace || assistantTraceUpToDate(batchedTrace)) {
            batchedTrace = null;
            return;
          }
          const delay = Math.max(0, 120 - (performance.now() - lastTraceFlushAt));
          flushTraceRaf = window.setTimeout(() => {
            flushTraceRaf = null;
            lastTraceFlushAt = performance.now();
            flushBatchedTrace();
          }, delay) as unknown as number;
        };

        const appendDelta = (text: string) => {
          if (!text) return;
          startTransition(() => {
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role !== "assistant") return prev;
              const nextContent = (last.content || "") + text;
              if (nextContent === (last.content || "")) return prev;
              const copy = [...prev];
              copy[copy.length - 1] = { ...last, content: nextContent };
              return copy;
            });
          });
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const blocks = buf.split("\n\n");
          buf = blocks.pop() || "";
          for (const block of blocks) {
            for (const line of block.split("\n")) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              const raw = trimmed.slice(5).trim();
              if (!raw || raw === "[DONE]") continue;
              let evt: Record<string, unknown> & {
                type?: string;
                content?: string;
                message?: string;
                name?: string;
                code?: string;
                step?: string;
                reply?: string;
                hermes_session_id?: string;
                citations?: Citation[];
                chart_spec?: Record<string, unknown> | null;
                table_spec?: { columns: string[]; rows: string[][] } | null;
              };
              try {
                evt = JSON.parse(raw) as typeof evt;
              } catch {
                continue;
              }
              if (evt.type === "status" && evt.message) {
                const step = typeof evt.step === "string" ? evt.step : undefined;
                if (step === "hermes_draft_begin") {
                  agentDeferDraftRef.current = true;
                  setMessages((prev) => {
                    const copy = [...prev];
                    const last = copy[copy.length - 1];
                    if (last?.role === "assistant" && !(last.content || "").trim()) {
                      copy[copy.length - 1] = {
                        ...last,
                        content: "Orient-G 正在综合终稿；Hermes 过程稿见下方执行过程。",
                      };
                    }
                    return copy;
                  });
                }
                if (step === "supplemental_kb" || step === "supplemental_synth") {
                  flushBatchedTrace();
                  const snap = messagesRef.current;
                  const snapLast = snap[snap.length - 1];
                  if (snapLast?.role === "assistant") {
                    const interim = (snapLast.content || "").trim();
                    if (interim) {
                      const baseTrace = traceBase();
                      const nextTrace = appendAgentTraceStep(baseTrace, {
                        kind: "thinking",
                        message: interim,
                        step: "hermes_draft",
                      });
                      if (!assistantTraceUpToDate(nextTrace)) {
                        commitAssistantTrace(nextTrace, { clearContent: true });
                      }
                    }
                  }
                }
                batchTraceStep({
                  kind: "status",
                  message: String(evt.message),
                  step,
                });
                continue;
              }
              if (evt.type === "tool_progress") {
                const step = mapToolProgressToTraceStep(evt as Record<string, unknown>);
                if (step.toolCallId) {
                  const base = traceBase();
                  const next = upsertAgentToolTrace(base, {
                    toolCallId: step.toolCallId,
                    message: step.message,
                    toolStatus: step.toolStatus || "running",
                    emoji: step.emoji,
                    tool: step.tool,
                  });
                  if (!agentTraceStepsEqual(next, base)) {
                    queueAssistantTrace(next);
                  }
                } else {
                  batchTraceStep(step);
                }
                continue;
              }
              if (evt.type === "tool_call") {
                const trace = traceBase();
                if (
                  shouldSkipRedundantToolCall(trace, {
                    name: String(evt.name || ""),
                  })
                ) {
                  continue;
                }
                const next = appendAgentTraceStep(trace, {
                  kind: "tool",
                  message: String(evt.message || `工具：${evt.name || "unknown"}`),
                  step: "tool",
                });
                if (!agentTraceStepsEqual(next, trace)) {
                  queueAssistantTrace(next);
                }
                continue;
              }
              if (evt.type === "thinking" && evt.content) {
                batchTraceStep({
                  kind: "thinking",
                  message: String(evt.content),
                  step: typeof evt.step === "string" ? evt.step : undefined,
                });
                continue;
              }
              if (evt.type === "error") {
                if (evt.code === "cancelled") {
                  appendAgentStreamStatus(evt.message || "已停止");
                  return "ok";
                }
                const errMsg = evt.message || "Hermes 流式错误";
                appendAgentStreamStatus(errMsg);
                throw new Error(errMsg);
              }
              if (evt.type === "replace_reply" && evt.content) {
                gotDelta = true;
                const text = String(evt.content);
                agentReplacedReplyRef.current = text;
                setMessages((prev) => {
                  const copy = [...prev];
                  const last = copy[copy.length - 1];
                  if (last?.role === "assistant") {
                    copy[copy.length - 1] = { ...last, content: text };
                  }
                  return copy;
                });
                continue;
              }
              if (evt.type === "delta" && evt.content) {
                if (agentDeferDraftRef.current) {
                  batchTraceStep({
                    kind: "thinking",
                    message: String(evt.content),
                    step: "hermes_draft",
                  });
                  continue;
                }
                gotDelta = true;
                appendDelta(evt.content);
              }
              if (evt.type === "done") {
                gotDone = true;
                lastDoneEvt = evt;
                const agentMeta = buildAgentMetaFromDone(evt);
                doneMeta = {
                  hermes_session_id:
                    typeof evt.hermes_session_id === "string" ? evt.hermes_session_id : undefined,
                  citations: evt.citations as Citation[] | undefined,
                  chart_spec: (evt.chart_spec as Record<string, unknown> | null) ?? null,
                  table_spec:
                    (evt.table_spec as { columns: string[]; rows: string[][] } | null) ?? null,
                  public_card: extractWorkReportPublicCard(evt),
                  agentMeta,
                };
                if (!gotDelta && typeof evt.reply === "string" && evt.reply.trim()) {
                  if (!agentDeferDraftRef.current) {
                    appendDelta(evt.reply);
                    gotDelta = true;
                  } else if (agentReplacedReplyRef.current) {
                    gotDelta = true;
                  }
                }
              }
            }
          }
        }
        if (flushTraceRaf !== null) {
          clearTimeout(flushTraceRaf);
          flushTraceRaf = null;
        }
        flushBatchedTrace();
        const agentMeta =
          doneMeta.agentMeta || (lastDoneEvt ? buildAgentMetaFromDone(lastDoneEvt) : undefined);
        if (!gotDone) {
          appendAgentTrace({ kind: "error", message: "流式连接已结束，但未收到完成信号" });
        }
        if (doneMeta.hermes_session_id) setHermesSessionId(doneMeta.hermes_session_id);
        const emptyReplyHint =
          "未返回正文。请展开「执行过程」查看路径；若 Gateway/LLM 已停，请检查后重试。";
        const doneReply =
          typeof lastDoneEvt?.reply === "string" ? lastDoneEvt.reply.trim() : "";
        const replacedReply = agentReplacedReplyRef.current.trim();
        const kbSupplemental = Boolean(lastDoneEvt?.kb_supplemental);
        setMessages((prev) => {
          const copy = [...prev];
          const last = copy[copy.length - 1];
          if (last?.role === "assistant") {
            const streamed = (last.content || "").trim();
            let finalContent =
              doneReply || replacedReply || (agentDeferDraftRef.current ? "" : streamed) || emptyReplyHint;
            if (kbSupplemental && replacedReply && doneReply) {
              finalContent =
                replacedReply.length >= doneReply.length ? replacedReply : doneReply;
            } else if (kbSupplemental && replacedReply && !doneReply) {
              finalContent = replacedReply;
            }
            copy[copy.length - 1] = mergeAssistantOnAgentDone(last, {
              content: finalContent,
              agentMeta,
              citations: (doneMeta.citations ?? last.citations) as Citation[] | undefined,
              chart_spec: doneMeta.chart_spec ?? last.chart_spec ?? null,
              table_spec: doneMeta.table_spec ?? last.table_spec ?? null,
              public_card: doneMeta.public_card ?? last.public_card ?? null,
              appendMetaTrace: Boolean(agentMeta && gotDone),
            });
          }
          return copy;
        });
        return "ok";
      };

      const streamResult = await tryStream().catch((err) => {
        if (err instanceof Error && err.name === "AbortError") return "ok" as const;
        return "fail" as const;
      });
      if (streamResult === "ok" || streamResult === "auth") return;

      appendAgentStreamStatus("流式连接失败，未回退阻塞请求（避免 300s 超时）");
      setMessages((prev) => {
        const copy = [...prev];
        const last = copy[copy.length - 1];
        if (last?.role === "assistant") {
          const salvaged = salvageHermesDraftOnStreamFail(last.content, last.agentTrace);
          copy[copy.length - 1] = {
            ...last,
            content:
              salvaged ||
              (last.content || "").trim() ||
              "流式连接失败或已中断。请点击「停止」后重试；若 Hermes 仍在消耗 token，可重启 Hermes Gateway。",
          };
        }
        return copy;
      });
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      const msg = e instanceof Error ? e.message : "发送失败";
      setMessages((prev) => {
        const copy = [...prev];
        const last = copy[copy.length - 1];
        if (last?.role === "assistant" && !last.content?.trim()) {
          copy[copy.length - 1] = { ...last, content: msg };
          return copy;
        }
        return [...prev, { role: "assistant", content: msg, citations: [] }];
      });
    } finally {
      agentAbortRef.current = null;
      agentRunIdRef.current = null;
      agentDeferDraftRef.current = false;
      agentReplacedReplyRef.current = "";
      setAgentLoading(false);
    }
  };

  const openConfigEditor = useCallback(
    (kind: "skills" | "tools" | "workflows" | "prompts") => {
      const value =
        kind === "skills"
          ? skillConfigs
          : kind === "tools"
            ? toolConfigs
            : kind === "workflows"
              ? workflowConfigs
              : promptConfigs;
      setConfigModal({ kind, draftJson: JSON.stringify(value, null, 2) });
    },
    [skillConfigs, toolConfigs, workflowConfigs, promptConfigs]
  );

  const saveConfigEditor = useCallback(() => {
    if (!configModal) return;
    try {
      const parsed = JSON.parse(configModal.draftJson) as unknown;
      if (!Array.isArray(parsed)) throw new Error("必须是数组 JSON");
      if (configModal.kind === "skills") {
        const next = parsed as SkillConfig[];
        setSkillConfigs(next);
        localStorage.setItem(SKILL_CONFIGS_LS_KEY, JSON.stringify(next));
      } else if (configModal.kind === "tools") {
        const next = parsed as ToolConfig[];
        setToolConfigs(next);
        localStorage.setItem(TOOL_CONFIGS_LS_KEY, JSON.stringify(next));
      } else if (configModal.kind === "workflows") {
        const next = parsed as WorkflowConfig[];
        setWorkflowConfigs(next);
        localStorage.setItem(WORKFLOW_CONFIGS_LS_KEY, JSON.stringify(next));
      } else {
        const next = parsed as PromptConfig[];
        setPromptConfigs(next);
        localStorage.setItem(PROMPT_CONFIGS_LS_KEY, JSON.stringify(next));
      }
      setConfigModal(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "JSON 解析失败";
      setConfigModal((prev) => (prev ? { ...prev, error: msg } : prev));
    }
  }, [configModal]);

  useEffect(() => {
    // 载入可编辑配置（默认用内置列表；本地有则按 id 合并，保证新增内置条目仍出现）
    try {
      const rawSkills = localStorage.getItem(SKILL_CONFIGS_LS_KEY);
      const rawTools = localStorage.getItem(TOOL_CONFIGS_LS_KEY);
      const rawWfs = localStorage.getItem(WORKFLOW_CONFIGS_LS_KEY);
      const rawPrompts = localStorage.getItem(PROMPT_CONFIGS_LS_KEY);
      setSkillConfigs(mergeConfigById(ALL_SKILLS, rawSkills ? (JSON.parse(rawSkills) as SkillConfig[]) : null));
      setToolConfigs(mergeConfigById(ALL_TOOLS, rawTools ? (JSON.parse(rawTools) as ToolConfig[]) : null));
      let mergedWfs = mergeConfigById(ALL_WORKFLOWS, rawWfs ? (JSON.parse(rawWfs) as WorkflowConfig[]) : null);
      let wfsPatched = false;
      mergedWfs = mergedWfs.map((w) => {
        if (w.id !== WF_DATA_PARSE_EXCEL_ID) return w;
        const ids = [...(w.default_enabled_skill_ids ?? [])];
        if (!ids.includes("skill.data_parse.xlsx.v1")) {
          wfsPatched = true;
          return { ...w, default_enabled_skill_ids: [...ids, "skill.data_parse.xlsx.v1"] };
        }
        return w;
      });
      setWorkflowConfigs(mergedWfs);
      if (wfsPatched) {
        try {
          localStorage.setItem(WORKFLOW_CONFIGS_LS_KEY, JSON.stringify(mergedWfs));
        } catch {
          // ignore
        }
      }
      setPromptConfigs(mergeConfigById(ALL_PROMPTS, rawPrompts ? (JSON.parse(rawPrompts) as PromptConfig[]) : null));
    } catch {
      setSkillConfigs(ALL_SKILLS);
      setToolConfigs(ALL_TOOLS);
      setWorkflowConfigs(
        ALL_WORKFLOWS.map((w) => {
          if (w.id !== WF_DATA_PARSE_EXCEL_ID) return w;
          const ids = [...(w.default_enabled_skill_ids ?? [])];
          return ids.includes("skill.data_parse.xlsx.v1")
            ? w
            : { ...w, default_enabled_skill_ids: [...ids, "skill.data_parse.xlsx.v1"] };
        }),
      );
      setPromptConfigs(ALL_PROMPTS);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 进入页面/切回对话视图时自动聚焦输入框（光标闪烁，可直接输入）
  useEffect(() => {
    if (activeLeftView !== "chat") return;
    if (configModal) return;
    if (plusOpen || toolsOpen || skillsOpen || promptsOpen || workflowOpen) return;
    const el = textareaRef.current;
    if (!el) return;
    // 等待布局稳定后再 focus（避免首次渲染时被覆盖）
    const t = window.setTimeout(() => {
      try {
        el.focus();
      } catch {
        // ignore
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, [activeLeftView, messages.length, configModal, plusOpen, toolsOpen, skillsOpen, promptsOpen, workflowOpen]);

  // 点击空白处关闭工具/skill/提示词/工作流 菜单
  useEffect(() => {
    if (!toolsOpen && !skillsOpen && !promptsOpen && !plusOpen && !workflowOpen) return;
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement | null;
      const toolsBtn = toolsBtnRef.current;
      const skillsBtn = skillsBtnRef.current;
      const promptsBtn = promptsBtnRef.current;
      const plusBtn = plusBtnRef.current;
      const wfBtn = workflowBtnRef.current;
      if (toolsBtn && t && (toolsBtn === t || toolsBtn.contains(t))) return;
      if (skillsBtn && t && (skillsBtn === t || skillsBtn.contains(t))) return;
      if (promptsBtn && t && (promptsBtn === t || promptsBtn.contains(t))) return;
      if (wfBtn && t && (wfBtn === t || wfBtn.contains(t))) return;
      if (plusBtn && t && (plusBtn === t || plusBtn.contains(t))) return;
      const toolsPop = document.getElementById("ai-tools-popover");
      const skillsPop = document.getElementById("ai-skills-popover");
      const promptsPop = document.getElementById("ai-prompts-popover");
      const plusPop = document.getElementById("ai-plus-popover");
      const wfPop = document.getElementById("ai-workflow-popover");
      if (toolsPop && t && toolsPop.contains(t)) return;
      if (skillsPop && t && skillsPop.contains(t)) return;
      if (promptsPop && t && promptsPop.contains(t)) return;
      if (wfPop && t && wfPop.contains(t)) return;
      if (plusPop && t && plusPop.contains(t)) return;
      setToolsOpen(false);
      setSkillsOpen(false);
      setPromptsOpen(false);
      setWorkflowOpen(false);
      setPlusOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [toolsOpen, skillsOpen, promptsOpen, plusOpen, workflowOpen]);

  // 点击空白处关闭“会话更多”菜单
  useEffect(() => {
    if (!sessionMenuOpenId) return;
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement | null;
      if (!t) return;
      if (t.closest("[data-session-menu-root='1']")) return;
      setSessionMenuOpenId(null);
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [sessionMenuOpenId]);

  // 会话胶囊：消息、附件（done/error）、工作流与数据解析会话 id → 本地历史持久化
  useEffect(() => {
    if (!activeSessionId) return;

    const streaming = agentLoading || chatLoading;
    const justFinishedStreaming = panelStreamingRef.current && !streaming;
    panelStreamingRef.current = streaming;

    const buildStableAttachments = () =>
      composerAttachments
        .filter(
          (a): a is ComposerAttachment & { phase: "done" | "error" } =>
            a.phase === "done" || a.phase === "error",
        )
        .map((a) => ({
          localId: a.localId,
          name: a.name,
          size: a.size,
          phase: a.phase,
          docId: a.docId,
          error: a.error,
          progress: 100,
          ...(a.kind ? { kind: a.kind } : {}),
          ...(a.dataParseSessionId ? { dataParseSessionId: a.dataParseSessionId } : {}),
        }));

    const upsertDraftIfNeeded = () => {
      if (activeLeftView === "report_assistant") return;
      const snapshotMessages = messagesRef.current;
      const stable = buildStableAttachments();
      if (isBlankSession({ messages: snapshotMessages, attachments: stable })) return;
      setSessions((prev) => {
        if (!activeSessionId || prev.some((s) => s.id === activeSessionId)) return prev;
        const draft = draftSessionMetaRef.current;
        const mode: "chat" | "agent" =
          draft?.id === activeSessionId
            ? draft.mode
            : activeLeftView === "agent"
              ? "agent"
              : "chat";
        const created_at =
          draft?.id === activeSessionId ? draft.created_at : Date.now();
        const defaultTitle = mode === "agent" ? UI_AGENT.newSessionTitle : "新对话";
        const firstUser = snapshotMessages.find((m) => m.role === "user")?.content?.trim();
        const next: ChatSession = {
          id: activeSessionId,
          title: firstUser ? firstUser.slice(0, 20) : defaultTitle,
          session_mode: mode,
          created_at,
          updated_at: Date.now(),
          messages: snapshotMessages,
          attachments: stable,
          hermes_session_id: mode === "agent" ? hermesSessionId : null,
          data_parse_session_id: dataParseSessionId,
          active_workflow_id: activeWorkflowId,
          enabled_skills: [...enabledSkills],
          enabled_tools: [...enabledTools],
          enabled_prompt_ids: [...enabledPromptIds],
          start_area_hint: startAreaHint,
        };
        return [
          next,
          ...prev.filter((x) => !(sessionModeOf(x) === mode && isBlankSession(x))),
        ];
      });
    };

    // 流式中也立即把首条内容 upsert 进历史；已有条目仍等流结束再写回
    if (streaming) {
      upsertDraftIfNeeded();
      return;
    }

    const delayMs = justFinishedStreaming ? 0 : 320;
    const timer = window.setTimeout(() => {
      const stable = buildStableAttachments();
      const snapshotMessages = messagesRef.current;
      setSessions((prev) => {
        if (!activeSessionId || activeLeftView === "report_assistant") return prev;
        const idx = prev.findIndex((s) => s.id === activeSessionId);
        const blank = isBlankSession({
          messages: snapshotMessages,
          attachments: stable,
        });

        // 空白草稿不入历史；首条用户消息 / 附件时 upsert
        if (idx < 0) {
          if (blank) return prev;
          const draft = draftSessionMetaRef.current;
          const mode: "chat" | "agent" =
            draft?.id === activeSessionId
              ? draft.mode
              : activeLeftView === "agent"
                ? "agent"
                : "chat";
          const created_at =
            draft?.id === activeSessionId ? draft.created_at : Date.now();
          const defaultTitle = mode === "agent" ? UI_AGENT.newSessionTitle : "新对话";
          const firstUser = snapshotMessages.find((m) => m.role === "user")?.content?.trim();
          const next: ChatSession = {
            id: activeSessionId,
            title: firstUser ? firstUser.slice(0, 20) : defaultTitle,
            session_mode: mode,
            created_at,
            updated_at: Date.now(),
            messages: snapshotMessages,
            attachments: stable,
            hermes_session_id: mode === "agent" ? hermesSessionId : null,
            data_parse_session_id: dataParseSessionId,
            active_workflow_id: activeWorkflowId,
            enabled_skills: [...enabledSkills],
            enabled_tools: [...enabledTools],
            enabled_prompt_ids: [...enabledPromptIds],
            start_area_hint: startAreaHint,
          };
          return [
            next,
            ...prev.filter((x) => !(sessionModeOf(x) === mode && isBlankSession(x))),
          ];
        }

        const current = prev[idx];
        const defaultTitle = sessionModeOf(current) === "agent" ? UI_AGENT.newSessionTitle : "新对话";
        const title =
          current.title && current.title !== defaultTitle
            ? current.title
            : (() => {
                const firstUser = snapshotMessages.find((m) => m.role === "user")?.content?.trim();
                return firstUser ? firstUser.slice(0, 20) : defaultTitle;
              })();
        const messagesChanged = !chatMessagesEqual(current.messages, snapshotMessages);
        if (
          !messagesChanged &&
          JSON.stringify(current.attachments ?? []) === JSON.stringify(stable) &&
          current.hermes_session_id ===
            (sessionModeOf(current) === "agent" ? hermesSessionId : current.hermes_session_id) &&
          current.data_parse_session_id === dataParseSessionId &&
          current.active_workflow_id === activeWorkflowId &&
          JSON.stringify(current.enabled_skills ?? []) === JSON.stringify(enabledSkills) &&
          JSON.stringify(current.enabled_tools ?? []) === JSON.stringify(enabledTools) &&
          JSON.stringify(current.enabled_prompt_ids ?? []) === JSON.stringify(enabledPromptIds) &&
          current.start_area_hint === startAreaHint
        ) {
          return prev;
        }
        // 已在列表的条目若又变回空白（极少见），从历史移除
        if (blank && sessionModeOf(current) !== "report") {
          return prev.filter((s) => s.id !== activeSessionId);
        }
        const next: ChatSession = {
          ...current,
          session_mode: sessionModeOf(current),
          title,
          updated_at: messagesChanged ? Date.now() : current.updated_at,
          messages: snapshotMessages,
          attachments: stable,
          hermes_session_id: sessionModeOf(current) === "agent" ? hermesSessionId : current.hermes_session_id,
          data_parse_session_id: dataParseSessionId,
          active_workflow_id: activeWorkflowId,
          enabled_skills: [...enabledSkills],
          enabled_tools: [...enabledTools],
          enabled_prompt_ids: [...enabledPromptIds],
          start_area_hint: startAreaHint,
        };
        return prev.map((s) => (s.id === activeSessionId ? next : s));
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [
    messages,
    composerAttachments,
    activeSessionId,
    activeLeftView,
    dataParseSessionId,
    activeWorkflowId,
    enabledSkills,
    enabledTools,
    enabledPromptIds,
    startAreaHint,
    hermesSessionId,
    agentLoading,
    chatLoading,
  ]);

  const startNewChat = () => {
    const id = `s_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const now = Date.now();
    draftSessionMetaRef.current = { id, mode: "chat", created_at: now };
    setActiveSessionId(id);
    lastChatSessionIdRef.current = id;
    setMessages([]);
    setHermesSessionId(null);
    setComposerAttachments([]);
    excelParseSidRef.current = null;
    setUploadHint(null);
    setDataParseSessionId(null);
    setActiveWorkflowId(null);
    setEnabledSkills([]);
    setEnabledTools([]);
    setEnabledPromptIds([]);
    setStartAreaHint(null);
    setSelectedCollectionIds([]);
    setSelectedTableIds([]);
    setSelectedFolderIds([]);
    // 空白草稿不进历史；顺带清掉残留空 chat 条目
    setSessions((prev) => prev.filter((x) => !(sessionModeOf(x) === "chat" && isBlankSession(x))));
  };

  const startNewAgentSession = () => {
    const id = `s_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const now = Date.now();
    draftSessionMetaRef.current = { id, mode: "agent", created_at: now };
    setActiveSessionId(id);
    lastAgentSessionIdRef.current = id;
    setMessages([]);
    setHermesSessionId(null);
    setComposerAttachments([]);
    excelParseSidRef.current = null;
    setUploadHint(null);
    setDataParseSessionId(null);
    setActiveWorkflowId(null);
    setEnabledSkills([]);
    setEnabledTools([]);
    setEnabledPromptIds([]);
    setStartAreaHint(null);
    // 空白草稿仅留在内存；去掉历史里残留的空智能体条目
    setSessions((prev) => prev.filter((x) => !(sessionModeOf(x) === "agent" && isBlankSession(x))));
  };

  const syncReportSessionsIntoSidebar = useCallback((stubs: ReportSidebarStub[]) => {
    setSessions((prev) => {
      const nonReport = prev.filter((s) => sessionModeOf(s) !== "report");
      const prevReport = prev.filter((s) => sessionModeOf(s) === "report");
      const same =
        prevReport.length === stubs.length &&
        stubs.every((stub, i) => {
          const cur = prevReport.find((s) => s.id === stub.id) || prevReport[i];
          return (
            !!cur &&
            cur.id === stub.id &&
            cur.title === stub.title &&
            cur.updated_at === stub.updated_at &&
            cur.created_at === stub.created_at
          );
        });
      if (same && prevReport.length === stubs.length) return prev;
      const mapped = stubs.map(
        (stub) =>
          ({
            id: stub.id,
            title: stub.title,
            session_mode: "report" as const,
            created_at: stub.created_at,
            updated_at: stub.updated_at,
            messages: [],
          }) satisfies ChatSession,
      );
      return [...nonReport, ...mapped].sort(compareSessionsForList);
    });
  }, []);

  const handleReportActiveSessionChange = useCallback((id: string | null) => {
    if (id) setActiveSessionId(id);
  }, []);

  const handleReportRestoreConsumed = useCallback(() => {
    setReportRestoreSessionId(null);
  }, []);

  const openSession = useCallback((id: string) => {
    if (id === activeSessionId && activeLeftView !== "report_assistant") {
      const cur = sessions.find((x) => x.id === id);
      if (cur && sessionModeOf(cur) !== "report") return;
    }
    const target = sessions.find((x) => x.id === id);
    if (!target) return;

    // 汇报会话：切到汇报助理视图并由面板从专属 store 恢复消息
    if (sessionModeOf(target) === "report") {
      setActiveSessionId(id);
      setReportRestoreSessionId(id);
      setActiveLeftView("report_assistant");
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("view", "report");
        url.searchParams.set("session", id);
        window.history.replaceState({}, "", url.toString());
      } catch {
        /* ignore */
      }
      return;
    }

    const leavingId = activeSessionId;
    const snapshotMessages = messagesRef.current;
    const snapshotHermes = hermesSessionIdRef.current;

    if (leavingId) {
      setSessions((prev) => {
        const leaving = prev.find((s) => s.id === leavingId);
        if (leaving && sessionModeOf(leaving) === "report") {
          return prev;
        }
        const leavingBlank =
          !!leaving &&
          sessionModeOf(leaving) !== "report" &&
          snapshotMessages.length === 0 &&
          ((leaving.attachments?.length ?? 0) === 0);
        if (leavingBlank) {
          return prev.filter((s) => s.id !== leavingId);
        }
        return prev.map((s) => {
          if (s.id !== leavingId) return s;
          const defaultTitle = sessionModeOf(s) === "agent" ? UI_AGENT.newSessionTitle : "新对话";
          const title =
            s.title && s.title !== defaultTitle
              ? s.title
              : (() => {
                  const firstUser = snapshotMessages.find((m) => m.role === "user")?.content?.trim();
                  return firstUser ? firstUser.slice(0, 20) : defaultTitle;
                })();
          return {
            ...s,
            title,
            messages: snapshotMessages,
            updated_at: Date.now(),
            hermes_session_id:
              sessionModeOf(s) === "agent" ? snapshotHermes : s.hermes_session_id,
          };
        });
      });
    }

    setActiveSessionId(id);
    setReportRestoreSessionId(null);
    if (sessionModeOf(target) === "agent") {
      lastAgentSessionIdRef.current = id;
      draftSessionMetaRef.current = {
        id,
        mode: "agent",
        created_at: target.created_at || Date.now(),
      };
    } else {
      lastChatSessionIdRef.current = id;
      draftSessionMetaRef.current = {
        id,
        mode: "chat",
        created_at: target.created_at || Date.now(),
      };
    }
    setMessages(target.messages || []);
    setHermesSessionId(target.hermes_session_id ?? null);
    const att = (target.attachments as ComposerAttachment[] | undefined) ?? [];
    setComposerAttachments(att);
    setUploadHint(null);
    setDataParseSessionId(activeExcelParseSessionId(att) ?? target.data_parse_session_id ?? null);
    excelParseSidRef.current =
      activeExcelParseSessionId(att) ??
      (typeof target.data_parse_session_id === "string" ? target.data_parse_session_id : null) ??
      null;
    setActiveWorkflowId(target.active_workflow_id ?? null);
    setEnabledSkills(Array.isArray(target.enabled_skills) ? [...target.enabled_skills] : []);
    setEnabledTools(Array.isArray(target.enabled_tools) ? [...target.enabled_tools] : []);
    setEnabledPromptIds(Array.isArray(target.enabled_prompt_ids) ? [...target.enabled_prompt_ids] : []);
    setStartAreaHint(target.start_area_hint ?? null);
    setActiveLeftView(sessionModeOf(target) === "agent" ? "agent" : "chat");
  }, [activeSessionId, activeLeftView, sessions]);

  /** 切到对话/智能体视图：始终开新空会话（历史仅由侧栏点选恢复） */
  const activateView = useCallback((view: "chat" | "agent") => {
    if (view === "agent") {
      startNewAgentSession();
      setActiveLeftView("agent");
    } else {
      startNewChat();
      setActiveLeftView("chat");
    }
  }, []);

  /**
   * 侧栏「智能体」：每次进入开新空会话（保留历史列表）。
   * - 已在空白智能体草稿上 → 不重复创建
   * - 其它情况（含从汇报/工作空间进入、或当前会话已有内容）→ 新建草稿
   */
  const openAgentFromSidebar = useCallback(() => {
    setChatInput("");
    setUploadHint(null);
    setReportRestoreSessionId(null);

    const current = activeSessionId ? sessions.find((x) => x.id === activeSessionId) : undefined;
    const liveMessages = messagesRef.current;
    const draft = draftSessionMetaRef.current;
    const liveBlank = isBlankSession({
      messages: liveMessages,
      attachments: current?.attachments,
    });
    // 内存草稿（尚未 upsert 进历史）或列表中的空智能体条目
    const onBlankAgentDraft =
      activeLeftView === "agent" &&
      liveBlank &&
      !!activeSessionId &&
      ((draft?.id === activeSessionId && draft.mode === "agent") ||
        (!!current && sessionModeOf(current) === "agent"));

    if (onBlankAgentDraft) {
      setActiveLeftView("agent");
      return;
    }

    startNewAgentSession();
    setActiveLeftView("agent");
  }, [activeLeftView, activeSessionId, sessions]);

  /**
   * 侧栏「汇报助理」：每次进入开新空会话；不续上一次。
   * 恢复仅通过历史对话点选（reportRestoreSessionId）或 URL ?session=。
   */
  const openReportFromSidebar = useCallback(() => {
    setReportRestoreSessionId(null);
    setReportEntryNonce((n) => n + 1);
    setActiveLeftView("report_assistant");
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("view", "report");
      url.searchParams.delete("session");
      window.history.replaceState({}, "", url.toString());
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (loading || !sessionsHydratedRef.current || !pendingAgentFromUrlRef.current) return;
    pendingAgentFromUrlRef.current = false;
    activateView("agent");
  }, [loading, activateView]);

  const deleteSession = useCallback(
    (id: string) => {
      const target = sessions.find((s) => s.id === id);
      if (target && sessionModeOf(target) === "report") {
        deleteReportAssistantSession(id);
        setSessions((prev) => prev.filter((s) => s.id !== id));
        setSessionMenuOpenId((cur) => (cur === id ? null : cur));
        if (reportRestoreSessionId === id) setReportRestoreSessionId(null);
        if (activeSessionId === id) {
          setActiveSessionId(null);
          setActiveLeftView("report_assistant");
        }
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setSessionMenuOpenId((cur) => (cur === id ? null : cur));
      if (activeSessionId !== id) return;
      // 删除当前会话：优先切到最新一条，否则新建
      const remaining = sessions.filter((s) => s.id !== id);
      if (remaining.length) {
        const next = remaining.find((s) => sessionModeOf(s) !== "report") ?? remaining[0];
        if (sessionModeOf(next) === "report") {
          openSession(next.id);
          return;
        }
        setActiveSessionId(next.id);
        setMessages(next.messages || []);
        const attN = (next.attachments as ComposerAttachment[] | undefined) ?? [];
        setComposerAttachments(attN);
        setUploadHint(null);
        setDataParseSessionId(activeExcelParseSessionId(attN) ?? next.data_parse_session_id ?? null);
        excelParseSidRef.current =
          activeExcelParseSessionId(attN) ?? (typeof next.data_parse_session_id === "string" ? next.data_parse_session_id : null) ?? null;
        setActiveWorkflowId(next.active_workflow_id ?? null);
        setEnabledSkills(Array.isArray(next.enabled_skills) ? [...next.enabled_skills] : []);
        setEnabledTools(Array.isArray(next.enabled_tools) ? [...next.enabled_tools] : []);
        setEnabledPromptIds(Array.isArray(next.enabled_prompt_ids) ? [...next.enabled_prompt_ids] : []);
        setStartAreaHint(next.start_area_hint ?? null);
        setActiveLeftView(sessionModeOf(next) === "agent" ? "agent" : "chat");
      } else {
        startNewChat();
        setActiveLeftView("chat");
        setChatInput("");
        setStartAreaHint(null);
      }
    },
    [activeSessionId, sessions, reportRestoreSessionId, openSession]
  );

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void (async () => {
      setUploadHint(null);
      const sizeMb = formatMb(file.size);
      const isPdf = (file.name || "").toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
      let pages: number | null = null;
      if (isPdf && sizeMb <= BIG_PDF_SIZE_MB) {
        pages = await estimatePdfPages(file);
      }
      const isBig = isPdf && (sizeMb > BIG_PDF_SIZE_MB || (pages !== null && pages > BIG_PDF_PAGES));
      if (isBig) {
        const reasons: string[] = [];
        if (sizeMb > BIG_PDF_SIZE_MB) reasons.push(`大小约 ${sizeMb}MB > ${BIG_PDF_SIZE_MB}MB`);
        if (pages !== null && pages > BIG_PDF_PAGES) reasons.push(`页数约 ${pages} > ${BIG_PDF_PAGES}`);
        setUploadHint("检测为大 PDF：正在创建任务并跳转至「大 PDF 生知识库」…");
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/knowledge/bigpdf/tasks", {
          method: "POST",
          credentials: "include",
          headers: getAuthHeaders(),
          body: fd,
        });
        const data = (await res.json().catch(() => ({}))) as { detail?: string; task_id?: string };
        if (!res.ok) {
          setUploadHint(typeof data.detail === "string" ? data.detail : "创建大文档任务失败");
          return;
        }
        const taskId = typeof data.task_id === "string" ? data.task_id : "";
        if (!taskId) {
          setUploadHint("创建任务失败（缺少 task_id）");
          return;
        }
        const q = new URLSearchParams();
        q.set("task_id", taskId);
        q.set("from", "ai-interaction");
        q.set("name", file.name);
        q.set("size_mb", String(sizeMb));
        if (pages !== null) q.set("pages", String(pages));
        if (reasons.length) q.set("reason", reasons.join("；"));
        const bindFolder = selectedFolderIds[0];
        if (bindFolder) q.set("folder_id", bindFolder);
        window.location.href = `/utils/pdf-knowledge?${q.toString()}`;
        return;
      }

      const nameLow = (file.name || "").toLowerCase();
      const isExcel = nameLow.endsWith(".xlsx") || nameLow.endsWith(".xls");
      if (isExcel && activeWorkflowId === WF_DATA_PARSE_EXCEL_ID) {
        ensureActiveSession("chat");
        const localId = `a_${Date.now()}_${Math.random().toString(16).slice(2)}`;
        setComposerAttachments((prev) => [
          ...prev,
          {
            localId,
            name: file.name,
            size: file.size,
            phase: "uploading",
            progress: 1,
            kind: "excel_parse",
          },
        ]);
        setUploadHint(null);
        const form = new FormData();
        form.append("file", file);
        try {
          const res = await fetch("/api/data-parse/upload", {
            method: "POST",
            body: form,
            credentials: "include",
            headers: getAuthHeaders(),
          });
          const data = (await res.json().catch(() => ({}))) as { detail?: string; session_id?: string; analysis?: string };
          if (!res.ok) {
            const msg = typeof data.detail === "string" ? data.detail : "电子表上传失败";
            setUploadHint(msg);
            setComposerAttachments((prev) =>
              prev.map((a) => (a.localId === localId ? { ...a, phase: "error" as const, error: msg, progress: 100 } : a))
            );
            return;
          }
          const sid = typeof data.session_id === "string" ? data.session_id : "";
          if (!sid) {
            setUploadHint("上传成功但未返回 session_id");
            setComposerAttachments((prev) =>
              prev.map((a) =>
                a.localId === localId ? { ...a, phase: "error" as const, error: "缺少 session_id", progress: 100 } : a
              )
            );
            return;
          }
          excelParseSidRef.current = sid;
          setDataParseSessionId(sid);
          setComposerAttachments((prev) =>
            prev.map((a) =>
              a.localId === localId
                ? { ...a, phase: "done" as const, progress: 100, dataParseSessionId: sid, kind: "excel_parse" as const }
                : a
            )
          );
          setUploadHint(`「${file.name}」已解析并激活，可在下方输入分析或画图需求（与知识库附件相同展示在输入区上方）。`);
          // 按规划：AI 互动上传文档默认保留在私人知识库。电子表解析链路这里做异步归档，不阻塞对话可用性。
          void (async () => {
            try {
              await uploadMyDocumentWithProgress(file, {
                folderId: undefined,
                onProgress: () => {},
              });
              await refreshKnowledgeOptions();
              setUploadHint((prev) => (prev ? `${prev} 文件已同步归档到私人知识库。` : "文件已同步归档到私人知识库。"));
            } catch {
              // 归档失败不影响数据解析会话
            }
          })();
        } catch (err) {
          const msg = err instanceof Error ? err.message : "电子表上传失败";
          setUploadHint(msg);
          setComposerAttachments((prev) =>
            prev.map((a) => (a.localId === localId ? { ...a, phase: "error" as const, error: msg, progress: 100 } : a))
          );
        }
        return;
      }

      const localId = `a_${Date.now()}_${Math.random().toString(16).slice(2)}`;
      // 默认上传到“私人知识库”（不传 folder_id），避免上传即隐式绑定 RAG 范围
      const bindFolder: string | undefined = undefined;
      setComposerAttachments((prev) => [
        ...prev,
        { localId, name: file.name, size: file.size, phase: "uploading", progress: 0 },
      ]);
      try {
        const { doc_id } = await uploadMyDocumentWithProgress(file, {
          folderId: bindFolder,
          onProgress: (pct) =>
            setComposerAttachments((prev) => prev.map((a) => (a.localId === localId ? { ...a, progress: pct } : a))),
        });
        setComposerAttachments((prev) =>
          prev.map((a) =>
            a.localId === localId
              ? { ...a, phase: "done" as const, progress: 100, docId: doc_id, kind: "kb_doc" as const }
              : a
          )
        );
        await refreshKnowledgeOptions();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "上传失败";
        setComposerAttachments((prev) =>
          prev.map((a) => (a.localId === localId ? { ...a, phase: "error" as const, error: msg } : a))
        );
      }
    })();
  };

  /** Kimi 式输入卡：空态（居中）与已有消息（贴底）共用同一外壳样式（见 composerChrome） */
  const renderComposer = (variant: "center" | "bottom") => {
    const boxClass = `${COMPOSER_SHELL_CLASS} w-full`;
    /** 贴底输入时菜单向上弹出，避免被屏幕下缘裁切 */
    const popoverPlacementClass =
      variant === "bottom"
        ? "absolute left-0 bottom-[calc(100%+10px)]"
        : "absolute left-0 top-[calc(100%+10px)]";
    const agentStopping = isAgentView && agentLoading;
    const sendDisabled = (!agentStopping && panelLoading) || composerUploading || !chatInput.trim();
    const waitingExcelUpload =
      activeWorkflowId === WF_DATA_PARSE_EXCEL_ID &&
      !composerAttachments.some((a) => a.kind === "excel_parse" && (a.phase === "uploading" || a.phase === "done"));
    const taPlaceholder = waitingExcelUpload
      ? "等待电子表：请用「+」→「上传文件」选择 .xlsx / .xls；上传成功后附件会显示在上方，再输入分析或画图需求。"
      : "有什么我能帮您的吗？";
    return (
      <div className="w-full">
        <div className={boxClass}>
          <div className="relative flex flex-col">
            {waitingExcelUpload ? (
              <div className="mx-3 mt-3 rounded-lg border border-amber-900/50 bg-amber-950/25 px-3 py-2 text-xs text-amber-200/90">
                当前工作流：<span className="font-medium">电子表数据解析</span> — 处于<strong>等待上传</strong>
                状态。请使用下方「+」→「上传文件」选择电子表；上传完成后文件将固定在输入区上方（与知识库附件一致），即可提问、画图或要表格。
              </div>
            ) : null}
            {uploadHint ? (
              <div
                className={`px-3 pt-3 text-xs ${uploadHint.includes("失败") ? "text-red-400" : CHART_POSITIVE_CLASS.textMuted}`}
              >
                {uploadHint}
              </div>
            ) : null}

            {composerAttachments.length > 0 ? (
              <div className="flex flex-wrap gap-2 px-3 pt-3">
                {composerAttachments.map((a) => (
                  <div
                    key={a.localId}
                    className={[
                      "flex min-w-[160px] max-w-[260px] flex-col gap-1.5 rounded-lg border px-2 py-1.5",
                      a.kind === "excel_parse"
                        ? `${CHART_POSITIVE_CLASS.attachmentBorder} ${CHART_POSITIVE_CLASS.attachmentBg}`
                        : "border-zinc-800 bg-zinc-900/45",
                    ].join(" ")}
                  >
                    <div className="flex items-start gap-2">
                      {a.kind === "excel_parse" ? (
                        <Table size={14} className={`mt-0.5 shrink-0 ${CHART_POSITIVE_CLASS.icon}`} aria-hidden />
                      ) : (
                        <FileText size={14} className="mt-0.5 shrink-0 text-zinc-400" aria-hidden />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-zinc-200" title={a.name}>
                          {a.name}
                        </div>
                        <div className="text-[11px] text-zinc-500">{formatBytes(a.size)}</div>
                        {a.kind === "excel_parse" && a.phase === "done" && a.dataParseSessionId ? (
                          <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500" title={a.dataParseSessionId}>
                            会话 {a.dataParseSessionId.slice(0, 10)}…
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeComposerAttachment(a.localId)}
                        className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                        aria-label="移除附件"
                      >
                        <X size={14} />
                      </button>
                    </div>
                    {a.phase === "uploading" ? (
                      <div className="h-1 overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className={`h-full rounded-full transition-[width] duration-150 ${CHART_POSITIVE_CLASS.progressBar}`}
                          style={{ width: `${Math.max(6, a.progress)}%` }}
                        />
                      </div>
                    ) : null}
                    {a.phase === "done" ? (
                      <div className={`flex items-center gap-1 text-[11px] ${CHART_POSITIVE_CLASS.textMuted}`}>
                        <Check size={12} strokeWidth={3} aria-hidden />
                        {a.kind === "excel_parse" ? "已应用 · 电子表解析" : "已上传"}
                      </div>
                    ) : null}
                    {a.phase === "error" ? (
                      <div className="text-[11px] leading-snug text-red-400">{a.error ?? "上传失败"}</div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

          <textarea
            ref={textareaRef}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(e) => {
              const ne = e.nativeEvent as unknown as { isComposing?: boolean } | undefined;
              const isComposing = composingRef.current || Boolean(ne?.isComposing);
              if (isComposing) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void (isAgentView ? handleAgentAsk() : handleAsk());
              }
            }}
            placeholder={taPlaceholder}
            rows={1}
            className={COMPOSER_TEXTAREA_CLASS}
          />

          <div className="flex items-center justify-between gap-3 px-3 pb-3 pt-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-zinc-400">
              {/* + 菜单：上传 + 知识库（按文件夹） */}
              <div className="relative">
                <button
                  ref={plusBtnRef}
                  type="button"
                  onClick={() => {
                    setPlusOpen((v) => !v);
                    setPlusTab("");
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950/40 text-zinc-200 hover:bg-zinc-900/60"
                  title="更多"
                >
                  <Plus size={16} />
                </button>
                {plusOpen && (
                  <div
                    id="ai-plus-popover"
                    className={`${popoverPlacementClass} z-30 w-[340px] rounded-xl border border-zinc-800 bg-zinc-950/95 p-2 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur`}
                  >
                    {plusTab === "" ? (
                      <div className="py-1">
                        <button
                          type="button"
                          onClick={() => {
                            setPlusOpen(false);
                            setPlusTab("");
                            fileInputRef.current?.click();
                          }}
                          className="w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-900/50 disabled:opacity-50"
                        >
                          <span className="flex items-center gap-2">
                            <Upload size={16} />
                            上传文件
                          </span>
                          <span className="text-xs text-zinc-500">
                            {activeWorkflowId === WF_DATA_PARSE_EXCEL_ID ? "PDF / Doc / Excel" : "PDF/Doc"}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPlusTab("kb")}
                          className="w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-900/50"
                        >
                          <span className="flex items-center gap-2">
                            <Folder size={16} />
                            选择知识库
                          </span>
                          <span className="flex items-center gap-1 text-xs text-zinc-500">
                            {selectedFolderIds.length ? `${selectedFolderIds.length} 个` : "未选择"}
                            <ChevronRight size={14} />
                          </span>
                        </button>
                      </div>
                    ) : plusTab === "kb" ? (
                      <div className="p-2">
                        <div className="flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => setPlusTab("")}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-zinc-200 hover:bg-zinc-900/50"
                          >
                            <ChevronLeft size={16} />
                            返回
                          </button>
                          <button
                            type="button"
                            onClick={refreshKnowledgeOptions}
                            className="rounded-lg px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-900/50"
                          >
                            刷新
                          </button>
                        </div>
                        <div className="mt-2 text-xs text-zinc-500">按文件夹选择（更简洁）</div>
                        <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-zinc-900 bg-zinc-950/40 p-2">
                          {loading ? (
                            <div className="text-sm text-zinc-500">加载中…</div>
                          ) : folders.length === 0 ? (
                            <div className="text-sm text-zinc-500">暂无文件夹</div>
                          ) : (
                            <div className="space-y-1">
                              {folders.map((f) => {
                                const docCount = f.doc_count ?? 0;
                                const disabled = docCount === 0;
                                return (
                                  <label
                                    key={f.folder_id}
                                    className={`flex items-center gap-2 rounded-md px-2 py-1 text-sm ${
                                      disabled
                                        ? "cursor-not-allowed text-zinc-500 opacity-60"
                                        : "text-zinc-200 hover:bg-zinc-900/40"
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={selectedFolderIds.includes(f.folder_id)}
                                      disabled={disabled}
                                      onChange={() => {
                                        if (!disabled) toggleFolder(f.folder_id);
                                      }}
                                    />
                                    <span className="truncate flex-1">{f.name}</span>
                                    <span className="text-xs text-zinc-600 shrink-0">{docCount} 篇</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <div className="mt-2 flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => setSelectedFolderIds([])}
                            className="rounded-lg px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-900/50"
                          >
                            清空
                          </button>
                          <button
                            type="button"
                            onClick={() => setPlusTab("kb_advanced")}
                            className="rounded-lg px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-900/50"
                          >
                            高级
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPlusOpen(false);
                              setPlusTab("");
                            }}
                            className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                          >
                            完成
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="p-2">
                        <div className="flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => setPlusTab("kb")}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-zinc-200 hover:bg-zinc-900/50"
                          >
                            <ChevronLeft size={16} />
                            返回
                          </button>
                          <button
                            type="button"
                            onClick={refreshKnowledgeOptions}
                            className="rounded-lg px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-900/50"
                          >
                            刷新
                          </button>
                        </div>

                        <div className="mt-2 text-xs text-zinc-500">高级范围：按集合/表细选（可与文件夹叠加）</div>

                        <div className="mt-2 max-h-72 overflow-y-auto space-y-3 rounded-lg border border-zinc-900 bg-zinc-950/40 p-2">
                          <div>
                            <div className="mb-1 text-xs text-zinc-400">集合</div>
                            <div className="space-y-2">
                              {groupedCollections.map(([spaceType, items]) => (
                                <div key={spaceType}>
                                  <div className="mb-1 text-[11px] text-zinc-500">{spaceType}</div>
                                  <div className="space-y-1">
                                    {items.map((c) => (
                                      <label key={c.collection_id} className="flex items-center gap-2 rounded-md px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-900/40">
                                        <input
                                          type="checkbox"
                                          checked={selectedCollectionIds.includes(c.collection_id)}
                                          onChange={() => toggleCollection(c.collection_id)}
                                        />
                                        <span className="truncate">{c.name}</span>
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div>
                            <div className="mb-1 text-xs text-zinc-400">表</div>
                            <div className="space-y-2">
                              {groupedTables.map(([spaceType, items]) => (
                                <div key={spaceType}>
                                  <div className="mb-1 text-[11px] text-zinc-500">{spaceType}</div>
                                  <div className="space-y-1">
                                    {items.map((t) => (
                                      <label key={t.table_id} className="flex items-center gap-2 rounded-md px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-900/40">
                                        <input type="checkbox" checked={selectedTableIds.includes(t.table_id)} onChange={() => toggleTable(t.table_id)} />
                                        <span className="truncate">
                                          {t.name}（{t.row_count}）
                                        </span>
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="mt-2 flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCollectionIds([]);
                              setSelectedTableIds([]);
                            }}
                            className="rounded-lg px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-900/50"
                          >
                            清空高级
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPlusOpen(false);
                              setPlusTab("");
                            }}
                            className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                          >
                            完成
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="relative">
                <button
                  ref={toolsBtnRef}
                  type="button"
                  onClick={() => {
                    setToolsOpen((v) => !v);
                    setSkillsOpen(false);
                    setPromptsOpen(false);
                    setWorkflowOpen(false);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950/40 text-zinc-200 hover:bg-zinc-900/60"
                  title="工具"
                >
                  <Wrench size={16} />
                </button>
                {toolsOpen && (
                  <div
                    id="ai-tools-popover"
                    className={`${popoverPlacementClass} z-20 w-[340px] rounded-xl border border-zinc-800 bg-zinc-950/95 p-3 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur`}
                  >
                    <div className="text-xs text-zinc-500 mb-2">工具（允许调用）</div>
                    <div className="space-y-2">
                      {toolConfigs.map((t) => (
                        <label key={t.id} className="flex items-center gap-2 text-xs text-zinc-200">
                          <input type="checkbox" checked={enabledTools.includes(t.id)} onChange={() => toggleEnabledTool(t.id)} />
                          <span className="truncate">{t.label}</span>
                        </label>
                      ))}
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => openConfigEditor("tools")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑配置
                      </button>
                      <button
                        type="button"
                        onClick={() => setToolsOpen(false)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="relative">
                <button
                  ref={skillsBtnRef}
                  type="button"
                  onClick={() => {
                    setSkillsOpen((v) => !v);
                    setToolsOpen(false);
                    setPromptsOpen(false);
                    setWorkflowOpen(false);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950/40 text-zinc-200 hover:bg-zinc-900/60"
                  title="技能"
                >
                  <Sparkles size={16} />
                </button>
                {skillsOpen && (
                  <div
                    id="ai-skills-popover"
                    className={`${popoverPlacementClass} z-20 w-[340px] rounded-xl border border-zinc-800 bg-zinc-950/95 p-3 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur`}
                  >
                    <div className="text-xs text-zinc-500 mb-2">技能（允许调用）</div>
                    <div className="space-y-2">
                      {skillConfigs.map((s) => (
                        <label key={s.id} className="flex items-center gap-2 text-xs text-zinc-200">
                          <input type="checkbox" checked={enabledSkills.includes(s.id)} onChange={() => toggleEnabledSkill(s.id)} />
                          <span className="truncate">{s.label}</span>
                        </label>
                      ))}
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => openConfigEditor("skills")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑配置
                      </button>
                      <button
                        type="button"
                        onClick={() => setSkillsOpen(false)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="relative">
                <button
                  ref={promptsBtnRef}
                  type="button"
                  onClick={() => {
                    setPromptsOpen((v) => !v);
                    setToolsOpen(false);
                    setSkillsOpen(false);
                    setWorkflowOpen(false);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950/40 text-zinc-200 hover:bg-zinc-900/60"
                  title="提示词（注入数据解析等）"
                >
                  <ScrollText size={16} />
                </button>
                {promptsOpen && (
                  <div
                    id="ai-prompts-popover"
                    className={`${popoverPlacementClass} z-20 w-[340px] rounded-xl border border-zinc-800 bg-zinc-950/95 p-3 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur`}
                  >
                    <div className="text-xs text-zinc-500 mb-2">提示词（勾选后随「电子表数据解析」请求拼接为 prompt_addon）</div>
                    <div className="max-h-64 space-y-2 overflow-y-auto">
                      {promptConfigs.map((p) => (
                        <label key={p.id} className="flex items-start gap-2 text-xs text-zinc-200">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={enabledPromptIds.includes(p.id)}
                            onChange={() => toggleEnabledPrompt(p.id)}
                          />
                          <span className="min-w-0">
                            <span className="font-medium">{p.label}</span>
                            <span className="ml-1 text-zinc-500">{p.id}</span>
                            {p.summary ? <div className="mt-0.5 text-[11px] text-zinc-500">{p.summary}</div> : null}
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => openConfigEditor("prompts")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑配置
                      </button>
                      <button
                        type="button"
                        onClick={() => setPromptsOpen(false)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {configModal ? (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                  <div className="w-full max-w-3xl rounded-xl border border-zinc-800 bg-zinc-950 p-4 shadow-[0_30px_90px_rgba(0,0,0,0.6)]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-zinc-200">
                          编辑配置：
                          {configModal.kind === "skills"
                            ? "技能"
                            : configModal.kind === "tools"
                              ? "工具"
                              : configModal.kind === "workflows"
                                ? "工作流"
                                : "提示词"}
                        </div>
                        <div className="mt-1 text-xs text-zinc-500">
                          保存后影响本机展示与勾选；「电子表数据解析」工作流已接 /api/data-parse 上传与对话及 prompt_addon。
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfigModal(null)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        关闭
                      </button>
                    </div>
                    <textarea
                      value={configModal.draftJson}
                      onChange={(e) => setConfigModal((prev) => (prev ? { ...prev, draftJson: e.target.value, error: undefined } : prev))}
                      className="mt-3 h-[50vh] w-full rounded-lg border border-zinc-800 bg-zinc-950/40 p-3 font-mono text-xs text-zinc-200 focus:outline-none"
                      spellCheck={false}
                    />
                    {configModal.error ? <div className="mt-2 text-xs text-red-400">{configModal.error}</div> : null}
                    <div className="mt-3 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setConfigModal(null)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={saveConfigEditor}
                        className="rounded-lg bg-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-900 hover:bg-white"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="relative">
                <button
                  ref={workflowBtnRef}
                  type="button"
                  onClick={() => {
                    setWorkflowOpen((v) => !v);
                    setToolsOpen(false);
                    setSkillsOpen(false);
                    setPromptsOpen(false);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950/40 text-zinc-200 hover:bg-zinc-900/60"
                  title="工作流"
                >
                  <Workflow size={16} />
                </button>
                {workflowOpen && (
                  <div
                    id="ai-workflow-popover"
                    className={`${popoverPlacementClass} z-20 w-[340px] rounded-xl border border-zinc-800 bg-zinc-950/95 p-3 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur`}
                  >
                    <div className="text-xs text-zinc-500 mb-2">工作流</div>
                    <div className="space-y-2">
                      {workflowConfigs.map((wf) => (
                        <button
                          key={wf.id}
                          type="button"
                          onClick={() => {
                            if (activeWorkflowId === wf.id) {
                              deactivateWorkflow();
                              return;
                            }
                            applyWorkflow(wf);
                          }}
                          className={[
                            "w-full rounded-lg border px-3 py-2 text-left text-xs hover:bg-zinc-900/60",
                            activeWorkflowId === wf.id
                              ? CHART_POSITIVE_CLASS.chipActive
                              : "border-zinc-800 bg-zinc-950/40 text-zinc-200",
                          ].join(" ")}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-medium">{wf.label}</div>
                            {activeWorkflowId === wf.id ? <Check size={14} strokeWidth={3} aria-hidden /> : null}
                          </div>
                          {wf.description ? <div className="mt-1 text-[11px] text-zinc-500 line-clamp-2">{wf.description}</div> : null}
                        </button>
                      ))}
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => openConfigEditor("workflows")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑配置
                      </button>
                      <button
                        type="button"
                        onClick={() => setWorkflowOpen(false)}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                )}
              </div>

            </div>
            <div className="flex shrink-0 items-center gap-2">
              {llmModelLabel ? (
                <span
                  className="inline-flex max-w-[180px] items-center gap-0.5 truncate text-xs text-zinc-500"
                  title={`当前模型：${llmModelLabel}`}
                >
                  <span className="truncate">{llmModelLabel}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden />
                </span>
              ) : null}
              {agentStopping ? (
                <button
                  type="button"
                  onClick={() => void handleAgentStop()}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-zinc-600 bg-zinc-800/90 text-zinc-200 shadow-sm hover:border-zinc-500 hover:bg-zinc-700/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  title={UI_AGENT.stopTaskTitle}
                  aria-label={UI_AGENT.stopTaskTitle}
                >
                  <Square className="h-4 w-4 fill-current" strokeWidth={0} aria-hidden />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void (isAgentView ? handleAgentAsk() : handleAsk())}
                  disabled={sendDisabled}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-zinc-900 hover:bg-white disabled:opacity-50"
                  title="发送"
                  aria-label="发送"
                >
                  {panelLoading ? <span className="text-[11px] font-medium">…</span> : <ArrowUp size={20} strokeWidth={2.2} />}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
        {variant === "center" ? (
          <>
            {/* 常用工作流（参考 Open WebUI 建议区：更大留白 + 列表项） */}
            <div className="mx-auto mt-6 w-full max-w-4xl">
              <div className="text-xs text-zinc-500">常用工作流</div>
              <div className="mt-3 space-y-1">
                {quickWorkflowPicks.map((it) => {
                  const statusUi = workflowStatusUiClass(it.status);
                  return (
                  <button
                    key={it.key}
                    type="button"
                    onClick={() => handleQuickWorkflowPick(it, { toggleIfActive: true })}
                    className={[
                      "group w-full rounded-xl px-4 py-2.5 text-left",
                      statusUi ? statusUi.listRowBorder : "bg-transparent hover:bg-zinc-900/20",
                    ].join(" ")}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        className={[
                          "text-sm font-medium group-hover:text-zinc-100",
                          statusUi ? statusUi.listTitle : "text-zinc-200",
                        ].join(" ")}
                      >
                        {it.title}
                      </div>
                      {it.status ? (
                        <span className={statusUi!.badge}>{WORKFLOW_STATUS_LABEL[it.status]}</span>
                      ) : null}
                    </div>
                    {it.subtitle ? (
                      <div className="mt-1 text-xs text-zinc-500 line-clamp-2">{it.subtitle}</div>
                    ) : null}
                  </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setActiveLeftView("workspace");
                    setWorkspaceTab("workflows");
                  }}
                  className="w-full rounded-xl bg-transparent px-4 py-2.5 text-left text-xs text-zinc-400 hover:bg-zinc-900/10"
                >
                  查看更多工作流…
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>
    );
  };

  const sidebarRowClass = (active: boolean) =>
    [
      "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left text-[15px] leading-snug transition-colors",
      active ? "bg-zinc-800/60 text-zinc-100" : "text-zinc-500 hover:bg-zinc-900/45 hover:text-zinc-300",
    ].join(" ");

  /** 会话条目在「历史对话」下：底色缩进于分组，文字相对底色保留 pl-3 内边距 */
  const sessionRowClass = (active: boolean) =>
    [
      "flex w-full items-start rounded-lg py-2.5 pl-3 pr-9 text-left text-[15px] leading-snug transition-colors",
      active ? "bg-zinc-800/60 text-zinc-100" : "text-zinc-500 hover:bg-zinc-900/45 hover:text-zinc-300",
    ].join(" ");
  const historySessionsIndentClass = "mt-1 space-y-0.5 pl-7";
  const chatBubbleUserStyle = {
    backgroundColor: BUSINESS_CHART_COLORS.current,
    color: "#f4f4f5",
  } as const;
  const chatBubbleAssistantClass =
    "min-w-0 break-words rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-2 text-sm leading-relaxed text-zinc-200";

  const sidebarIconClass = "mt-0.5 h-[18px] w-[18px] shrink-0 opacity-80";
  const agentAccent = AGENT_CHART_ACCENT_CLASS;

  /** Kimi 式：圆角框外边距 p-1（4px）/ md:p-1.5（6px）；滚动条贴框右缘 */
  const chatPanelSurfaceClass = "bg-zinc-900/25";
  const mainPanelFrameClass =
    `og-card-elev flex min-h-0 flex-1 flex-col overflow-hidden rounded-[length:var(--og-radius-panel)] border border-zinc-800/45 ${chatPanelSurfaceClass}`;
  const mainPanelOuterPadClass =
    "flex min-h-0 flex-1 flex-col p-1 md:p-1.5";
  const chatContentInnerClass = "mx-auto w-full min-w-0 max-w-3xl px-5 md:px-6";
  /** 固定顶区：仅占位对齐标题，不单独铺色（与框体/滚动区同一底色） */
  const chatTitleSyncSpacerClass = "shrink-0 h-5 md:h-[1.625rem]";
  const chatPanelScrollClass = `chat-panel-scroll ${OG_SCROLL_HOST_CLASS}`;
  const chatScrollViewportClass = "relative min-h-0 flex-1";
  const chatScrollAreaClass = `h-full min-h-0 overflow-y-auto overscroll-y-contain ${chatPanelScrollClass}`;
  const chatMessagesStackClass = "space-y-3 break-words pb-4 pt-0 [overflow-wrap:anywhere]";
  const chatScrollToBottomBtnClass =
    "absolute bottom-3 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-zinc-700/80 bg-zinc-900/95 text-zinc-300 shadow-lg backdrop-blur-sm transition-colors hover:bg-zinc-800 hover:text-zinc-100 right-[max(0.75rem,calc((100%-min(100%,48rem))/2))]";

  return (
    <div className="flex h-[calc(100dvh)] min-h-0 w-full">
      {/* 左侧：新对话 + 智能体/工作空间/历史会话导航 */}
      <aside className="hidden md:flex w-[300px] shrink-0 flex-col bg-transparent pt-6 md:pt-8">
        <div className="shrink-0 px-6 pb-3 md:px-8">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">AI内网</h1>
          <button
            type="button"
            onClick={() => {
              startNewChat();
              setActiveLeftView("chat");
            }}
            className="mt-4 flex w-full items-center justify-start gap-3 rounded-lg border border-zinc-700/70 bg-zinc-900/55 px-3 py-2.5 text-left text-[15px] font-medium text-zinc-100 transition-colors hover:bg-zinc-800/70"
            title="新对话"
          >
            <Plus size={18} className="shrink-0 text-zinc-300" />
            新对话
          </button>
        </div>

        <OgScrollArea
          className="min-h-0 flex-1"
          contentClassName="px-6 pb-5 md:px-8"
          overflow={historySidebarExpanded ? "y" : "hidden"}
          data-testid="ai-history-sidebar-scroll"
        >
          <nav className="space-y-1" aria-label="页内导航">
            <button
              type="button"
              onMouseDown={() => {
                suppressNextSessionClickRef.current = true;
                window.setTimeout(() => {
                  suppressNextSessionClickRef.current = false;
                }, 0);
              }}
              onClick={() => openAgentFromSidebar()}
              className={sidebarRowClass(activeLeftView === "agent")}
              title={UI_AGENT.label}
            >
              <Bot
                className={[sidebarIconClass, activeLeftView === "agent" ? agentAccent.icon : ""].join(" ")}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{UI_AGENT.label}</span>
            </button>
            <button
              type="button"
              onMouseDown={() => {
                suppressNextSessionClickRef.current = true;
                window.setTimeout(() => {
                  suppressNextSessionClickRef.current = false;
                }, 0);
              }}
              onClick={() => setActiveLeftView("workspace")}
              className={sidebarRowClass(activeLeftView === "workspace")}
              title="工作空间"
            >
              <Folder className={sidebarIconClass} aria-hidden />
              <span className="min-w-0 flex-1 truncate">工作空间</span>
            </button>
            {canUseReportAssistant ? (
              <button
                type="button"
                onMouseDown={() => {
                  suppressNextSessionClickRef.current = true;
                  window.setTimeout(() => {
                    suppressNextSessionClickRef.current = false;
                  }, 0);
                }}
                onClick={() => openReportFromSidebar()}
                className={sidebarRowClass(activeLeftView === "report_assistant")}
                title={UI_REPORT_ASSISTANT.label}
                data-testid="nav-report-assistant"
              >
                <ClipboardList
                  className={[
                    sidebarIconClass,
                    activeLeftView === "report_assistant" ? agentAccent.icon : "",
                  ].join(" ")}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate">{UI_REPORT_ASSISTANT.label}</span>
              </button>
            ) : null}
            <div className={sidebarRowClass(false)} aria-label="历史对话">
              <History className={sidebarIconClass} aria-hidden />
              <span className="min-w-0 flex-1 truncate">历史对话</span>
            </div>
          </nav>

          <div className={historySessionsIndentClass} role="list" aria-label="历史会话列表">
            {sortedSessionsForSidebar.length === 0 ? (
              <div className="py-2.5 pl-3 pr-2 text-left text-sm leading-relaxed text-zinc-600">
                {UI_AGENT.historyEmptyHint}
              </div>
            ) : (
              <>
              {sidebarHistorySessions.map((s) => {
                  const isReportSession = sessionModeOf(s) === "report";
                  const active =
                    s.id === activeSessionId &&
                    (isReportSession
                      ? activeLeftView === "report_assistant"
                      : activeLeftView !== "report_assistant");
                  const isAgentSession = sessionModeOf(s) === "agent";
                  const attachments = (s as { attachments?: Array<{ name?: string }> }).attachments;
                  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
                  return (
                    <div key={s.id} className="group relative" data-session-menu-root="1" role="listitem">
                      <button
                        type="button"
                        onClick={() => {
                          if (suppressNextSessionClickRef.current) return;
                          openSession(s.id);
                        }}
                        className={sessionRowClass(active)}
                        data-testid={isReportSession ? "sidebar-report-session" : undefined}
                      >
                        <span className="min-w-0 flex-1">
                          <span
                            className={[
                              "block truncate",
                              active ? "font-medium text-zinc-100" : "text-zinc-400 group-hover:text-zinc-300",
                            ].join(" ")}
                          >
                            {isReportSession ? (
                              <span className="inline-flex items-center gap-1.5">
                                <ClipboardList
                                  className={`h-3 w-3 shrink-0 ${agentAccent.iconMuted}`}
                                  aria-hidden
                                />
                                <span className="truncate">{s.title || "汇报对话"}</span>
                              </span>
                            ) : isAgentSession ? (
                              <span className="inline-flex items-center gap-1.5">
                                <Bot className={`h-3 w-3 shrink-0 ${agentAccent.iconMuted}`} aria-hidden />
                                <span className="truncate">
                                  {normalizeAgentDisplayText(s.title || UI_AGENT.sessionFallbackTitle)}
                                </span>
                              </span>
                            ) : (
                              s.title || "对话"
                            )}
                          </span>
                          {hasAttachments ? (
                            <span className="mt-1.5 flex flex-wrap gap-1">
                              {attachments!.slice(0, 3).map((a, i) => (
                                <span
                                  key={i}
                                  className="max-w-[108px] truncate rounded-md bg-zinc-900/70 px-1.5 py-0.5 text-[10px] text-zinc-500"
                                >
                                  {a?.name || "附件"}
                                </span>
                              ))}
                              {attachments!.length > 3 ? (
                                <span className="text-[10px] text-zinc-600">+{attachments!.length - 3}</span>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          setSessionMenuOpenId((cur) => (cur === s.id ? null : s.id));
                        }}
                        className={[
                          "absolute right-0.5 top-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500",
                          "hover:bg-zinc-900/60 hover:text-zinc-200",
                          active ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                        ].join(" ")}
                        title="更多"
                        aria-label="更多"
                      >
                        <MoreHorizontal size={16} />
                      </button>

                      {sessionMenuOpenId === s.id ? (
                        <div className="absolute right-0 top-9 z-30 w-32 rounded-lg border border-zinc-800 bg-zinc-950/95 p-1 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              deleteSession(s.id);
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-xs text-red-300 hover:bg-zinc-900/50"
                          >
                            <Trash2 size={14} />
                            删除
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              {hasMoreSidebarHistory && !historySidebarExpanded ? (
                <button
                  type="button"
                  onClick={() => setHistorySidebarExpanded(true)}
                  className={sessionRowClass(false)}
                >
                  <span className="min-w-0 flex-1 truncate text-zinc-500 hover:text-zinc-300">查看全部</span>
                </button>
              ) : null}
              </>
            )}
          </div>
        </OgScrollArea>
      </aside>

      {/* 右侧：主面板 */}
      <main className="flex min-h-0 flex-1 flex-col bg-zinc-950 pt-0">
        <input ref={fileInputRef} type="file" className="hidden" onChange={handleUploadFile} />
        {activeLeftView === "report_assistant" && canUseReportAssistant ? (
          <div className={mainPanelOuterPadClass}>
            <div className={mainPanelFrameClass}>
              {/* No title-sync spacer: blue header bar flush to frame top (same as Agent). */}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <ReportAssistantPanel
                  key={`report-entry-${reportEntryNonce}`}
                  restoreSessionId={reportRestoreSessionId}
                  onRestoreConsumed={handleReportRestoreConsumed}
                  onSessionsSynced={syncReportSessionsIntoSidebar}
                  onActiveSessionChange={handleReportActiveSessionChange}
                />
              </div>
            </div>
          </div>
        ) : null}

        {activeLeftView === "workspace" ? (
          <div className={mainPanelOuterPadClass}>
            <div className={mainPanelFrameClass}>
              <div className="shrink-0 border-b border-zinc-800/60 px-4 py-4 md:px-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-lg font-medium text-zinc-200">工作空间</div>
                </div>
                <div className="mt-4 flex items-center gap-5 text-sm text-zinc-400">
                  {(
                    [
                      ["knowledge", "知识库"],
                      ["pdf_packages", "大PDF文档包"],
                      ["prompts", "提示词"],
                      ["skills", "技能"],
                      ["tools", "工具"],
                      ["workflows", "工作流"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setWorkspaceTab(id)}
                      className={[
                        "pb-3 transition-colors",
                        workspaceTab === id
                          ? "border-b-2 border-zinc-200 text-zinc-200"
                          : "border-b-2 border-transparent hover:text-zinc-200",
                      ].join(" ")}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="relative min-h-0 flex-1">
              <div
                ref={workspaceScrollRef}
                className={`h-full min-h-0 overflow-y-auto p-4 md:p-5 ${chatPanelScrollClass}`}
              >
                {workspaceTab === "knowledge" ? (
                  <div className="relative min-h-[70vh] overflow-hidden rounded-xl border border-zinc-900 bg-zinc-950/40">
                    <div className="p-4">
                      <KnowledgeWorkspacePanel />
                    </div>
                  </div>
                ) : workspaceTab === "pdf_packages" ? (
                  <div className="rounded-xl border border-zinc-900 bg-zinc-950/40 p-4">
                    <PdfPackagesPanel
                      items={ragItems}
                      busyPackageId={ragBusyId}
                      onDownload={downloadRagExport}
                      onDelete={deleteRagPackage}
                    />
                  </div>
                ) : workspaceTab === "prompts" ? (
                  <div className="rounded-xl border border-zinc-900 bg-zinc-950/40 p-4">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-medium text-zinc-200">提示词（全站）</div>
                      <button
                        type="button"
                        onClick={() => openConfigEditor("prompts")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑 JSON
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-zinc-500">
                      术语与分层见仓库 <span className="font-mono text-zinc-400">docs/agent-skills-glossary.md</span>
                      ：此处登记<strong>全站可复用</strong>的 Prompt 设计（摘要 + 可选正文）；成熟 prompt/口径素材可写入{" "}
                      <span className="font-mono text-zinc-400">body</span> 或拆条。{UI_AGENT.skillLabel}
                      正文见「技能」Tab 中的仓库{" "}
                      <span className="font-mono text-zinc-400">SKILL.md</span>。
                    </p>
                    <div className="mt-3 space-y-2">
                      {promptConfigs.map((p) => (
                        <div key={p.id} className="rounded-lg border border-zinc-800 bg-zinc-950/20 p-3">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-zinc-200">{p.label}</div>
                              <div className="mt-1 text-xs text-zinc-500 font-mono">{p.id}</div>
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-2 text-[11px] text-zinc-500">
                              {p.role ? (
                                <span className="rounded border border-zinc-800 px-1.5 py-0.5 font-mono">{p.role}</span>
                              ) : null}
                              {p.scope ? (
                                <span className="rounded border border-zinc-800 px-1.5 py-0.5 font-mono">{p.scope}</span>
                              ) : null}
                            </div>
                          </div>
                          {p.description ? <div className="mt-2 text-xs text-zinc-400">{p.description}</div> : null}
                          {p.summary ? <div className="mt-2 text-[11px] text-zinc-500">摘要：{p.summary}</div> : null}
                          {p.body && p.body.trim() ? (
                            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-zinc-900 bg-zinc-950/40 p-2 text-[11px] text-zinc-300">
                              {p.body}
                            </pre>
                          ) : (
                            <div className="mt-2 text-[11px] text-zinc-600">（正文可在「编辑 JSON」中填写 body 字段）</div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : workspaceTab === "skills" ? (
                  <div className="rounded-xl border border-zinc-900 bg-zinc-950/40 p-4">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-medium text-zinc-200">技能（SKILL.md）</div>
                      <button
                        type="button"
                        onClick={() => openConfigEditor("skills")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑 JSON
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-zinc-500">
                      正文来自后端{" "}
                      <span className="font-mono text-zinc-400">backend/data/agent_skills/&lt;skill_id&gt;/SKILL.md</span>（
                      <span className="font-mono text-zinc-400">manifest.json</span> 登记）。勾选「启用」后，对应文档会注入当前对话的 system，模型须按文档约束执行。
                    </p>
                    {skillCatalogLoading ? (
                      <div className="mt-3 text-xs text-zinc-500">正在加载 SKILL.md…</div>
                    ) : skillCatalogError ? (
                      <div className="mt-3 text-xs text-amber-400">{skillCatalogError}</div>
                    ) : null}
                    <div className="mt-3 space-y-2">
                      {skillConfigs.map((s) => {
                        const doc = skillCatalog?.find((d) => d.id === s.id);
                        return (
                          <div key={s.id} className="rounded-lg border border-zinc-800 bg-zinc-950/20 p-3">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-zinc-200">{s.label}</div>
                                <div className="mt-1 text-xs text-zinc-500 font-mono">{s.id}</div>
                              </div>
                              <label className="flex items-center gap-2 text-xs text-zinc-200">
                                <input type="checkbox" checked={enabledSkills.includes(s.id)} onChange={() => toggleEnabledSkill(s.id)} />
                                启用
                              </label>
                            </div>
                            {doc?.name && doc.name !== s.id ? (
                              <div className="mt-1 text-[11px] text-zinc-500">SKILL 名：{doc.name}</div>
                            ) : null}
                            {doc?.description ? <div className="mt-1 text-[11px] text-zinc-500">{doc.description}</div> : null}
                            {s.description ? <div className="mt-2 text-xs text-zinc-400">{s.description}</div> : null}
                            {s.trigger_hint ? <div className="mt-1 text-[11px] text-zinc-500">触发：{s.trigger_hint}</div> : null}
                            {s.example ? <div className="mt-2 rounded border border-zinc-900 bg-zinc-950/40 p-2 text-[11px] text-zinc-300">{s.example}</div> : null}
                            <details className="mt-2 rounded border border-zinc-900 bg-zinc-950/40">
                              <summary className="cursor-pointer select-none px-2 py-1.5 text-[11px] text-zinc-400 hover:text-zinc-300">
                                查看 SKILL.md 全文
                              </summary>
                              {doc?.raw_markdown ? (
                                <pre className="max-h-[min(70vh,520px)] overflow-auto whitespace-pre-wrap border-t border-zinc-900 p-2 text-[11px] leading-relaxed text-zinc-300">
                                  {doc.raw_markdown}
                                </pre>
                              ) : (
                                <div className="border-t border-zinc-900 px-2 py-2 text-[11px] text-zinc-600">
                                  未找到该技能的 SKILL.md（请检查后端 manifest 与文件路径）。
                                </div>
                              )}
                            </details>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : workspaceTab === "tools" ? (
                  <div className="rounded-xl border border-zinc-900 bg-zinc-950/40 p-4">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-medium text-zinc-200">工具配置</div>
                      <button
                        type="button"
                        onClick={() => openConfigEditor("tools")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑 JSON
                      </button>
                    </div>
                    <div className="mt-3 space-y-2">
                      {toolConfigs.map((t) => (
                        <div key={t.id} className="rounded-lg border border-zinc-800 bg-zinc-950/20 p-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-zinc-200">{t.label}</div>
                              <div className="mt-1 text-xs text-zinc-500 font-mono">{t.id}</div>
                            </div>
                            <label className="flex items-center gap-2 text-xs text-zinc-200">
                              <input type="checkbox" checked={enabledTools.includes(t.id)} onChange={() => toggleEnabledTool(t.id)} />
                              启用
                            </label>
                          </div>
                          {t.description ? <div className="mt-2 text-xs text-zinc-400">{t.description}</div> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : workspaceTab === "workflows" ? (
                  <div className="rounded-xl border border-zinc-900 bg-zinc-950/40 p-4">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-medium text-zinc-200">工作流</div>
                      <button
                        type="button"
                        onClick={() => openConfigEditor("workflows")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-900/60"
                      >
                        编辑 JSON
                      </button>
                    </div>
                    <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2">
                      {workflowConfigs.map((wf) => (
                        <button
                          key={wf.id}
                          type="button"
                          onClick={() => {
                            const prompt = (wf.example_prompt || "").trim();
                            if (prompt) setChatInput((prev) => (prev ? `${prev}\n${prompt}` : prompt));
                          }}
                          className="rounded-lg border border-zinc-800 bg-zinc-950/20 p-3 text-left hover:bg-zinc-900/40"
                        >
                          <div className="text-sm font-medium text-zinc-200">{wf.label}</div>
                          {wf.description ? <div className="mt-1 text-xs text-zinc-500">{wf.description}</div> : null}
                          {wf.example_prompt ? (
                            <div className="mt-2 rounded border border-zinc-900 bg-zinc-950/40 p-2 text-[11px] text-zinc-300 line-clamp-4">
                              {wf.example_prompt}
                            </div>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
              <OgCustomScrollbar scrollRef={workspaceScrollRef} />
              </div>
            </div>
          </div>
        ) : null}

        {isConversationView ? (
          <div className={mainPanelOuterPadClass}>
            <div className={mainPanelFrameClass}>
              {isAgentView ? (
                <AiPanelHeaderBar
                  icon={<Bot className={`h-4 w-4 ${agentAccent.icon}`} aria-hidden />}
                  title={UI_AGENT.label}
                  description="与「对话」共用输入区、知识库与技能；有范围时预检索后按模式分流"
                  trailing={
                    <div
                      className={`ml-auto flex rounded-lg p-0.5 text-xs ${agentAccent.modeGroup}`}
                      role="group"
                      aria-label={UI_AGENT.modeAriaLabel}
                    >
                      {(
                        [
                          ["fast", "快速"],
                          ["standard", "标准"],
                          ["deep", "深度"],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          disabled={agentLoading}
                          onClick={() => setAgentMode(mode)}
                          className={`rounded-md px-2.5 py-1 transition-colors ${
                            agentMode === mode ? agentAccent.modeActive : agentAccent.modeIdle
                          }`}
                          title={
                            mode === "fast"
                              ? "预检索后直接本地综合，响应最快"
                              : mode === "deep"
                                ? "Hermes 深度编排，允许多轮 MCP"
                                : "默认：Hermes 标准编排，简单问句可自动走快速"
                          }
                        >
                          {label}
                        </button>
                      ))}
                      {agentKbWriteUiEnabled && agentMode === "deep" ? (
                        <label
                          className={`ml-2 flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs ${
                            allowKbWrite ? agentAccent.modeActive : "text-zinc-500"
                          }`}
                          title="开启后允许 Agent 通过 MCP 将报告/摘要写入当前知识库文件夹（默认只读检索，防止误改库）"
                        >
                          <input
                            type="checkbox"
                            className="rounded border-zinc-600 bg-zinc-900"
                            checked={allowKbWrite}
                            disabled={agentLoading}
                            onChange={(e) => setAllowKbWrite(e.target.checked)}
                          />
                          写库
                          <span className="sr-only">允许写入知识库</span>
                        </label>
                      ) : null}
                    </div>
                  }
                />
              ) : null}
              {panelMessages.length === 0 ? (
                <div className="relative min-h-0 flex-1">
                <div
                  ref={chatContainerRef}
                  className={`flex h-full min-h-0 flex-col overflow-y-auto ${chatPanelScrollClass}`}
                >
                  <div className="flex min-h-full flex-1 flex-col items-center justify-center py-10">
                    <div className={`w-full text-center ${chatContentInnerClass}`}>
                      <p className="mx-auto max-w-lg text-sm leading-relaxed text-zinc-500">
                        {isAgentView
                          ? "描述任务即可。与「对话」相同：用「+」选择知识库、上传附件，在工具栏勾选技能。"
                          : startAreaHint ?? "尽管问。需要知识库检索时，在输入框「+」里选择文件夹。"}
                      </p>
                      {isAgentView ? (
                        <div className="mt-6 flex flex-col items-center gap-2">
                          {canUseReportAssistant ? (
                            <button
                              type="button"
                              onClick={() => openReportFromSidebar()}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-900/45 bg-blue-950/25 px-3 py-1.5 text-xs text-zinc-200 hover:bg-blue-950/40"
                              title={UI_REPORT_ASSISTANT.visibilityHint}
                            >
                              <ClipboardList className="h-3.5 w-3.5 opacity-80" aria-hidden />
                              {UI_REPORT_ASSISTANT.demotedChipHint}
                            </button>
                          ) : null}
                          {WORK_REPORT_QUICK_PICKS_DEMOTED ? (
                            <button
                              type="button"
                              onClick={() => setShowDemotedWorkReportPicks((v) => !v)}
                              className="text-[11px] text-zinc-600 underline-offset-2 hover:text-zinc-400 hover:underline"
                            >
                              {showDemotedWorkReportPicks ? "收起旧快捷入口" : "显示旧快捷入口（已降级）"}
                            </button>
                          ) : null}
                          {showDemotedWorkReportPicks ? (
                            <div className="flex flex-wrap items-center justify-center gap-1.5 opacity-70">
                              {WORK_REPORT_QUICK_PICKS.map((it) => (
                                <button
                                  key={it.key}
                                  type="button"
                                  onClick={() => handleWorkReportQuickPick(it)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-700/60 bg-transparent px-2.5 py-1 text-[11px] text-zinc-400 hover:bg-zinc-900/40"
                                  title={`${it.subtitle || it.title}（非主入口）`}
                                >
                                  <span>{it.title}</span>
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="mt-8 w-full">{renderComposer("center")}</div>
                    </div>
                  </div>
                </div>
                <OgCustomScrollbar scrollRef={chatContainerRef} />
                </div>
              ) : (
                <>
                  <div className={chatTitleSyncSpacerClass} aria-hidden />
                  <div className={chatScrollViewportClass}>
                    <div ref={chatContainerRef} className={chatScrollAreaClass}>
                      <div className={chatContentInnerClass}>
                        <div className={chatMessagesStackClass}>
                  {panelMessages.map((m, idx) => {
                    const isLastMsg = idx === panelMessages.length - 1;
                    const awaitingReply =
                      panelLoading && isLastMsg && m.role === "assistant" && !(m.content || "").trim();
                    const trace =
                      m.agentTrace ||
                      (m.streamStatus?.length ? traceFromLegacyStreamStatus(m.streamStatus) : undefined);
                    return (
                    <div key={idx} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                      {m.role === "assistant" ? (
                        <div className={assistantMessageRowClass(isAgentView)}>
                          <div className="shrink-0 pt-0.5">
                            <AiAvatar
                              compact
                              status={awaitingReply || (panelLoading && isLastMsg) ? "thinking" : "idle"}
                            />
                          </div>
                          <div
                            className={[
                              assistantMessageBubbleWrapClass(isAgentView),
                              chatBubbleAssistantClass,
                            ].join(" ")}
                          >
                            {isAgentView && (m.agentReasoning || "").trim() ? (
                              <AgentReasoningPanel
                                text={m.agentReasoning}
                                streaming={awaitingReply || (panelLoading && isLastMsg)}
                              />
                            ) : null}
                            {isAgentView && (trace?.length || m.agentMeta) ? (
                              <AgentTracePanel
                                trace={trace}
                                meta={m.agentMeta}
                                defaultOpen={awaitingReply}
                                forceOpen={awaitingReply || (panelLoading && isLastMsg)}
                                streaming={awaitingReply || (panelLoading && isLastMsg)}
                              />
                            ) : null}
                            {awaitingReply ? (
                              <div
                                className="flex items-center gap-2 py-1 text-xs text-zinc-500"
                                role="status"
                                aria-live="polite"
                              >
                                <TypingIndicator />
                                <span>加载中…</span>
                              </div>
                            ) : null}
                            {(m.content || "").trim() ? (
                              <MarkdownBubble text={m.content} />
                            ) : null}
                            {m.chart_spec && Object.keys(m.chart_spec).length > 0 && (
                              <div className="mt-2">
                                <AiInlineChart spec={m.chart_spec} />
                                <details className="mt-1 cursor-pointer">
                                  <summary className="text-xs text-zinc-200/70 hover:text-zinc-100">查看 chart_spec 原始数据</summary>
                                  <pre className="mt-1 max-h-36 max-w-full overflow-x-auto whitespace-pre-wrap break-all text-[11px] text-zinc-200/80">
                                    {JSON.stringify(m.chart_spec, null, 2)}
                                  </pre>
                                </details>
                              </div>
                            )}
                            {m.table_spec && m.table_spec.columns?.length ? (
                              <div className="mt-2">
                                <AiInlineTable spec={m.table_spec} />
                                <details className="mt-1 cursor-pointer">
                                  <summary className="text-xs text-zinc-200/70 hover:text-zinc-100">查看 table_spec 原始数据</summary>
                                  <pre className="mt-1 max-h-36 max-w-full overflow-x-auto whitespace-pre-wrap break-all text-[11px] text-zinc-200/80">
                                    {JSON.stringify(m.table_spec, null, 2)}
                                  </pre>
                                </details>
                              </div>
                            ) : null}
                            {m.public_card ? <WorkReportResultCard card={m.public_card} /> : null}
                            {m.citations && m.citations.length > 0 && (
                              <div className="mt-2">
                                <details className="cursor-pointer">
                                  <summary className="text-xs text-zinc-200/80 hover:text-zinc-100">citations（{m.citations.length}）</summary>
                                  <pre className="mt-2 whitespace-pre-wrap text-xs text-zinc-200/80">{JSON.stringify(m.citations, null, 2)}</pre>
                                </details>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div
                          className="max-w-[85%] min-w-0 break-words rounded-2xl px-4 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]"
                          style={chatBubbleUserStyle}
                        >
                          {m.content}
                        </div>
                      )}
                    </div>
                  );
                  })}
                  {/* 对话模式：仅有 user、尚无 assistant 占位 */}
                  {panelLoading && panelMessages.length > 0 && panelMessages[panelMessages.length - 1].role === "user" && (
                    <div className="flex justify-start">
                      <div className={assistantMessageRowClass(isAgentView)}>
                        <div className="shrink-0 pt-1">
                          <AiAvatar compact status="thinking" />
                        </div>
                        <div
                          className={[
                            assistantMessageBubbleWrapClass(isAgentView),
                            chatBubbleAssistantClass,
                          ].join(" ")}
                        >
                          <div className="flex items-center gap-2 text-xs text-zinc-500">
                            <TypingIndicator />
                            <span>加载中…</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                        </div>
                        <div ref={chatEndRef} className="h-px shrink-0 scroll-mt-4" aria-hidden />
                      </div>
                    </div>
                    {showScrollToBottom ? (
                      <button
                        type="button"
                        onClick={() => scrollChatToBottom("smooth")}
                        className={chatScrollToBottomBtnClass}
                        title="回到最新对话"
                        aria-label="回到最新对话"
                      >
                        <ArrowDown size={18} strokeWidth={2} />
                      </button>
                    ) : null}
                    <OgCustomScrollbar scrollRef={chatContainerRef} />
                  </div>

                  <div className={COMPOSER_DOCK_CLASS}>
                    <div className={COMPOSER_INNER_CLASS}>
                    <div className="flex flex-wrap items-center gap-1.5 pb-3">
                      {isAgentView && canUseReportAssistant ? (
                        <button
                          type="button"
                          onClick={() => openReportFromSidebar()}
                          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-blue-900/45 bg-blue-950/20 px-2.5 py-1 text-xs text-zinc-300 hover:bg-blue-950/35"
                          title={UI_REPORT_ASSISTANT.demotedChipHint}
                        >
                          <ClipboardList className="h-3 w-3 opacity-80" aria-hidden />
                          <span>{UI_REPORT_ASSISTANT.label}</span>
                        </button>
                      ) : null}
                      {isAgentView && showDemotedWorkReportPicks
                        ? WORK_REPORT_QUICK_PICKS.map((it) => (
                            <button
                              key={it.key}
                              type="button"
                              onClick={() => handleWorkReportQuickPick(it)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-700/60 bg-transparent px-2.5 py-1 text-[11px] text-zinc-500 hover:bg-zinc-900/30"
                              title={`${it.subtitle || it.title}（已降级）`}
                            >
                              <span>{it.title}</span>
                            </button>
                          ))
                        : null}
                      {isAgentView && WORK_REPORT_QUICK_PICKS_DEMOTED ? (
                        <button
                          type="button"
                          onClick={() => setShowDemotedWorkReportPicks((v) => !v)}
                          className="shrink-0 rounded-full bg-transparent px-2.5 py-1 text-[11px] text-zinc-600 hover:bg-zinc-900/10 hover:text-zinc-400"
                        >
                          {showDemotedWorkReportPicks ? "收起旧入口" : "旧快捷…"}
                        </button>
                      ) : null}
                      {!isAgentView
                        ? quickWorkflowChipPicks.map((it) => {
                            const statusUi = workflowStatusUiClass(it.status);
                            const statusSuffix = it.status ? `（${WORKFLOW_STATUS_LABEL[it.status]}）` : "";
                            return (
                            <button
                              key={it.key}
                              type="button"
                              onClick={() => handleQuickWorkflowPick(it)}
                              className={[
                                "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs hover:bg-zinc-900/20",
                                statusUi ? statusUi.chipBorder : "bg-transparent text-zinc-200",
                              ].join(" ")}
                              title={`${it.subtitle || it.title}${statusSuffix}`}
                            >
                              <span>{it.title}</span>
                              {it.status ? (
                                <span className={statusUi!.chipBadge}>{WORKFLOW_STATUS_LABEL[it.status]}</span>
                              ) : null}
                            </button>
                            );
                          })
                        : null}
                      <button
                        type="button"
                        onClick={() => {
                          setActiveLeftView("workspace");
                          setWorkspaceTab("workflows");
                        }}
                        className="shrink-0 rounded-full bg-transparent px-2.5 py-1 text-xs text-zinc-400 hover:bg-zinc-900/10"
                      >
                        更多…
                      </button>
                    </div>
                    <div className="pt-0">{renderComposer("bottom")}</div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
