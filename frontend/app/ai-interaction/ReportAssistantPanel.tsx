"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  COMPOSER_DOCK_CLASS,
  COMPOSER_INNER_CLASS,
  COMPOSER_SEND_BTN_CLASS,
  COMPOSER_SHELL_CLASS,
  COMPOSER_TEXTAREA_CLASS,
  COMPOSER_TOOLBAR_CLASS,
  adjustComposerTextareaHeight,
} from "./composerChrome";
import {
  AGENT_CHART_ACCENT_CLASS,
  BUSINESS_CHART_COLORS,
} from "../lib/business_chart_colors";
import { UI_REPORT_ASSISTANT } from "../lib/ui_labels";
import {
  OgCustomScrollbar,
  OgScrollArea,
  OG_SCROLL_HOST_CLASS,
} from "../components/OgCustomScrollbar";
import AiAvatar from "./AiAvatar";
import AiPanelHeaderBar from "./AiPanelHeaderBar";
import { MarkdownBubble } from "./MarkdownBubble";
import TypingIndicator from "./TypingIndicator";
import WorkReportResultCard from "./WorkReportResultCard";
import WorkReportPreviewModal from "./WorkReportPreviewModal";
import WorkReportBeforeAfterModal from "./WorkReportBeforeAfterModal";
import {
  shouldShowWorkReportSubmit,
  workReportKindLabel,
  workReportRowForPreview,
  workReportStatusLabel,
  type WorkReportPublicCard,
} from "./workReportPublicCard";
import {
  DEPT_FILTER_BASIC_CHIP,
  DEPT_WEEKLY_SYNTH_CHIP,
  PERSONAL_MONTHLY_SYNTH_CHIP,
  PERSONAL_WEEKLY_SYNTH_CHIP,
  buildDeptFilterHermesPolishPrompt,
  buildDeptWeeklyHermesPolishPrompt,
  buildPersonalMonthlyHermesPolishPrompt,
  buildPersonalWeeklyHermesPolishPrompt,
  formatDeptFilterCompareBubbles,
  normalizeOpenCrossChecklist,
  type OpenCrossChecklistEntry,
} from "./reportAssistantWeeklyFlows";
import {
  assistantMessageBubbleWrapClass,
  assistantMessageRowClass,
} from "./agentLayoutUtils";
import {
  accumulateWorkReportDraft,
  applyCrossPeriodDisposition,
  blockingFinalizeReasons,
  defaultPeriod,
  defaultWorkReportTitle,
  detectCrossPeriodDisposition,
  detectWorkReportGaps,
  collectRawOpenCrossPeriodHintStrings,
  extractOpenCrossPeriodHints,
  formatOpenCrossItemsAsNumberedAsks,
  mergeCrossPeriodOpenItems,
  parseCrossPeriodHintStrings,
  formatWorkReportConfirmMarkdown,
  inferAskedSectionFromAssistant,
  normalizeWorkReportAssistantMarkdown,
  parseHermesConfirmMarkdown,
  polishWorkReportBody,
  resolveWorkReportDraftFromHermes,
  sanitizeHermesWorkReportReply,
  sanitizeWorkReportTitle,
  scrubCarryoverFromProgressBody,
  structureWorkReportNl,
  type WorkReportKind,
} from "./workReportStructure";
import {
  deleteWorkReport,
  fetchCrossPeriodHints,
  fetchDeptWeeklyOpenCrossChecklist,
  fetchWorkReport,
  fetchWorkReportAssistantBootstrap,
  fetchWorkReportMeHints,
  filterBasicFinanceOps,
  finalizeWorkReport,
  listWorkReports,
  retryWorkReportFeishuSync,
  saveWorkReportDraft,
  submitWorkReport,
  synthesizeDeptWeeklyFromMembers,
  synthesizePersonalMonthlyFromWeeklies,
  synthesizePersonalWeeklyFromDailies,
  type CrossPeriodHintRow,
  type WorkReportAssistantBootstrap,
  type WorkReportRow,
} from "./workReportsApi";
import {
  buildHistoryIndexHint,
  buildReportAssistantContextMessage,
  extractReportPeriodFromQuery,
  isReportHistoryIntent,
  requestHermesCrossPeriodNag,
  softenReportAssistantStatus,
  streamReportAssistantHermes,
  stripReportEvidenceSpam,
  type ReportHermesChatMessage,
} from "./reportAssistantHermes";
import {
  CONTINUE_EDIT_POLISH_ALL_CHIP,
  buildContinueEditPolishAllUserPrompt,
  buildContinueInAssistantAnalyzeUserPrompt,
  buildContinueInAssistantFillUserPrompt,
  buildContinueInAssistantLoadedNotice,
  inferTargetReportKindFromText,
  isVagueReviseReportIntent,
  resolveContinueInAssistantLoad,
  resolveFinalizeWritingContext,
  resolveWritingContextForConfirm,
  vagueReviseClarifyPrompt,
} from "./reportAssistantWritingContext";
import {
  CROSS_NAG_LOADING_HINT,
  buildReportAssistantWelcomeText,
  reportAssistantMessageUsesAssistantChrome,
  shouldAttachWorkReportProductCard,
  shouldShowCrossNagLoadingTip,
  shouldShowReportFinalizeChip,
  shouldShowStickyResultCard,
} from "./reportAssistantFinalizeChrome";
import {
  isBlankReportSession,
  loadReportAssistantStore,
  saveReportAssistantStore,
  sessionTitleFromMessages,
  toReportSidebarStub,
  type ReportAssistantSession,
  type ReportChatMsgPersisted,
  type ReportSidebarStub,
} from "./reportAssistantSessions";

export type ReportAssistantPanelProps = {
  /** 侧栏「历史对话」点选汇报会话时传入 */
  restoreSessionId?: string | null;
  onRestoreConsumed?: () => void;
  /** 同步 stub 到主侧栏历史对话 */
  onSessionsSynced?: (stubs: ReportSidebarStub[]) => void;
  onActiveSessionChange?: (id: string | null) => void;
};

type ChatRole = "system" | "user" | "assistant";
type ChatMsg = {
  id: string;
  role: ChatRole;
  text: string;
  card?: WorkReportPublicCard | null;
};

function uid(): string {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 日报空白开写；个人周/月报主路径为 synthesize + Hermes 初稿。 */
const START_CHIPS: Array<{ id: string; label: string; kind: WorkReportKind }> = [
  { id: "daily", label: "写今日日报", kind: "personal_daily" },
];

const bubbleUserStyle = {
  backgroundColor: BUSINESS_CHART_COLORS.current,
  color: "#f4f4f5",
} as const;

/** 确认稿/助理/系统提示气泡：与普通对话助手同 chrome；行宽固定 w-[85%]。 */
const bubbleAssistantClass =
  "min-w-0 break-words rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-2 text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]";

const chipClass =
  "rounded-md border border-zinc-800 bg-zinc-900/40 px-2.5 py-1 text-xs text-zinc-400 transition-colors hover:border-blue-900/45 hover:bg-blue-950/25 hover:text-zinc-200 disabled:opacity-50";

export default function ReportAssistantPanel({
  restoreSessionId = null,
  onRestoreConsumed,
  onSessionsSynced,
  onActiveSessionChange,
}: ReportAssistantPanelProps = {}) {
  const [me, setMe] = useState<Awaited<ReturnType<typeof fetchWorkReportMeHints>> | null>(null);
  const [kind, setKind] = useState<WorkReportKind>("personal_daily");
  const [period, setPeriod] = useState("");
  const [title, setTitle] = useState("");
  const [bodyMd, setBodyMd] = useState("");
  const [reportId, setReportId] = useState<string | null>(null);
  const [card, setCard] = useState<WorkReportPublicCard | null>(null);
  const [history, setHistory] = useState<WorkReportRow[]>([]);
  const [crossApiHints, setCrossApiHints] = useState<CrossPeriodHintRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  /** 「继续改」对照分析完成后露出「按建议润色整份」chip */
  const [showContinueEditPolishChip, setShowContinueEditPolishChip] = useState(false);
  /** 部门周报合成时的跨期硬清单（含负责人）；润色/继续改须再注入 Hermes */
  const [openCrossChecklist, setOpenCrossChecklist] = useState<
    OpenCrossChecklistEntry[]
  >([]);
  /** 最近一次确认稿对应的 kind；定稿作用域优先于 sticky 会话 kind */
  const [lastConfirmKind, setLastConfirmKind] = useState<WorkReportKind | null>(null);

  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [sessionBooted, setSessionBooted] = useState(false);
  const [crossNagShown, setCrossNagShown] = useState(false);
  /** Hermes 跨期提醒请求中：对话区临时小机器人加载提示 */
  const [crossNagLoading, setCrossNagLoading] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [previewRow, setPreviewRow] = useState<WorkReportRow | null>(null);
  const [chatSessions, setChatSessions] = useState<ReportAssistantSession[]>([]);
  const [activeChatSessionId, setActiveChatSessionId] = useState<string | null>(null);
  const [hermesSessionId, setHermesSessionId] = useState<string | null>(null);
  const [streamHint, setStreamHint] = useState<string | null>(null);
  const [kbBootstrap, setKbBootstrap] = useState<WorkReportAssistantBootstrap | null>(null);
  const [kbBootDone, setKbBootDone] = useState(false);
  /** 定稿后底部结果卡可关；避免「定稿」条永久粘滞 */
  const [cardStripDismissed, setCardStripDismissed] = useState(false);
  /** synthesize 种子后、Hermes 确认稿落库前：隐藏成品卡 */
  const [awaitingHermesConfirm, setAwaitingHermesConfirm] = useState(false);
  /** 部门周报过滤前后对照 */
  const [filterCompare, setFilterCompare] = useState<{
    before_body_md: string;
    after_body_md: string;
    removed_items: string[];
    message: string;
  } | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const hermesAbortRef = useRef<AbortController | null>(null);
  const crossNagAbortRef = useRef<AbortController | null>(null);
  const crossNagInFlightRef = useRef(false);
  const persistHydratedRef = useRef(false);
  const skipNextBootGreetingRef = useRef(false);
  const chatSessionsRef = useRef<ReportAssistantSession[]>([]);
  const reportChatSessionIdRef = useRef(
    `report_${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Date.now()}`,
  );

  /** 上期未结 raw hints（可含多日）——Hermes 跨期提醒素材；不做客户端事项归并。 */
  const crossRawHints = useMemo(() => {
    if (crossApiHints.length) {
      return crossApiHints
        .map((h) => `${h.label}：${h.snippet}`)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
    }
    return collectRawOpenCrossPeriodHintStrings(history, { limit: 12 });
  }, [crossApiHints, history]);

  /** 确定性归并后的线索（编号问项 / Hermes 失败 fallback 展示用）。 */
  const crossStrip = useMemo(() => {
    if (crossRawHints.length) {
      const merged = mergeCrossPeriodOpenItems(parseCrossPeriodHintStrings(crossRawHints), {
        limit: 3,
      });
      return merged.length ? merged.map((m) => m.displayLine) : crossRawHints.slice(0, 3);
    }
    return extractOpenCrossPeriodHints(history);
  }, [crossRawHints, history]);

  // 就绪：工具结果卡 / 本地已组稿。质量主路径靠 Agent；本地有正文时用软门隐藏按钮。
  const localSoftBlocked =
    Boolean(bodyMd.trim()) &&
    blockingFinalizeReasons({
      period: period || defaultPeriod(kind),
      body_md: bodyMd,
      report_kind: kind,
    }).length > 0;
  const lastUserText = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === "user" && (m.text || "").trim()) return m.text;
    }
    return "";
  }, [messages]);
  const showFinalize = shouldShowReportFinalizeChip({
    draftReady,
    bodyMd,
    reportId,
    cardStatus: card?.status,
    localSoftBlocked,
    lastUserText,
  });
  const showStickyCard = shouldShowStickyResultCard({
    hasCard: Boolean(card),
    dismissed: cardStripDismissed,
    awaitingHermesConfirm,
  });
  const showCrossNagLoadingTip = shouldShowCrossNagLoadingTip({ crossNagLoading });

  const showSubmit = shouldShowWorkReportSubmit({
    reportId,
    reportKind: kind,
    status: card?.status,
  });

  const isDeptLead = Boolean(me?.is_department_lead || kbBootstrap?.is_department_lead);

  const pushMsg = useCallback((role: ChatRole, text: string) => {
    setMessages((prev) => [...prev, { id: uid(), role, text }]);
  }, []);

  /** 结果卡点击 → 复用「我的汇报」预览弹层 */
  const openPreviewFromCard = useCallback(
    (src: WorkReportPublicCard) => {
      const row = workReportRowForPreview(src, {
        history,
        session: {
          reportId,
          bodyMd,
          title,
          kind,
          period,
        },
      });
      if (!row) return;
      setPreviewRow(row as WorkReportRow);
    },
    [history, reportId, bodyMd, title, kind, period],
  );

  const applySessionSnapshot = useCallback(
    (s: ReportAssistantSession) => {
      setActiveChatSessionId(s.id);
      reportChatSessionIdRef.current = s.id;
      setMessages((s.messages || []) as ChatMsg[]);
      setKind((s.kind as WorkReportKind) || "personal_daily");
      setPeriod(s.period || "");
      setTitle(s.title_field || "");
      setBodyMd(s.body_md || "");
      setReportId(s.report_id || null);
      setCard(s.card || null);
      setHermesSessionId(s.hermes_session_id || null);
      setCrossNagShown(Boolean(s.cross_nag_shown));
      setDraftReady(Boolean(s.draft_ready || (s.body_md || "").trim() || s.report_id));
      setLastConfirmKind(null);
      setError(null);
      onActiveSessionChange?.(s.id);
    },
    [onActiveSessionChange],
  );

  // 首次挂载：同步侧栏 stub + 开空白会话；不自动续上一次（仅历史点选 / restoreSessionId 恢复）
  // 新对话由侧栏「汇报助理」 remount（reportEntryNonce）开空会话，面板内不另放入口
  useEffect(() => {
    const store = loadReportAssistantStore();
    setChatSessions(store.sessions);
    onSessionsSynced?.(
      store.sessions.filter((s) => !isBlankReportSession(s)).map(toReportSidebarStub),
    );
    if (!activeChatSessionId) {
      const id = reportChatSessionIdRef.current;
      setActiveChatSessionId(id);
      onActiveSessionChange?.(id);
    }
    persistHydratedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only hydrate
  }, []);

  // 侧栏历史对话 → 恢复指定汇报会话
  useEffect(() => {
    if (!restoreSessionId || !persistHydratedRef.current) return;
    if (restoreSessionId === activeChatSessionId) {
      onRestoreConsumed?.();
      return;
    }
    const store = loadReportAssistantStore();
    const target = store.sessions.find((s) => s.id === restoreSessionId);
    if (target) {
      applySessionSnapshot(target);
      skipNextBootGreetingRef.current = true;
      setSessionBooted(true);
    }
    onRestoreConsumed?.();
  }, [restoreSessionId, activeChatSessionId, applySessionSnapshot, onRestoreConsumed]);

  useEffect(() => {
    chatSessionsRef.current = chatSessions;
  }, [chatSessions]);

  // 持久化当前会话 + 同步侧栏「历史对话」stub
  useEffect(() => {
    if (!persistHydratedRef.current || !activeChatSessionId) return;
    const now = Date.now();
    const persistedMsgs: ReportChatMsgPersisted[] = messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      card: m.card ?? null,
    }));
    const listTitle = sessionTitleFromMessages(
      persistedMsgs,
      title.trim() ||
        defaultWorkReportTitle(kind, period || "") ||
        "汇报对话",
    );
    const prevSnap = chatSessionsRef.current.find((s) => s.id === activeChatSessionId);
    const snap: ReportAssistantSession = {
      id: activeChatSessionId,
      title: listTitle,
      created_at: prevSnap?.created_at || now,
      updated_at: now,
      messages: persistedMsgs,
      kind,
      period,
      title_field: title,
      body_md: bodyMd,
      report_id: reportId,
      card,
      hermes_session_id: hermesSessionId,
      cross_nag_shown: crossNagShown,
      draft_ready: draftReady,
    };
    // 仅系统欢迎/chip 开场：不落盘、不反复 sync 侧栏（避免与父级 setSessions 形成深度循环）
    if (isBlankReportSession(snap)) {
      return;
    }
    const others = chatSessionsRef.current.filter((s) => s.id !== snap.id);
    const next = [snap, ...others].slice(0, 40);
    chatSessionsRef.current = next;
    setChatSessions(next);
    saveReportAssistantStore({ active_id: snap.id, sessions: next });
    onSessionsSynced?.(next.filter((s) => !isBlankReportSession(s)).map(toReportSidebarStub));
    onActiveSessionChange?.(snap.id);
  }, [
    messages,
    kind,
    period,
    title,
    bodyMd,
    reportId,
    card,
    hermesSessionId,
    crossNagShown,
    draftReady,
    activeChatSessionId,
    onSessionsSynced,
    onActiveSessionChange,
  ]);

  const refreshHistory = useCallback(async () => {
    try {
      const items = await listWorkReports({ limit: 30 });
      setHistory(items);
      try {
        const hints = await fetchCrossPeriodHints(5);
        setCrossApiHints(hints);
      } catch {
        /* 跨期仅系统消息；API 失败可回退本地 extract */
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载历史失败");
    }
  }, []);

  /**
   * 跨期提醒主路径：raw hints → Hermes 归并归纳 → 系统消息展示模型文案；
   * Hermes 失败/超时 → 确定性 formatCrossPeriodNagMessage fallback。
   * 仅在成功产出正文后标记 shown，避免 abort 后永久吞提醒。
   */
  const injectCrossNag = useCallback(
    async (rawHints: string[], opts?: { force?: boolean }) => {
      const hints = (rawHints || []).map((h) => (h || "").trim()).filter(Boolean);
      if (!hints.length) return;
      if (crossNagShown && !opts?.force) return;
      if (crossNagInFlightRef.current && !opts?.force) return;
      crossNagAbortRef.current?.abort();
      const abort = new AbortController();
      crossNagAbortRef.current = abort;
      crossNagInFlightRef.current = true;
      setCrossNagLoading(true);
      try {
        const out = await requestHermesCrossPeriodNag(hints, {
          hermes_session_id: hermesSessionId,
          orientg_chat_session_id: reportChatSessionIdRef.current,
          signal: abort.signal,
          timeoutMs: 25_000,
        });
        if (out.aborted || abort.signal.aborted) return;
        if (out.hermes_session_id) setHermesSessionId(out.hermes_session_id);
        if (!out.text.trim()) return;
        pushMsg("system", out.text);
        setCrossNagShown(true);
      } catch {
        /* requestHermesCrossPeriodNag 内部已处理；此处仅防未捕获 */
      } finally {
        if (crossNagAbortRef.current === abort) {
          crossNagInFlightRef.current = false;
          setCrossNagLoading(false);
        }
      }
    },
    [crossNagShown, hermesSessionId, pushMsg],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const hints = await fetchWorkReportMeHints();
      if (cancelled) return;
      setMe(hints);
      try {
        const boot = await fetchWorkReportAssistantBootstrap();
        if (!cancelled && boot) setKbBootstrap(boot);
      } finally {
        if (!cancelled) setKbBootDone(true);
      }
      await refreshHistory();
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshHistory]);

  useEffect(() => {
    if (sessionBooted || !me || !kbBootDone) return;
    setSessionBooted(true);
    if (skipNextBootGreetingRef.current) {
      skipNextBootGreetingRef.current = false;
      return;
    }
    pushMsg(
      "system",
      buildReportAssistantWelcomeText({
        folderReady: Boolean(kbBootstrap?.folders?.daily_folder_id),
      }),
    );
  }, [me, sessionBooted, kbBootDone, pushMsg, kbBootstrap]);

  useEffect(() => {
    if (!sessionBooted || crossNagShown) return;
    if (crossRawHints.length > 0) {
      void injectCrossNag(crossRawHints);
    }
  }, [sessionBooted, crossNagShown, crossRawHints, injectCrossNag]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, busy, crossNagLoading]);

  useEffect(() => {
    return () => {
      crossNagAbortRef.current?.abort();
      crossNagAbortRef.current = null;
      crossNagInFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    adjustComposerTextareaHeight(textareaRef.current);
  }, [input]);

  const startWrite = useCallback(
    (nextKind: WorkReportKind, label: string) => {
      const p = defaultPeriod(nextKind);
      setKind(nextKind);
      setPeriod(p);
      setTitle("");
      setBodyMd("");
      setReportId(null);
      setCard(null);
      setCardStripDismissed(false);
      setAwaitingHermesConfirm(false);
      setDraftReady(false);
      setShowContinueEditPolishChip(false);
      setLastConfirmKind(null);
      setError(null);
      pushMsg(
        "assistant",
        `开始写${label}（周期 ${p}）。先说说本期做成了什么；我会一次性问齐风险/跨期/需协助等缺项，你可编号一并答。`,
      );
      // 开写/二次开写：raw hints → Hermes 跨期提醒（失败则确定性 fallback）
      if (crossRawHints.length) {
        void injectCrossNag(crossRawHints, { force: true });
      }
    },
    [crossRawHints, injectCrossNag, pushMsg],
  );

  const syncFromPublicCard = useCallback((c: WorkReportPublicCard) => {
    setCard(c);
    setCardStripDismissed(false);
    if (c.report_id) setReportId(c.report_id);
    if (c.report_kind) setKind(c.report_kind as WorkReportKind);
    if (c.period) setPeriod(c.period);
    if (c.title) setTitle(c.title);
    const st = (c.status || "").trim();
    // 已定稿/提交：不再粘滞 readyToFinalize
    setDraftReady(st !== "finalized" && st !== "submitted");
  }, []);

  const buildFromNl = useCallback(
    (nl: string) => {
      const structured = structureWorkReportNl({
        report_kind: kind,
        period: period || defaultPeriod(kind),
        nl,
        title: title || undefined,
      });
      setPeriod(structured.period);
      setTitle(structured.title);
      setBodyMd(structured.body_md);
      setDraftReady(true);
      const g = detectWorkReportGaps({
        report_kind: kind,
        period: structured.period,
        body_md: structured.body_md,
        nl,
      });
      if (g.length) {
        pushMsg(
          "assistant",
          `已整理本地草稿（Hermes 暂不可用）。还缺：${g.slice(0, 6).join("；")}。请继续补充。`,
        );
      } else {
        pushMsg("assistant", "本地草稿结构已齐，可定稿。");
      }
    },
    [kind, period, title, pushMsg],
  );

  const sendViaHermes = useCallback(
    async (
      userText: string,
      opts?: {
        /** 强制写报润色（合成周报/过滤后），禁止判成历史查阅 */
        forceWriteMode?: boolean;
        /** 模糊「修改周报」：禁止整份确认稿，先澄清 */
        vagueReviseClarify?: boolean;
        /** 「继续改」已有正文：对照分析，禁止空首轮模板 */
        continueEditAnalyze?: boolean;
        /** 本轮显式注入跨期清单（合成当轮 setState 尚未生效时用） */
        openCrossChecklistOverride?: OpenCrossChecklistEntry[] | null;
        contextOverride?: {
          report_kind?: WorkReportKind;
          period?: string;
          report_id?: string | null;
          title?: string;
          body_md?: string;
        };
      },
    ) => {
      hermesAbortRef.current?.abort();
      const abort = new AbortController();
      hermesAbortRef.current = abort;
      setBusy(true);
      setError(null);
      setStreamHint(softenReportAssistantStatus("连接 Hermes…") || "连接中…");

      const ov = opts?.contextOverride;
      const kindUse = (ov?.report_kind || kind) as WorkReportKind;
      const periodUseCtx = (ov?.period || period || defaultPeriod(kindUse)).trim();
      const reportIdUse = ov?.report_id !== undefined ? ov.report_id : reportId;
      const titleUse = (ov?.title !== undefined ? ov.title : title) || "";
      const bodyMdUse = ov?.body_md !== undefined ? ov.body_md : bodyMd;
      const vagueReviseClarify = Boolean(opts?.vagueReviseClarify);
      const continueEditAnalyze = Boolean(opts?.continueEditAnalyze);
      const checklistUse =
        opts?.openCrossChecklistOverride !== undefined
          ? opts.openCrossChecklistOverride || []
          : openCrossChecklist;

      const historyLookup =
        opts?.forceWriteMode || vagueReviseClarify || continueEditAnalyze
          ? false
          : isReportHistoryIntent(userText);
      if (historyLookup) {
        // 历史查阅：清掉 sticky 定稿就绪，避免软门 CTA 粘滞
        setDraftReady(false);
      }

      const lastAssistantAsk = [...messages]
        .reverse()
        .find((m) => m.role === "assistant" && (m.text || "").trim())?.text;

      const requestedHistoryPeriod = historyLookup
        ? extractReportPeriodFromQuery(userText)
        : null;
      let historyRowsForHint = history;
      if (historyLookup && requestedHistoryPeriod) {
        try {
          // dated：按 period 再拉一次 list，权威对齐 index
          const byPeriod = await listWorkReports({
            period: requestedHistoryPeriod,
            limit: 20,
          });
          // 合并：命中行优先，其余本地行仅用于「已有 period」列表
          const seen = new Set(byPeriod.map((r) => r.report_id));
          historyRowsForHint = [
            ...byPeriod,
            ...history.filter((r) => r.report_id && !seen.has(r.report_id)),
          ];
          if (byPeriod.length) {
            setHistory((prev) => {
              const ids = new Set(prev.map((x) => x.report_id));
              const extra = byPeriod.filter((x) => x.report_id && !ids.has(x.report_id));
              return extra.length ? [...extra, ...prev] : prev;
            });
          }
        } catch {
          /* 保留内存中的 history */
        }
      }
      const historyIndexHint = historyLookup
        ? buildHistoryIndexHint(historyRowsForHint, requestedHistoryPeriod)
        : undefined;

      const dialog: ReportHermesChatMessage[] = [
        buildReportAssistantContextMessage({
          report_kind: kindUse,
          period: periodUseCtx,
          report_id: reportIdUse,
          title: titleUse || undefined,
          body_md:
            historyLookup || vagueReviseClarify
              ? undefined
              : bodyMdUse || undefined,
          historyLookup,
          historyIndexHint,
          vagueReviseClarify,
          continueEditAnalyze,
          openCrossNumberedAsks:
            historyLookup || vagueReviseClarify
              ? undefined
              : formatOpenCrossItemsAsNumberedAsks(crossStrip) || undefined,
          openCrossChecklist:
            historyLookup || vagueReviseClarify
              ? undefined
              : kindUse === "dept_weekly" && checklistUse.length
                ? checklistUse
                : undefined,
        }),
      ];
      for (const m of messages) {
        if (m.role === "system") continue;
        const content = (m.text || "").trim();
        if (!content) continue;
        dialog.push({ role: m.role === "user" ? "user" : "assistant", content });
      }
      dialog.push({ role: "user", content: userText });

      const assistantId = uid();
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", text: "" }]);

      try {
        const result = await streamReportAssistantHermes(dialog, {
          hermes_session_id: hermesSessionId,
          orientg_chat_session_id: reportChatSessionIdRef.current,
          kb_scope: kbBootstrap?.kb_scope || null,
          handlers: {
            signal: abort.signal,
            onStatus: (msg) => {
              const soft = softenReportAssistantStatus(msg) || "正在整理…";
              setStreamHint(soft.slice(0, 40));
            },
            onDelta: (_chunk, full) => {
              const cleaned = stripReportEvidenceSpam(full);
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, text: cleaned } : m)),
              );
            },
          },
        });

        if (result.hermes_session_id) setHermesSessionId(result.hermes_session_id);

        if (!result.ok && result.fallback) {
          setMessages((prev) => prev.filter((m) => m.id !== assistantId));
          if (historyLookup) {
            // 本地兜底：尝试从「我的汇报」列表摘要匹配 period
            const hit = history.find((row) => {
              const p = (row.period || "").trim();
              const t = userText.replace(/\s+/g, "");
              if (p && t.includes(p)) return true;
              // 10月29 → 10-29 / -10-29
              const m = t.match(/(\d{1,2})月(\d{1,2})/);
              if (m && p) {
                const mm = m[1].padStart(2, "0");
                const dd = m[2].padStart(2, "0");
                return p.includes(`-${mm}-${dd}`) || p.endsWith(`${mm}-${dd}`);
              }
              return false;
            });
            if (hit?.body_md?.trim()) {
              pushMsg(
                "assistant",
                `查到 ${hit.period || ""}「${hit.title || hit.report_id}」摘要：\n\n${hit.body_md.trim().slice(0, 2000)}`,
              );
            } else {
              pushMsg(
                "assistant",
                hit
                  ? `找到周期 ${hit.period || "（未知）"} 的记录「${hit.title || hit.report_id}」，但本地列表无正文；请打开「我的汇报」查看，或待 Hermes 可用后再问。`
                  : "本地列表未找到对应该日期的日报。若确已定稿，可到「我的汇报」或知识库确认；Hermes 恢复后也可再问一次。",
              );
            }
            return;
          }
          pushMsg("system", "Hermes 暂不可用，已回退本地结构化。");
          const asked = inferAskedSectionFromAssistant(lastAssistantAsk || "");
          if (asked || (bodyMdUse || "").trim()) {
            const nextBody = accumulateWorkReportDraft({
              report_kind: kindUse,
              period: periodUseCtx,
              currentBody: bodyMdUse || "",
              userText,
              assistantAsk: lastAssistantAsk || "",
              askedSection: asked,
            });
            setBodyMd(nextBody);
            setDraftReady(true);
            const g = detectWorkReportGaps({
              report_kind: kindUse,
              period: periodUseCtx,
              body_md: nextBody,
              nl: userText,
            });
            pushMsg(
              "assistant",
              g.length
                ? `已记入本地草稿。还缺：${g.slice(0, 6).join("；")}。`
                : "本地草稿结构已齐，可定稿。",
            );
          } else {
            buildFromNl(userText);
          }
          return;
        }

        if (!result.ok) {
          const err = result.error || "对话失败";
          setError(err);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, text: m.text.trim() || `对话失败：${err}` } : m,
            ),
          );
          return;
        }

        const replyRaw = sanitizeHermesWorkReportReply(
          stripReportEvidenceSpam(result.reply || "（无回复）"),
        );

        // 历史查阅：只展示答复，不把确认稿写进 draft / 不定稿就绪
        if (historyLookup) {
          setDraftReady(false);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, text: replyRaw, card: result.public_card || null }
                : m,
            ),
          );
          return;
        }

        // 模糊修改澄清轮：不落确认稿进 draft / 不定稿就绪
        if (vagueReviseClarify) {
          setDraftReady(false);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, text: replyRaw, card: result.public_card || null }
                : m,
            ),
          );
          return;
        }

        // 「继续改」对照分析：保留已载入正文，展示分析原文；勿因 gaps 空而改写成确认稿 CTA
        if (continueEditAnalyze) {
          if ((bodyMdUse || "").trim()) {
            setBodyMd(bodyMdUse || "");
          }
          // 分析轮不亮定稿；露出「按建议润色整份」等操作入口
          setDraftReady(false);
          setShowContinueEditPolishChip(Boolean((bodyMdUse || "").trim()));
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, text: replyRaw, card: result.public_card || null }
                : m,
            ),
          );
          return;
        }

        // Hermes 确认稿优先；无确认块才 fallback 启发式累积
        const asked = inferAskedSectionFromAssistant(lastAssistantAsk || "");
        const hermesConfirm = parseHermesConfirmMarkdown(replyRaw);
        // 用户话术切换类型（如在日报会话说改周报）→ 确认稿作用域跟目标 kind
        const intentKind = inferTargetReportKindFromText(userText);
        const confirmKindUse = (intentKind || kindUse) as WorkReportKind;
        let writingKind = kindUse;
        let writingPeriod = periodUseCtx;
        let writingTitle = titleUse;
        if (hermesConfirm.hasConfirmBlock) {
          const bound = history.find((r) => r.report_id === reportIdUse);
          const synced = resolveWritingContextForConfirm({
            current: {
              kind: kindUse,
              period: periodUseCtx,
              reportId: reportIdUse ?? null,
              title: titleUse,
            },
            confirmKind: confirmKindUse,
            boundReportKind: bound?.report_kind || (kindUse === confirmKindUse ? kindUse : null),
          });
          writingKind = synced.kind;
          writingPeriod = synced.period;
          writingTitle = synced.title;
          setKind(synced.kind);
          setPeriod(synced.period);
          setTitle(synced.title);
          setReportId(synced.reportId);
          setLastConfirmKind(synced.kind);
        }
        let nextBody = resolveWorkReportDraftFromHermes({
          report_kind: writingKind,
          period: writingPeriod,
          currentBody: bodyMdUse || "",
          userText,
          assistantReply: replyRaw,
          assistantAsk: lastAssistantAsk || "",
          askedSection: asked,
        });
        nextBody = scrubCarryoverFromProgressBody(nextBody);
        if (hermesConfirm.hasConfirmBlock && nextBody.trim()) {
          // 确认稿权威：立刻 polish 并覆盖 synthesize 种子，避免 KB/draft 残留 ### 堆砌
          nextBody = polishWorkReportBody(nextBody);
          setShowContinueEditPolishChip(false);
        }
        setBodyMd(nextBody);
        setDraftReady(Boolean(nextBody.trim()));
        const titleForSave = sanitizeWorkReportTitle(
          writingTitle,
          writingKind,
          writingPeriod,
        );
        if (titleForSave !== writingTitle.trim()) {
          setTitle(titleForSave);
        }

        const periodUse = writingPeriod;
        const gaps = detectWorkReportGaps({
          report_kind: writingKind,
          period: periodUse,
          body_md: nextBody,
          nl: userText,
        });
        // Hermes 已出确认稿 → 用 polish 后 body 重组展示（剥元话语）；仅 fallback 且齐备时用本地确认稿兜底
        const reply =
          hermesConfirm.hasConfirmBlock && nextBody.trim()
            ? formatWorkReportConfirmMarkdown({
                body_md: nextBody,
                period: periodUse,
                report_kind: writingKind,
                title: titleForSave,
              })
            : gaps.length === 0
              ? formatWorkReportConfirmMarkdown({
                  body_md: nextBody,
                  period: periodUse,
                  report_kind: writingKind,
                  title: titleForSave,
                })
              : replyRaw;

        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  text: reply,
                  // 确认稿先不挂卡；落库成功后再挂成品卡（避免种子卡闪现）
                  card: hermesConfirm.hasConfirmBlock
                    ? null
                    : result.public_card || null,
                }
              : m,
          ),
        );

        if (hermesConfirm.hasConfirmBlock && nextBody.trim()) {
          try {
            const { report, card: c } = await saveWorkReportDraft({
              report_kind: writingKind,
              period: periodUse,
              title: titleForSave,
              body_md: nextBody,
              report_id: reportIdUse || undefined,
              department_id: me?.department || null,
            });
            setReportId(report.report_id);
            setAwaitingHermesConfirm(false);
            if (
              shouldAttachWorkReportProductCard({
                phase: "hermes_confirm_persisted",
                hasCard: Boolean(c),
              })
            ) {
              setCard(c);
              setCardStripDismissed(false);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, card: c } : m,
                ),
              );
              syncFromPublicCard(c);
            }
          } catch (persistErr) {
            // 会话 draft 已更新；落库失败不阻断对话，定稿时会再 save
            console.warn("confirm draft persist failed", persistErr);
            setAwaitingHermesConfirm(false);
          }
          void refreshHistory();
        } else if (result.public_card) {
          syncFromPublicCard(result.public_card);
          void refreshHistory();
        }
      } catch (e) {
        if (abort.signal.aborted) return;
        const msg = e instanceof Error ? e.message : "对话失败";
        setError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, text: m.text.trim() || `对话失败：${msg}` } : m,
          ),
        );
      } finally {
        setStreamHint(null);
        setBusy(false);
        if (hermesAbortRef.current === abort) hermesAbortRef.current = null;
      }
    },
    [
      kind,
      period,
      reportId,
      title,
      bodyMd,
      messages,
      history,
      hermesSessionId,
      kbBootstrap,
      crossStrip,
      openCrossChecklist,
      me?.department,
      pushMsg,
      buildFromNl,
      syncFromPublicCard,
      refreshHistory,
    ],
  );

  const onFinalize = useCallback(async () => {
    // 定稿权威：优先最近一轮 Hermes 确认稿，避免合成种子未覆盖仍落库
    const lastAssistantForFinalize = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && (m.text || "").trim())?.text;
    const hermesForFinalize = lastAssistantForFinalize
      ? parseHermesConfirmMarkdown(lastAssistantForFinalize)
      : { hasConfirmBlock: false, body_md: null as string | null, marker: false };
    const confirmKindHint =
      lastConfirmKind ||
      (lastAssistantForFinalize
        ? inferTargetReportKindFromText(lastAssistantForFinalize)
        : null);

    const bound = reportId ? history.find((r) => r.report_id === reportId) : null;
    const ctx = resolveFinalizeWritingContext({
      kind,
      period: period.trim() || defaultPeriod(kind),
      reportId,
      title,
      lastConfirmKind: confirmKindHint,
      boundReportKind: bound?.report_kind || card?.report_kind || null,
    });
    if (ctx.kind !== kind) setKind(ctx.kind);
    if (ctx.period !== period) setPeriod(ctx.period);
    if (ctx.reportId !== reportId) setReportId(ctx.reportId);
    if (ctx.title !== title) setTitle(ctx.title);
    if (confirmKindHint) setLastConfirmKind(confirmKindHint);

    const periodUse = ctx.period.trim() || defaultPeriod(ctx.kind);
    const bodyForFinalize =
      hermesForFinalize.hasConfirmBlock && hermesForFinalize.body_md
        ? hermesForFinalize.body_md
        : bodyMd;
    const polishedBody = bodyForFinalize.trim()
      ? polishWorkReportBody(scrubCarryoverFromProgressBody(bodyForFinalize))
      : "";
    if (polishedBody && polishedBody !== bodyMd) {
      setBodyMd(polishedBody);
    }
    // 软兜底：仅当本地有正文时检查；Agent 已 save 的稿走编排器质量门
    if (polishedBody) {
      const reasons = blockingFinalizeReasons({
        period: periodUse,
        body_md: polishedBody,
        report_kind: ctx.kind,
      });
      if (reasons.length) {
        setError("定稿前仍有缺项");
        pushMsg(
          "assistant",
          `定稿被拦截（软质量门）：\n${reasons.map((r) => `· ${r}`).join("\n")}`,
        );
        return;
      }
    } else if (!ctx.reportId) {
      pushMsg("assistant", "还没有可定稿的内容。请先在对话里补齐进展，或等我落草稿后再定稿。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let rid = ctx.reportId;
      if (polishedBody) {
        if (!rid) {
          const { report, card: c } = await saveWorkReportDraft({
            report_kind: ctx.kind,
            period: periodUse,
            title:
              ctx.title.trim() || defaultWorkReportTitle(ctx.kind, periodUse),
            body_md: polishedBody,
            department_id: me?.department || null,
          });
          rid = report.report_id;
          setReportId(rid);
          setCard(c);
        } else {
          await saveWorkReportDraft({
            report_kind: ctx.kind,
            period: periodUse,
            title: ctx.title.trim(),
            body_md: polishedBody,
            report_id: rid,
            department_id: me?.department || null,
          });
        }
      }
      const { report, card: c } = await finalizeWorkReport(rid!);
      setCard(c);
      setCardStripDismissed(false);
      setDraftReady(false);
      setLastConfirmKind(null);
      setPeriod(report.period || periodUse);
      setKind((report.report_kind as WorkReportKind) || ctx.kind);
      {
        const fs = String(report.feishu_sync_status || c.feishu_sync_status || "").trim();
        let feishuHint = "飞书未配置，镜像已跳过。";
        if (fs === "ok") feishuHint = "飞书云文档已同步。";
        else if (fs === "failed") feishuHint = "飞书同步失败，可在结果卡重试；知识库定稿已保存。";
        pushMsg(
          "assistant",
          `已定稿 · ${workReportKindLabel(report.report_kind || ctx.kind)}（${workReportStatusLabel(report.status)}）。${feishuHint}`,
        );
      }
      await refreshHistory();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "定稿失败";
      setError(msg);
      pushMsg("assistant", `定稿失败：${msg}`);
    } finally {
      setBusy(false);
    }
  }, [
    period,
    bodyMd,
    messages,
    reportId,
    kind,
    title,
    lastConfirmKind,
    history,
    card?.report_kind,
    me?.department,
    refreshHistory,
    pushMsg,
  ]);

  const submitDeptReportToManagement = useCallback(
    async (ridRaw: string, reportKind?: string | null): Promise<WorkReportRow> => {
      const rid = String(ridRaw || "").trim();
      if (!rid || rid === "session-draft") {
        throw new Error("请先定稿部门周报，再显式提交管理层。");
      }
      const submitKind = String(reportKind || kind || "").trim();
      if (submitKind !== "dept_weekly" && submitKind !== "dept_monthly") {
        throw new Error("仅部门周/月报需要提交管理层。");
      }
      const { report, card: c } = await submitWorkReport(rid);
      setPreviewRow((prev) =>
        prev?.report_id === report.report_id ? report : prev,
      );
      if (reportId === report.report_id || !reportId || reportId === rid) {
        setReportId(report.report_id);
        setCard(c);
        setKind((report.report_kind as WorkReportKind) || kind);
        setDraftReady(false);
        setCardStripDismissed(false);
      } else {
        setCard((prev) =>
          prev?.report_id === report.report_id ? c : prev,
        );
      }
      pushMsg(
        "assistant",
        "已提交管理层；同事默认仍不可见本人口径外的个人稿。",
      );
      await refreshHistory();
      return report;
    },
    [kind, reportId, refreshHistory, pushMsg],
  );

  const onSubmit = useCallback(async () => {
    if (!reportId) {
      pushMsg("assistant", "请先定稿部门周报，再显式提交管理层。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await submitDeptReportToManagement(reportId, kind);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "提交失败";
      setError(msg);
      pushMsg("assistant", `提交失败：${msg}`);
    } finally {
      setBusy(false);
    }
  }, [reportId, kind, submitDeptReportToManagement, pushMsg]);

  const onSynthesizePersonalWeekly = useCallback(async () => {
    const week = defaultPeriod("personal_weekly");
    setBusy(true);
    setError(null);
    pushMsg("user", PERSONAL_WEEKLY_SYNTH_CHIP);
    try {
      const out = await synthesizePersonalWeeklyFromDailies(week);
      const report = out.report;
      const polishedDraft = report.body_md || "";
      const seedForHermes = (out.seed_body_md || polishedDraft).trim();
      const periodUse = report.period || week;
      const titleUse = sanitizeWorkReportTitle(
        report.title || "",
        "personal_weekly",
        periodUse,
      );
      setKind("personal_weekly");
      setPeriod(periodUse);
      setTitle(titleUse);
      setBodyMd(polishedDraft);
      setReportId(report.report_id);
      // 种子阶段不出成品卡；等 Hermes 确认稿落库后再出
      setCard(null);
      setCardStripDismissed(false);
      setAwaitingHermesConfirm(true);
      setDraftReady(false);
      pushMsg(
        "assistant",
        `${out.message}\n\n已注入周报种子草稿；正在润色确认稿，完成后会展示结果卡（你可再改）。`,
      );
      await refreshHistory();
      const polishPrompt = buildPersonalWeeklyHermesPolishPrompt({
        period: periodUse,
        sourceCount: out.source_count,
        seedBodyMd: seedForHermes,
      });
      // 释放 busy，交由 Hermes 流式；contextOverride 避免 setState 未刷新
      setBusy(false);
      pushMsg("user", "请梳理润色成专业周报确认稿");
      await sendViaHermes(polishPrompt, {
        forceWriteMode: true,
        contextOverride: {
          report_kind: "personal_weekly",
          period: periodUse,
          report_id: report.report_id,
          title: titleUse,
          body_md: seedForHermes,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "生成周报初稿失败";
      setError(msg);
      pushMsg("assistant", `生成失败：${msg}`);
      setBusy(false);
    }
  }, [pushMsg, refreshHistory, sendViaHermes]);

  const onSynthesizePersonalMonthly = useCallback(async () => {
    const month = defaultPeriod("personal_monthly");
    setBusy(true);
    setError(null);
    pushMsg("user", PERSONAL_MONTHLY_SYNTH_CHIP);
    try {
      const out = await synthesizePersonalMonthlyFromWeeklies(month);
      const report = out.report;
      const polishedDraft = report.body_md || "";
      const seedForHermes = (out.seed_body_md || polishedDraft).trim();
      const periodUse = report.period || month;
      const titleUse = sanitizeWorkReportTitle(
        report.title || "",
        "personal_monthly",
        periodUse,
      );
      setKind("personal_monthly");
      setPeriod(periodUse);
      setTitle(titleUse);
      setBodyMd(polishedDraft);
      setReportId(report.report_id);
      setCard(null);
      setCardStripDismissed(false);
      setAwaitingHermesConfirm(true);
      setDraftReady(false);
      pushMsg(
        "assistant",
        `${out.message}\n\n已注入月报种子草稿；正在润色确认稿，完成后会展示结果卡（你可再改）。`,
      );
      await refreshHistory();
      const polishPrompt = buildPersonalMonthlyHermesPolishPrompt({
        period: periodUse,
        sourceCount: out.source_count,
        seedBodyMd: seedForHermes,
      });
      setBusy(false);
      pushMsg("user", "请梳理润色成专业月报确认稿");
      await sendViaHermes(polishPrompt, {
        forceWriteMode: true,
        contextOverride: {
          report_kind: "personal_monthly",
          period: periodUse,
          report_id: report.report_id,
          title: titleUse,
          body_md: seedForHermes,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "生成月报初稿失败";
      setError(msg);
      pushMsg("assistant", `生成失败：${msg}`);
      setBusy(false);
    }
  }, [pushMsg, refreshHistory, sendViaHermes]);

  /** 部门周报润色/继续改前：从同周期素材重建跨期硬清单（带真实负责人）。 */
  const rebuildDeptOpenCrossChecklist = useCallback(
    async (opts?: {
      period?: string;
      department_id?: string | null;
    }): Promise<OpenCrossChecklistEntry[]> => {
      try {
        const out = await fetchDeptWeeklyOpenCrossChecklist({
          period: opts?.period || period || defaultPeriod("dept_weekly"),
          department_id:
            opts?.department_id ??
            me?.department ??
            kbBootstrap?.department_id ??
            null,
        });
        const checklist = normalizeOpenCrossChecklist(
          out.open_cross_checklist || [],
        );
        setOpenCrossChecklist(checklist);
        return checklist;
      } catch {
        return openCrossChecklist;
      }
    },
    [
      period,
      me?.department,
      kbBootstrap?.department_id,
      openCrossChecklist,
    ],
  );

  const onSynthesizeDeptWeekly = useCallback(async () => {
    const week = defaultPeriod("dept_weekly");
    setBusy(true);
    setError(null);
    pushMsg("user", DEPT_WEEKLY_SYNTH_CHIP);
    try {
      const out = await synthesizeDeptWeeklyFromMembers({
        period: week,
        department_id: me?.department || kbBootstrap?.department_id || null,
      });
      const report = out.report;
      const polishedDraft = polishWorkReportBody(report.body_md || "");
      const seedForHermes = (out.seed_body_md || polishedDraft).trim();
      const periodUse = report.period || week;
      const titleUse = sanitizeWorkReportTitle(
        report.title || "",
        "dept_weekly",
        periodUse,
        me?.department || kbBootstrap?.department_id || undefined,
      );
      setKind("dept_weekly");
      setPeriod(periodUse);
      setTitle(titleUse);
      setBodyMd(polishedDraft);
      setReportId(report.report_id);
      setCard(null);
      setCardStripDismissed(false);
      setAwaitingHermesConfirm(true);
      setDraftReady(false);
      const checklist = Array.isArray(out.open_cross_checklist)
        ? out.open_cross_checklist
        : [];
      setOpenCrossChecklist(checklist);
      pushMsg(
        "assistant",
        `${out.message}\n\n已注入部门周报种子（负责人主线）；正在润色确认稿，完成后会展示结果卡。亦可点「${DEPT_FILTER_BASIC_CHIP}」对照前后。`,
      );
      await refreshHistory();
      const polishPrompt = buildDeptWeeklyHermesPolishPrompt({
        period: periodUse,
        sourceCount: out.source_count,
        seedBodyMd: seedForHermes,
        openCrossChecklist: checklist,
      });
      setBusy(false);
      pushMsg("user", "请梳理润色成专业部门周报确认稿");
      await sendViaHermes(polishPrompt, {
        forceWriteMode: true,
        openCrossChecklistOverride: checklist,
        contextOverride: {
          report_kind: "dept_weekly",
          period: periodUse,
          report_id: report.report_id,
          title: titleUse,
          body_md: seedForHermes,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "生成部门周报初稿失败";
      setError(msg);
      pushMsg("assistant", `生成失败：${msg}`);
      setBusy(false);
    }
  }, [
    me?.department,
    kbBootstrap?.department_id,
    pushMsg,
    refreshHistory,
    sendViaHermes,
  ]);

  const onFilterDeptBasicOps = useCallback(async () => {
    if (kind !== "dept_weekly") {
      pushMsg("assistant", "请先生成或打开部门周报初稿，再过滤基础事项。");
      return;
    }
    const src = bodyMd.trim();
    if (!src && !reportId) {
      pushMsg("assistant", "当前无部门周报正文可过滤。");
      return;
    }
    setBusy(true);
    setError(null);
    pushMsg("user", DEPT_FILTER_BASIC_CHIP);
    try {
      const out = await filterBasicFinanceOps({
        body_md: src,
        report_id: reportId,
        apply: false,
      });
      const bubbles = formatDeptFilterCompareBubbles({
        message: out.message,
        removedItems: out.removed_items,
        beforeBodyMd: out.before_body_md,
        afterBodyMd: out.after_body_md,
      });
      pushMsg("assistant", bubbles.summary);
      pushMsg("assistant", bubbles.beforeBubble);
      pushMsg("assistant", bubbles.afterBubble);
      setFilterCompare({
        before_body_md: out.before_body_md,
        after_body_md: out.after_body_md,
        removed_items: out.removed_items,
        message: out.message,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "过滤基础事项失败";
      setError(msg);
      pushMsg("assistant", `过滤失败：${msg}`);
    } finally {
      setBusy(false);
    }
  }, [kind, bodyMd, reportId, pushMsg]);

  const onAdoptFilteredDeptBody = useCallback(async () => {
    if (!filterCompare) return;
    const after = filterCompare.after_body_md || "";
    const removedN = filterCompare.removed_items.length;
    const periodUse = period || defaultPeriod("dept_weekly");
    const titleUse = sanitizeWorkReportTitle(
      title,
      "dept_weekly",
      periodUse,
      me?.department,
    );
    setBusy(true);
    setError(null);
    try {
      let rid = reportId;
      if (reportId) {
        const applied = await filterBasicFinanceOps({
          body_md: filterCompare.before_body_md,
          report_id: reportId,
          apply: true,
        });
        if (applied.report) {
          rid = applied.report.report_id;
          setBodyMd(applied.report.body_md || after);
        } else {
          setBodyMd(after);
        }
      } else {
        const { report } = await saveWorkReportDraft({
          report_kind: "dept_weekly",
          period: periodUse,
          title: titleUse,
          body_md: after,
          department_id: me?.department || null,
        });
        rid = report.report_id;
        setReportId(rid);
        setBodyMd(report.body_md || after);
      }
      // 过滤稿仍是种子；等 Hermes 确认稿落库后再出成品卡
      setCard(null);
      setAwaitingHermesConfirm(true);
      setDraftReady(false);
      setFilterCompare(null);
      pushMsg("assistant", "已采用过滤稿。正在润色确认稿，完成后会展示结果卡。");
      const polish = buildDeptFilterHermesPolishPrompt({
        period: periodUse,
        removedCount: removedN,
        afterBodyMd: after,
      });
      setBusy(false);
      pushMsg("user", "请按过滤后正文润色部门周报确认稿");
      await sendViaHermes(polish, {
        forceWriteMode: true,
        contextOverride: {
          report_kind: "dept_weekly",
          period: periodUse,
          report_id: rid,
          title: titleUse,
          body_md: after,
        },
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "采用过滤稿失败";
      setError(msg);
      pushMsg("assistant", `采用失败：${msg}`);
      setBusy(false);
    }
  }, [
    filterCompare,
    reportId,
    period,
    title,
    me?.department,
    pushMsg,
    sendViaHermes,
  ]);

  const handleSend = useCallback(() => {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    pushMsg("user", text);

    // 「修改周报」等未指改点：先澄清，禁止整份重出确认稿
    if (isVagueReviseReportIntent(text)) {
      const target =
        inferTargetReportKindFromText(text) ||
        (kind.startsWith("personal_") ? kind : "personal_weekly");
      const p = defaultPeriod(target);
      setKind(target);
      setPeriod(p);
      setReportId(null);
      setCard(null);
      setDraftReady(false);
      setLastConfirmKind(null);
      setTitle(defaultWorkReportTitle(target, p));
      pushMsg("assistant", vagueReviseClarifyPrompt(target));
      void sendViaHermes(text, {
        vagueReviseClarify: true,
        contextOverride: {
          report_kind: target,
          period: p,
          report_id: null,
          title: defaultWorkReportTitle(target, p),
          body_md: "",
        },
      });
      return;
    }

    // 跨期三态：窄匹配 + 仅当上一问在问跨期（避免「签署完成」误触发）
    const lastAssistantAsk = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && (m.text || "").trim())?.text;
    const askedNow = inferAskedSectionFromAssistant(lastAssistantAsk || "");
    const d = detectCrossPeriodDisposition(text);
    const answeringCross =
      askedNow === "跨期/待办" ||
      (crossNagShown && !askedNow) ||
      /跨期|待办/.test(text);
    if (d && answeringCross && askedNow !== "本期进展") {
      const base =
        bodyMd.trim() ||
        structureWorkReportNl({
          report_kind: kind,
          period: period || defaultPeriod(kind),
          nl: "",
        }).body_md;
      const next = applyCrossPeriodDisposition(base, d, text);
      setBodyMd(next);
      setDraftReady(true);
      pushMsg(
        "assistant",
        "已根据你的说明更新「跨期/待办」。\n\n可继续说本期进展。",
      );
      void sendViaHermes(text);
      return;
    }

    // 用户确认/定稿：锁定上一轮 Hermes 确认稿为 HTTP body（含粘连标题 normalize）
    if (/确认|定稿/.test(text) && lastAssistantAsk) {
      const confirmed = parseHermesConfirmMarkdown(lastAssistantAsk);
      if (confirmed.hasConfirmBlock && confirmed.body_md) {
        const next = polishWorkReportBody(
          scrubCarryoverFromProgressBody(confirmed.body_md),
        );
        setBodyMd(next);
        setDraftReady(true);
        if (lastConfirmKind) {
          const bound = reportId ? history.find((r) => r.report_id === reportId) : null;
          const synced = resolveWritingContextForConfirm({
            current: {
              kind,
              period: period || defaultPeriod(kind),
              reportId,
              title,
            },
            confirmKind: lastConfirmKind,
            boundReportKind: bound?.report_kind || null,
          });
          setKind(synced.kind);
          setPeriod(synced.period);
          setReportId(synced.reportId);
          setTitle(synced.title);
        }
      }
    }

    void sendViaHermes(text);
  }, [
    input,
    busy,
    pushMsg,
    crossNagShown,
    bodyMd,
    kind,
    period,
    title,
    reportId,
    history,
    lastConfirmKind,
    messages,
    sendViaHermes,
  ]);

  const agentAccent = AGENT_CHART_ACCENT_CLASS;

  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-testid="report-assistant-root">
      <AiPanelHeaderBar
        icon={<ClipboardList className={`h-4 w-4 ${agentAccent.icon}`} aria-hidden />}
        title={UI_REPORT_ASSISTANT.label}
        description="对话写报 · Hermes 组稿验收 + HTTP 落库"
        trailing={
          <button
            type="button"
            onClick={() => void refreshHistory()}
            className={`ml-auto inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors ${agentAccent.modeIdle}`}
            title="刷新历史"
          >
            <RefreshCw className="h-3 w-3" />
            刷新
          </button>
        }
      />

      <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        className={`chat-panel-scroll ${OG_SCROLL_HOST_CLASS} h-full min-h-0 overflow-y-auto overscroll-y-contain`}
        data-testid="report-assistant-chat"
      >
        <div className="mx-auto w-full max-w-3xl space-y-3 px-5 pb-4 pt-3 md:px-6 [overflow-wrap:anywhere]">
          {messages.map((m, idx) => {
            if (m.role === "user") {
              return (
                <div key={m.id} className="flex justify-end">
                  <div
                    className="max-w-[85%] min-w-0 whitespace-pre-wrap break-words rounded-2xl px-4 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]"
                    style={bubbleUserStyle}
                  >
                    {m.text}
                  </div>
                </div>
              );
            }
            if (reportAssistantMessageUsesAssistantChrome(m.role)) {
              const isSystem = m.role === "system";
              const isLastAssistant =
                m.role === "assistant" && idx === messages.length - 1;
              const showInlineStatus = Boolean(
                busy && streamHint && isLastAssistant,
              );
              const displayText = m.text
                ? isSystem
                  ? m.text
                  : normalizeWorkReportAssistantMarkdown(m.text)
                : "";
              return (
                <div
                  key={m.id}
                  className="flex justify-start"
                  data-testid={
                    isSystem
                      ? "report-assistant-system-bubble"
                      : "report-assistant-assistant-bubble"
                  }
                >
                  <div className={assistantMessageRowClass(false)}>
                    <div className="shrink-0 pt-0.5">
                      <AiAvatar
                        compact
                        status={showInlineStatus ? "thinking" : "idle"}
                      />
                    </div>
                    <div
                      className={[
                        assistantMessageBubbleWrapClass(false),
                        bubbleAssistantClass,
                        isSystem ? "whitespace-pre-wrap" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      {showInlineStatus ? (
                        <div
                          className="mb-1 flex items-center gap-2 text-xs text-zinc-500"
                          role="status"
                          aria-live="polite"
                          data-testid="report-assistant-stream-status"
                        >
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                          <span>{streamHint}</span>
                        </div>
                      ) : null}
                      {displayText ? (
                        isSystem ? (
                          displayText
                        ) : (
                          <MarkdownBubble text={displayText} />
                        )
                      ) : showInlineStatus ? null : (
                        <div className="whitespace-pre-wrap text-zinc-500">
                          {busy ? "…" : ""}
                        </div>
                      )}
                      {m.card ? (
                        <div className="mt-2">
                          <WorkReportResultCard
                            card={m.card}
                            onPreview={() => openPreviewFromCard(m.card!)}
                            onRetryFeishu={async (rid) => {
                              const { card: next } =
                                await retryWorkReportFeishuSync(rid);
                              setCard(next);
                              setMessages((prev) =>
                                prev.map((row) =>
                                  row.id === m.id && row.card
                                    ? { ...row, card: { ...row.card, ...next } }
                                    : row,
                                ),
                              );
                              return next;
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            }
            return null;
          })}

          {showCrossNagLoadingTip ? (
            <div
              className="flex justify-start"
              data-testid="report-assistant-cross-nag-loading"
            >
              <div className={assistantMessageRowClass(false)}>
                <div className="shrink-0 pt-0.5">
                  <AiAvatar compact status="thinking" />
                </div>
                <div
                  className={[
                    assistantMessageBubbleWrapClass(false),
                    bubbleAssistantClass,
                  ].join(" ")}
                >
                  <div
                    className="flex items-center gap-2 text-xs text-zinc-500"
                    role="status"
                    aria-live="polite"
                  >
                    <TypingIndicator />
                    <span>{CROSS_NAG_LOADING_HINT}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {showStickyCard && card ? (
            <div className="pt-1" data-testid="report-assistant-sticky-card">
              <WorkReportResultCard
                card={card}
                onPreview={() => openPreviewFromCard(card)}
                onDismiss={() => setCardStripDismissed(true)}
                onRetryFeishu={async (rid) => {
                  const { card: next } = await retryWorkReportFeishuSync(rid);
                  setCard(next);
                  return next;
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
      <OgCustomScrollbar scrollRef={scrollerRef} />
      </div>

      <div className={COMPOSER_DOCK_CLASS}>
        <div className={`${COMPOSER_INNER_CLASS} space-y-2`}>
          <div className="flex flex-wrap items-center gap-1.5 pb-1" data-testid="report-assistant-chips">
            {START_CHIPS.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={busy}
                onClick={() => startWrite(c.kind, c.label.replace(/^写/, ""))}
                className={chipClass}
              >
                {c.label}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => void onSynthesizePersonalWeekly()}
              className={chipClass}
              data-testid="report-assistant-personal-weekly-synth"
            >
              {PERSONAL_WEEKLY_SYNTH_CHIP}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onSynthesizePersonalMonthly()}
              className={chipClass}
              data-testid="report-assistant-personal-monthly-synth"
            >
              {PERSONAL_MONTHLY_SYNTH_CHIP}
            </button>
            {isDeptLead ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSynthesizeDeptWeekly()}
                className={chipClass}
                data-testid="report-assistant-dept-weekly"
              >
                {DEPT_WEEKLY_SYNTH_CHIP}
              </button>
            ) : null}
            {isDeptLead && kind === "dept_weekly" && Boolean(bodyMd.trim() || reportId) ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onFilterDeptBasicOps()}
                className={chipClass}
                data-testid="report-assistant-dept-filter-basic"
              >
                {DEPT_FILTER_BASIC_CHIP}
              </button>
            ) : null}
            {showContinueEditPolishChip ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  pushMsg("user", CONTINUE_EDIT_POLISH_ALL_CHIP);
                  void (async () => {
                    let checklist =
                      kind === "dept_weekly" ? openCrossChecklist : undefined;
                    if (kind === "dept_weekly") {
                      checklist = await rebuildDeptOpenCrossChecklist({
                        period,
                        department_id:
                          me?.department || kbBootstrap?.department_id || null,
                      });
                    }
                    await sendViaHermes(
                      buildContinueEditPolishAllUserPrompt({
                        kind,
                        period,
                        title,
                        openCrossChecklist: checklist,
                      }),
                      {
                        forceWriteMode: true,
                        openCrossChecklistOverride:
                          kind === "dept_weekly" ? checklist || [] : undefined,
                      },
                    );
                  })();
                }}
                className={chipClass}
                data-testid="report-assistant-continue-edit-polish-all"
                title="按分析建议润色整份并出确认稿"
              >
                {CONTINUE_EDIT_POLISH_ALL_CHIP}
              </button>
            ) : null}
            {showFinalize && !showContinueEditPolishChip ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onFinalize()}
                title={
                  localSoftBlocked
                    ? "本地软门仍有缺项：点定稿会提示改写（如周报跨期勿写本周内）"
                    : "确认稿无误后定稿落库"
                }
                className="rounded-md border border-blue-800/60 bg-blue-950/30 px-2.5 py-1 text-xs text-blue-100 transition-colors hover:border-blue-700/70 hover:bg-blue-950/45 disabled:opacity-50"
                data-testid="report-assistant-finalize"
              >
                定稿
              </button>
            ) : null}
            {showSubmit ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSubmit()}
                className={chipClass}
                data-testid="report-assistant-submit"
              >
                提交管理层
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800/80 px-2.5 py-1 text-xs text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
              aria-expanded={historyOpen}
            >
              我的汇报
              {history.length ? (
                <span className="text-[10px] text-zinc-600">({history.length})</span>
              ) : null}
              {historyOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>

          {historyOpen ? (
            <OgScrollArea
              className="rounded-xl border border-zinc-800 bg-zinc-950/40"
              contentClassName="max-h-40"
              fill={false}
              overflow="y"
              data-testid="report-assistant-history"
            >
              {history.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-zinc-600">暂无汇报</div>
              ) : (
                <ul className="divide-y divide-zinc-800/80">
                  {history.map((row) => (
                    <li key={row.report_id}>
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewRow(row);
                        }}
                        className="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:bg-zinc-900/45"
                        data-testid="report-assistant-history-row"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-zinc-200">
                            {row.title || row.report_id}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-zinc-500">
                            {workReportKindLabel(row.report_kind)}
                            {row.period ? ` · ${row.period}` : ""}
                          </span>
                        </span>
                        <span className="shrink-0 rounded border border-zinc-700/70 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          {workReportStatusLabel(row.status)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </OgScrollArea>
          ) : null}

          {error ? (
            <div
              className="rounded-lg border border-red-900/50 bg-red-950/20 px-3 py-2 text-sm text-red-300"
              role="alert"
            >
              {error}
            </div>
          ) : null}

          {/* 与智能体贴底 composer 同壳：宽/高/圆角/发送钮位置对齐 */}
          <div className={COMPOSER_SHELL_CLASS}>
            <div className="relative flex flex-col">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                rows={1}
                placeholder="输入本期要点或回答追问…"
                className={COMPOSER_TEXTAREA_CLASS}
                disabled={busy}
                data-testid="report-assistant-input"
              />
              <div className={COMPOSER_TOOLBAR_CLASS}>
                <div className="min-w-0 flex-1 text-xs text-zinc-500">Enter 发送 · Shift+Enter 换行</div>
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={busy || !input.trim()}
                  className={COMPOSER_SEND_BTN_CLASS}
                  title="发送"
                  aria-label="发送"
                  data-testid="report-assistant-send"
                >
                  {busy ? <span className="text-[11px] font-medium">…</span> : <ArrowUp size={20} strokeWidth={2.2} />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {previewRow ? (
        <WorkReportPreviewModal
          row={previewRow}
          folders={kbBootstrap?.folders || null}
          busy={busy}
          card={
            card?.report_id === previewRow.report_id
              ? card
              : {
                  report_id: previewRow.report_id,
                  doc_id: previewRow.doc_id,
                  title: previewRow.title,
                  report_kind: previewRow.report_kind,
                  period: previewRow.period,
                  status: previewRow.status,
                }
          }
          onClose={() => setPreviewRow(null)}
          onDelete={
            previewRow.report_id && previewRow.report_id !== "session-draft"
              ? async (row) => {
                  setBusy(true);
                  setError(null);
                  try {
                    await deleteWorkReport(row.report_id);
                    if (reportId === row.report_id) {
                      setReportId(null);
                      setCard(null);
                      setDraftReady(false);
                      setLastConfirmKind(null);
                    }
                    setPreviewRow(null);
                    pushMsg(
                      "assistant",
                      `已删除「${row.title || row.report_id}」（含知识库文档）。`,
                    );
                    await refreshHistory();
                  } catch (e) {
                    const msg = e instanceof Error ? e.message : "删除失败";
                    setError(msg);
                    pushMsg("assistant", `删除失败：${msg}`);
                  } finally {
                    setBusy(false);
                  }
                }
              : undefined
          }
          onSaveBody={async (row, body_md) => {
            const saveKind = (row.report_kind || kind || "personal_daily") as WorkReportKind;
            const periodVal = (row.period || period || "").trim();
            if (!periodVal) throw new Error("缺少周期，无法保存");
            const titleVal =
              (row.title || title || "").trim() ||
              defaultWorkReportTitle(saveKind, periodVal);
            const { report, card: c } = await saveWorkReportDraft({
              report_kind: saveKind,
              period: periodVal,
              title: titleVal,
              body_md,
              report_id:
                row.report_id && row.report_id !== "session-draft"
                  ? row.report_id
                  : reportId || undefined,
              department_id: null,
            });
            if (reportId === report.report_id || !reportId) {
              setReportId(report.report_id);
              setBodyMd(report.body_md || body_md);
              setTitle(report.title || titleVal);
              setKind((report.report_kind as WorkReportKind) || saveKind);
              setPeriod(report.period || periodVal);
              setCard(c);
              setDraftReady(true);
            }
            setPreviewRow(report);
            await refreshHistory();
            return report;
          }}
          onFinalize={async (row) => {
            const rid = (row.report_id || "").trim();
            if (!rid || rid === "session-draft") {
              throw new Error("请先保存草稿后再定稿");
            }
            const saveKind = (row.report_kind || kind || "personal_daily") as WorkReportKind;
            const periodVal = (row.period || "").trim();
            if (!periodVal) throw new Error("缺少周期，无法定稿");
            const bodyUse = polishWorkReportBody(row.body_md || "");
            const softGaps = blockingFinalizeReasons({
              period: periodVal,
              body_md: bodyUse,
              report_kind: saveKind,
            });
            if (softGaps.length) {
              throw new Error(
                `定稿被拦截（软质量门）：${softGaps.map((r) => r).join("；")}`,
              );
            }
            const titleVal =
              (row.title || "").trim() ||
              defaultWorkReportTitle(saveKind, periodVal);
            if (bodyUse) {
              await saveWorkReportDraft({
                report_kind: saveKind,
                period: periodVal,
                title: titleVal,
                body_md: bodyUse,
                report_id: rid,
                department_id: me?.department || null,
              });
            }
            const { report, card: c } = await finalizeWorkReport(rid);
            setPreviewRow(report);
            if (reportId === report.report_id || !reportId) {
              setReportId(report.report_id);
              setBodyMd(report.body_md || bodyUse);
              setTitle(report.title || titleVal);
              setKind((report.report_kind as WorkReportKind) || saveKind);
              setPeriod(report.period || periodVal);
              setCard(c);
              setDraftReady(false);
              setLastConfirmKind(null);
              setCardStripDismissed(false);
            } else {
              setCard((prev) =>
                prev?.report_id === report.report_id ? c : prev,
              );
            }
            {
              const fs = String(
                report.feishu_sync_status || c.feishu_sync_status || "",
              ).trim();
              let feishuHint = "飞书未配置，镜像已跳过。";
              if (fs === "ok") feishuHint = "飞书云文档已同步。";
              else if (fs === "failed")
                feishuHint = "飞书同步失败，可在结果卡重试；知识库定稿已保存。";
              pushMsg(
                "assistant",
                `已定稿 · ${workReportKindLabel(report.report_kind || saveKind)}（${workReportStatusLabel(report.status)}）。${feishuHint}`,
              );
            }
            await refreshHistory();
            return report;
          }}
          onSubmit={async (row) =>
            submitDeptReportToManagement(
              row.report_id || "",
              row.report_kind || kind,
            )
          }
          onContinueInAssistant={(row) => {
            void (async () => {
              setPreviewRow(null);
              setHistoryOpen(false);
              // 继续改分析与开场跨期 Hermes 抢会话会空泡；先中止跨期提醒
              crossNagAbortRef.current?.abort();
              crossNagAbortRef.current = null;
              crossNagInFlightRef.current = false;
              setCrossNagLoading(false);
              setBusy(true);
              setError(null);
              let fetched: WorkReportRow | null = null;
              try {
                if (row.report_id && row.report_id !== "session-draft") {
                  fetched = await fetchWorkReport(row.report_id);
                }
              } catch {
                fetched = null;
              }
              const loaded = resolveContinueInAssistantLoad(row, fetched);
              setKind(loaded.kind);
              setPeriod(loaded.period);
              setTitle(loaded.title);
              setBodyMd(loaded.bodyMd);
              setReportId(loaded.reportId);
              setCard(null);
              // 分析轮：有正文但不亮定稿；等确认稿后再就绪
              setDraftReady(false);
              setShowContinueEditPolishChip(false);
              setLastConfirmKind(null);
              const notice = buildContinueInAssistantLoadedNotice({
                title: loaded.title,
                reportId: loaded.reportId,
                kind: loaded.kind,
                period: loaded.period,
                hasBody: loaded.hasBody,
              });
              pushMsg("assistant", notice);
              const ctx = {
                report_kind: loaded.kind,
                period: loaded.period,
                report_id: loaded.reportId,
                title: loaded.title,
                body_md: loaded.bodyMd,
              };
              if (loaded.mode === "analyze") {
                let checklistOverride: OpenCrossChecklistEntry[] | undefined;
                if (loaded.kind === "dept_weekly") {
                  checklistOverride = await rebuildDeptOpenCrossChecklist({
                    period: loaded.period,
                    department_id:
                      me?.department || kbBootstrap?.department_id || null,
                  });
                }
                pushMsg("user", "请对照已载入正文做质量门/跨期/润色分析");
                await sendViaHermes(
                  buildContinueInAssistantAnalyzeUserPrompt({
                    kind: loaded.kind,
                    period: loaded.period,
                    title: loaded.title,
                    body_md: loaded.bodyMd,
                  }),
                  {
                    forceWriteMode: true,
                    continueEditAnalyze: true,
                    contextOverride: ctx,
                    openCrossChecklistOverride: checklistOverride,
                  },
                );
              } else {
                pushMsg("user", "正文为空，请帮我补齐缺项");
                await sendViaHermes(
                  buildContinueInAssistantFillUserPrompt({
                    kind: loaded.kind,
                    period: loaded.period,
                    title: loaded.title,
                  }),
                  {
                    forceWriteMode: true,
                    contextOverride: ctx,
                  },
                );
              }
            })();
          }}
        />
      ) : null}

      {filterCompare ? (
        <WorkReportBeforeAfterModal
          title="部门周报 · 基础事项过滤对照"
          beforeBodyMd={filterCompare.before_body_md}
          afterBodyMd={filterCompare.after_body_md}
          removedItems={filterCompare.removed_items}
          message={filterCompare.message}
          busy={busy}
          onClose={() => setFilterCompare(null)}
          onAdopt={() => void onAdoptFilteredDeptBody()}
        />
      ) : null}
    </div>
  );
}