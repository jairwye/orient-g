/**
 * 汇报助理 → 作用域 Hermes SSE（assistant=report）。
 * 仅挂载 work_report skill；KB 仅传 bootstrap 的汇报 folder_ids；不传工作流。
 * 落库权威为 UI HTTP `/api/work-reports`，不依赖 MCP persist。
 */

import { getAuthHeaders, isSessionExpiredHttpStatus, redirectToLogin } from "../lib/auth";
import {
  extractWorkReportPublicCard,
  type WorkReportPublicCard,
} from "./workReportPublicCard";
import {
  DEPT_WEEKLY_CONFIRM_HANDOFF_HINT,
  formatOpenCrossSourceMaterialsBlock,
  openCrossChecklistHasSourceSubmitters,
  type OpenCrossChecklistEntry,
} from "./reportAssistantWeeklyFlows";
import { formatCrossPeriodNagMessage } from "./workReportStructure";

export const WORK_REPORT_SKILL_ID = "skill.finance.work_report.v1";

export type ReportHermesChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

export type ReportHermesStreamResult = {
  ok: boolean;
  reply: string;
  hermes_session_id?: string | null;
  public_card?: WorkReportPublicCard | null;
  error?: string;
  /** Hermes 不可用等：调用方可回退本地 NL */
  fallback?: boolean;
};

export type ReportHermesStreamHandlers = {
  onDelta?: (chunk: string, full: string) => void;
  onStatus?: (message: string) => void;
  signal?: AbortSignal;
};

function parseSseChunk(buf: string): { events: Record<string, unknown>[]; rest: string } {
  const parts = buf.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: Record<string, unknown>[] = [];
  for (const block of parts) {
    const lines = block.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const raw = trimmed.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      try {
        const evt = JSON.parse(raw) as Record<string, unknown>;
        if (evt && typeof evt === "object") events.push(evt);
      } catch {
        /* ignore malformed */
      }
    }
  }
  return { events, rest };
}

/** 从历史查阅问句解析目标 period（日优先）。无明确日期返回 null。 */
export function extractReportPeriodFromQuery(
  text: string,
  defaultYear: number = new Date().getFullYear(),
): string | null {
  const t = (text || "").trim();
  if (!t) return null;
  const isoDay = t.match(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (isoDay) return `${isoDay[1]}-${isoDay[2]}-${isoDay[3]}`;
  const cnDay = t.match(/(?:(\d{4})\s*年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (cnDay) {
    const y = Number(cnDay[1] || defaultYear);
    const m = Number(cnDay[2]);
    const d = Number(cnDay[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  const isoWeek = t.match(/(?<!\d)(\d{4})-W(\d{2})(?!\d)/i);
  if (isoWeek) return `${isoWeek[1]}-W${isoWeek[2]}`;
  return null;
}

export type HistoryIndexRow = {
  period?: string | null;
  status?: string | null;
  title?: string | null;
  body_md?: string | null;
  report_id?: string | null;
  doc_id?: string | null;
};

/**
 * 历史查阅 system 注入：dated 时以 period 索引为准。
 * 无命中 → 明确没有该日定稿日报，且不塞其它日正文（防「完成对账」污染）。
 */
export function buildHistoryIndexHint(
  rows: HistoryIndexRow[],
  requestedPeriod?: string | null,
): string {
  const list = Array.isArray(rows) ? rows : [];
  const req = (requestedPeriod || "").trim();
  if (req) {
    const hits = list.filter(
      (r) =>
        String(r.period || "").trim() === req &&
        String(r.status || "").trim() === "finalized",
    );
    if (!hits.length) {
      const known = Array.from(
        new Set(list.map((r) => String(r.period || "").trim()).filter(Boolean)),
      ).slice(0, 12);
      return [
        `【period 索引权威】目标 ${req}：没有该日定稿日报。请如实告知用户，禁止引用其它 period 正文。`,
        `本地已有 period：${known.length ? known.join("、") : "（空）"}`,
      ].join("\n");
    }
    return hits
      .slice(0, 3)
      .map((r) => {
        const body = String(r.body_md || "").trim().slice(0, 800);
        return `【period 索引权威·命中】${r.period} | ${r.status} | ${(r.title || r.report_id || "").slice(0, 40)}\n${body || "（无正文）"}`;
      })
      .join("\n\n");
  }
  // 非 dated：仅 period/status/title，不塞进展正文，避免张冠李戴
  const lines = list.slice(0, 20).map((r) => {
    return `· ${r.period || "?"} | ${r.status || "?"} | ${(r.title || r.report_id || "").slice(0, 40)}`;
  });
  return lines.join("\n") || "（本地列表为空）";
}

/** 用户是否在显式问历史（前端据此才传 folder kb_scope）。 */
export function isReportHistoryIntent(text: string): boolean {
  const t = (text || "").trim();
  if (!t || t.length <= 2) return false;
  // 开写 / 生成 / 汇总口令不算历史查阅
  if (/^(继续)?(写|开始写|来写)(今日|今天|本周|本月)?(日|周|月)?报/.test(t)) {
    return false;
  }
  if (/(生成|汇总生成|梳理润色|合成).{0,16}(部门)?(日|周|月)?报|生成本周部门周报/.test(t)) {
    return false;
  }
  return /(历史|往期|往年|上周|上月|上期|以前|之前的|对照.*(日报|周报|月报)|参考.*(日报|周报|月报|历史)|查(一下)?.*(历史|以前|往期)|过去的汇报|回顾.*(报|进展)|上次写的|前几日|前几天|写了些啥|写了什么|写了啥|写了哪些|((?:\d{4}[-/年])?\d{1,2}月\d{1,2}日?|\d{4}-\d{2}-\d{2}).{0,24}(日报|周报|月报)|(日报|周报|月报).{0,24}(写了|内容|查一下|看看|回顾|啥|什么|读取|读一下)|(查一下|看看|回顾|内容|读取|读一下|调阅|打开).{0,24}(日报|周报|月报)|那[篇天日].{0,8}(日报|周报|月报))/i.test(
    t,
  );
}

/**
 * 汇报助理 SSE status：压低 MCP/推理/补检索噪音，避免像全量 Agent。
 * 返回 null 表示不展示该条。
 */
export function softenReportAssistantStatus(message: string): string | null {
  const msg = (message || "").trim();
  if (!msg) return null;
  if (
    /MCP|推理|补检索|证据约束|prefetch|工具\s*\/|仍在执行|成稿\s*\/\s*核证|重新综合|预检索|doc_chunk|citation|证据包/i.test(
      msg,
    )
  ) {
    return "正在整理…";
  }
  if (/连接 Hermes|连接中/i.test(msg)) return "连接中…";
  if (msg.length > 48) return "正在整理…";
  return msg;
}

/** 去掉助手回复里的证据/chunk 堆砌，写报 UI 不展示证据包。 */
export function stripReportEvidenceSpam(text: string): string {
  let t = text || "";
  t = t.replace(/```[\s\S]*?(doc_chunk|evidence_pack|citations?)[\s\S]*?```/gi, "");
  t = t.replace(/^\s*[-*•]?\s*\[?doc_chunk[^\n]*$/gim, "");
  t = t.replace(/^\s*来源\s*[:：].*$/gim, "");
  t = t.replace(/\n{3,}/g, "\n\n").trim();
  return t;
}

/** 构建带汇报上下文的 system 前缀消息（不替代 Skill；仅会话态）。 */
export function buildReportAssistantContextMessage(opts: {
  report_kind: string;
  period: string;
  report_id?: string | null;
  title?: string;
  body_md?: string;
  /** 用户本轮在问往期内容：禁止新确认稿 / 定稿引导 */
  historyLookup?: boolean;
  /** 本地 list 摘要，帮助按 period 对齐、避免张冠李戴 */
  historyIndexHint?: string;
  /** 上期未结跨期编号问项（并入首轮必问） */
  openCrossNumberedAsks?: string;
  /** 本轮=模糊「修改周报」等：禁止整份确认稿，先澄清 */
  vagueReviseClarify?: boolean;
  /** 「在助理中继续改」且已有正文：对照分析，禁止甩空首轮模板 */
  continueEditAnalyze?: boolean;
  /** 部门周报跨期硬清单（含负责人）；润色/确认稿须可见 */
  openCrossChecklist?: OpenCrossChecklistEntry[] | null;
}): ReportHermesChatMessage {
  const lines = [
    "【汇报助理会话上下文】",
    `当前类型：${opts.report_kind || "personal_daily"}`,
    `周期：${opts.period || "（未定）"}`,
  ];
  if (opts.report_id) lines.push(`report_id：${opts.report_id}`);
  if (opts.title) lines.push(`标题：${opts.title}`);
  const sourceMaterialsBlock = formatOpenCrossSourceMaterialsBlock(
    opts.openCrossChecklist,
  );
  const hasSourceSubmitters = openCrossChecklistHasSourceSubmitters(
    opts.openCrossChecklist,
  );
  const isDeptWeekly = String(opts.report_kind || "") === "dept_weekly";
  if (opts.historyLookup) {
    lines.push(
      "【本轮=历史查阅】用户在问往期/指定日期汇报写了什么。",
      "权威顺序：1) work_report_index / list-by-period（下方本地索引）2) 仅匹配 doc_ids 内的 RAG 补充 3) orientg_work_report_list(period=…) + get。",
      "找不到就诚实说「没有该日定稿日报」。禁止输出新确认稿（勿写 <!-- orientg:work_report_confirm -->），禁止引导「定稿」/可点定稿，除非用户明确要新写一期。",
      "硬约束：用户点名的日期/period 必须与稿件 period 一致才可当答；不得把其它日期的日报内容冒充为目标日；忽略无 period 标签或不匹配的 evidence chunk。目标日无稿 → 明确说「未找到该日日报」/「没有该日定稿日报」。",
    );
    if (opts.historyIndexHint?.trim()) {
      lines.push(`【本地汇报索引（period 权威）】\n${opts.historyIndexHint.trim()}`);
    }
    return { role: "system", content: lines.join("\n") };
  }
  if (opts.vagueReviseClarify) {
    lines.push(
      "【本轮=修改意图澄清】用户要改已有稿但未说明改点。禁止输出确认稿（勿写 <!-- orientg:work_report_confirm -->），禁止引导定稿。先问要改哪几节/哪几条，或给 1–3 条修改建议请用户选；仅当用户说「按今天日报重生成/润色整份」或已指明改点后才可重组确认稿。",
    );
    return { role: "system", content: lines.join("\n") };
  }
  if (opts.continueEditAnalyze) {
    const preview = (opts.body_md || "").trim().slice(0, 2400);
    lines.push(
      "【本轮=继续改·对照分析】用户从「我的汇报」载入已有正文，要你基于正文做质量门/跨期/润色对照分析。",
      preview
        ? `已载入正文（权威参考；禁止清空或装作不存在）：\n${preview}`
        : "（正文标记为已载入但预览为空——若确空则短问补齐，勿甩整份空节模板。）",
      "【质量门判定·必做·禁空壳】先写 1–3 句具体判定并点名正文原句（哪节弱/缺时限/缺负责人/偏活动）；禁止「质量门判定/可改为」几乎空壳却只剩操作指引。",
      "【风格软辅导·KR味·必做】偏弱则给 1-3 条编号「可改为：」贴原句改写；已够好则一句肯定（仍须有质量门判定一句）。",
      "【每条建议旁必写怎么改】每条「可改为」旁用短括注写清：你可回复「采纳第k条」或「按建议润色整份」。",
      "【缺量化·禁占位】禁止用 N/X/M 等字母占位糊弄数字；本分析轮可问「请补充：异常项数/金额」；用户未补则后续确认稿保持原句。禁止在确认稿/备注写「待补量化/待补充/自检/缺量化请补数/不影响定稿」。不编造数字。",
      "【文末操作指引·必做·短可点选】分析正文之后必须附固定块，标题可用「操作指引」：",
      "1. 回复「按建议润色整份」→ 下一轮直接出确认稿（采纳可改为 + 结构微调，不编造数字）",
      "2. 回复「只改第 N 条」或「采纳 1、3」→ 局部改后出确认稿或说明",
      "3. 回复「我自己补充：…」→ 按用户补充再改",
      "硬约束：禁止输出空白四节或残缺空节让用户重新填写；禁止按「新开写」首轮编号追问（正文已在）；可指出缺节/弱句与跨期处置建议。本轮只输出分析、「可改为」与操作指引，禁止 <!-- orientg:work_report_confirm -->，禁止整份四节确认稿与定稿 CTA。写回合默认不预检索。",
    );
    if (opts.openCrossNumberedAsks?.trim()) {
      lines.push(
        `【上期未结跨期·可并入分析】对照正文「跨期/待办」点名是否覆盖：\n${opts.openCrossNumberedAsks.trim()}`,
      );
    }
    if (isDeptWeekly && sourceMaterialsBlock) {
      lines.push(
        `【跨期素材·按来源提交人标注·分析时对照】\n${sourceMaterialsBlock}`,
      );
      lines.push(
        "【跨期负责人·由你判断】① 已明确写出负责人 → 用该人；② 否则 → 来源提交人即为负责人；③ 仅无提交人且未写负责人时才「待业务确认」。有来源提交人时禁止整表「待业务确认」。",
      );
    }
    return { role: "system", content: lines.join("\n") };
  }
  if (opts.body_md?.trim()) {
    const preview = opts.body_md.trim().slice(0, 1200);
    lines.push(
      `当前预览正文（会话参考；你拥有组稿与确认稿权威；只在所问节上补全，禁止用检索结果清空已有「本期进展」）：\n${preview}`,
    );
  }
  if (opts.openCrossNumberedAsks?.trim()) {
    lines.push(
      `【上期未结跨期·须并入首轮编号必问】请用户对每条表态（仍阻塞/已解决/有何变化）：\n${opts.openCrossNumberedAsks.trim()}`,
    );
  }
  if (isDeptWeekly) {
    lines.push(DEPT_WEEKLY_CONFIRM_HANDOFF_HINT);
    if (sourceMaterialsBlock) {
      lines.push(
        `【跨期素材·按来源提交人标注·须归并写入「跨期/待办」】\n${sourceMaterialsBlock}`,
      );
    }
    lines.push(
      "【跨期负责人·由你判断】① 已明确写出负责人 → 用该人；② 否则 → 来源提交人即为负责人；③ 仅无提交人且未写负责人时才「待业务确认」。有来源提交人时禁止整表「待业务确认」。",
    );
    if (hasSourceSubmitters) {
      lines.push(
        "上方已给出源提交人：请据此判定负责人；禁止无视来源提交人而整表「待业务确认」。",
      );
    }
  }
  lines.push(
    "【风格软辅导·KR味·必做】用户本轮已给进展/草稿时：先用 1 句评估是否偏活动句（如「参加了…会议」「推进了…」）、缺自然可量化、下期无时限、风险无影响、过程填空。若偏弱，必须紧跟 1-3 条贴其原句的改写，每条以「可改为：」开头（例：可改为：完成竞品对账会议纪要，厘清差异口径）；已够好则一句肯定。禁止只抛静态规则清单；禁止因风格拒定稿或追问数字卡住成稿——结构齐则照常出确认稿（用户可不采纳改写）。",
    "请按 skill.finance.work_report.v1：**你主导**追问/分节/润色/确认稿/质量自检。首轮一次性抛齐必问项（编号列出）：周期（若未定）→ 本期进展（已说则短复述确认；禁裸「无」）→ 问题与风险（可「无」）→ 跨期/待办（须下期重点/未结处置，禁纯「无」；上期点名项逐条问清）→ 可选「需协助」→ 可选备注。禁止挤牙膏。",
    "后续轮次只补缺或澄清；用户编号答复按 1/2/3… 映射。已完成 vs 后续须拆开（完成→进展；凡「后/后续/还需/待/后再约…」未来从句→跨期，禁止留在本期进展）。编号答跨期时与进展拆出的未结 UNION，勿覆盖。",
    "用户笼统说「修改周报」等未指改点时：先澄清，禁止直接整份重出确认稿（除非用户说按日报重生成/润色整份）。",
    "用户回复「按建议润色整份」或「采纳第k条/采纳1、3/只改第N条」或「我自己补充：…」时：只改业务表述与结构微调后出确认稿；缺真实数字勿用 N/X/M 占位，保持原句；确认稿任意节禁止过程旁白/回执（详规见 Skill「确认稿交接清单」）；不编造。",
    "确认口吻对准本轮所覆盖的节；禁止整份四节改「无」；禁止 doc_chunk/证据包。定稿引导须对准当前类型（日报会话定日报；周报确认稿语境定周报）。",
    "周/月报确认稿阶段：若跨期仍含「本周内/本周四前/本月内」等本期内未结口吻，须先改写成下期重点/未结跨期（或说明本期已结）再出确认稿；禁止带着本期内未结口吻推动定稿。",
    "可用软主题短行分组进展（如 **退伙协议与合伙企业治理**）；禁止按人分块与日期·来源 ### 碎屑。",
    "齐备后：按 Skill「确认稿交接清单」内心过质量矩阵 →（若适用先在确认稿前、四节外输出风格「可改为」）→ 输出确认 Markdown（推荐首行 <!-- orientg:work_report_confirm -->；含 ## 本期进展 / ## 问题与风险 / ## 跨期/待办；四节只写业务事实）→ 四节外附一句短定稿 CTA（禁止写入节内）→ 请用户确认 → 引导点「定稿」或回复「定稿」（UI HTTP）。缺节禁止定稿。写回合默认不预检索。",
  );
  return { role: "system", content: lines.join("\n") };
}

/**
 * POST /api/agent/chat/stream，带 assistant=report。
 * 成功返回 reply + 可选 public_card；Hermes 不可用时 fallback=true。
 */
export async function streamReportAssistantHermes(
  messages: ReportHermesChatMessage[],
  opts?: {
    hermes_session_id?: string | null;
    orientg_chat_session_id?: string | null;
    kb_scope?: {
      selected_folder_ids?: string[];
      selected_collection_ids?: string[];
      selected_table_ids?: string[];
    } | null;
    handlers?: ReportHermesStreamHandlers;
  },
): Promise<ReportHermesStreamResult> {
  const runId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `wr_run_${Date.now()}`;
  const lastUser = [...messages]
    .reverse()
    .find((m) => m.role === "user" && (m.content || "").trim());
  const historyIntent = isReportHistoryIntent(lastUser?.content || "");
  const folderIds = historyIntent
    ? (opts?.kb_scope?.selected_folder_ids || []).filter(Boolean)
    : [];
  const payload = {
    messages,
    assistant: "report" as const,
    mode: "work_report" as const,
    enabled_skills: [WORK_REPORT_SKILL_ID],
    agent_mode: "standard" as const,
    allow_kb_write: false,
    hermes_session_id: opts?.hermes_session_id || undefined,
    orientg_chat_session_id: opts?.orientg_chat_session_id || undefined,
    // 写回合不传 folder；仅显式历史意图才带汇报 folder_ids（后端仍默认 skip prefetch）
    kb_scope: folderIds.length
      ? {
          selected_folder_ids: folderIds,
          selected_collection_ids: [] as string[],
          selected_table_ids: [] as string[],
        }
      : undefined,
    attached_doc_ids: [] as string[],
  };

  let res: Response;
  try {
    res = await fetch("/api/agent/chat/stream", {
      method: "POST",
      credentials: "include",
      headers: {
        ...getAuthHeaders(),
        "Content-Type": "application/json",
        "X-Agent-Run-Id": runId,
      },
      body: JSON.stringify(payload),
      signal: opts?.handlers?.signal,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "网络错误";
    return { ok: false, reply: "", error: msg, fallback: true };
  }

  if (isSessionExpiredHttpStatus(res.status)) {
    redirectToLogin(true);
    return { ok: false, reply: "", error: "未登录", fallback: false };
  }

  const ct = res.headers.get("content-type") || "";
  if (!res.ok || !ct.includes("text/event-stream") || !res.body) {
    const errBody = (await res.json().catch(() => ({}))) as {
      detail?: string | { code?: string; message?: string };
    };
    let detail = "";
    if (typeof errBody.detail === "string") detail = errBody.detail;
    else if (errBody.detail && typeof errBody.detail === "object") {
      detail = String(errBody.detail.message || errBody.detail.code || "");
    }
    const fallback =
      res.status === 503 ||
      /hermes/i.test(detail) ||
      (typeof errBody.detail === "object" && errBody.detail?.code === "hermes_disabled");
    return {
      ok: false,
      reply: "",
      error: detail || `流式请求失败（HTTP ${res.status}）`,
      fallback,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let full = "";
  let hermesSession: string | null = null;
  let card: WorkReportPublicCard | null = null;
  let lastError = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const { events, rest } = parseSseChunk(buf);
      buf = rest;
      for (const evt of events) {
        const typ = String(evt.type || "");
        if (typ === "delta") {
          const chunk = String(evt.content || "");
          if (chunk) {
            full += chunk;
            opts?.handlers?.onDelta?.(chunk, full);
          }
        } else if (typ === "status") {
          const softened = softenReportAssistantStatus(String(evt.message || ""));
          if (softened) opts?.handlers?.onStatus?.(softened);
        } else if (typ === "error") {
          lastError = String(evt.message || evt.error || "Hermes 错误");
        } else if (typ === "done") {
          const reply = String(evt.reply || full || "").trim();
          if (reply) full = reply;
          if (typeof evt.hermes_session_id === "string") {
            hermesSession = evt.hermes_session_id;
          }
          card = extractWorkReportPublicCard(evt) || card;
        }
      }
    }
  } catch (e) {
    // 流被中断时：若已有正文（含 done 已到），仍交回调用方，避免误丢 Hermes 文案
    if (full.trim()) {
      return {
        ok: true,
        reply: full.trim(),
        hermes_session_id: hermesSession,
        public_card: card,
      };
    }
    const msg = e instanceof Error ? e.message : "流式中断";
    return { ok: false, reply: "", error: msg, fallback: true };
  }

  if (lastError && !full.trim()) {
    return { ok: false, reply: "", error: lastError, fallback: /hermes/i.test(lastError) };
  }

  return {
    ok: true,
    reply: full.trim(),
    hermes_session_id: hermesSession,
    public_card: card,
  };
}

/** 跨期提醒专项：把 raw hints 交给 Hermes（scoped skill）归并归纳。 */
export function buildCrossPeriodNagHermesMessages(
  rawHints: string[],
): ReportHermesChatMessage[] {
  const lines = (rawHints || []).map((h) => (h || "").trim()).filter(Boolean);
  const material = lines.map((h, i) => `${i + 1}. ${h}`).join("\n");
  return [
    {
      role: "system",
      content: [
        "【跨期提醒·专项】你是汇报助理，已挂载 skill.finance.work_report.v1。",
        "任务：根据用户消息中的「上期未结 raw hints」素材，生成一条给用户看的跨期提醒正文（系统消息）。",
        "硬规则：",
        "1. 由你生成提醒：按事项归并（同一事项多日只保留一条），点名最新进度；若有演变可附「较上期」。",
        "2. 禁止按日重复罗列同一事项。",
        "3. 可附短编号问项（仍阻塞 / 已解决 / 有何变化），通常 1–3 条。",
        "4. 不要编造素材未出现的事项；不要输出确认稿 / 四节 Markdown / 定稿引导 / doc_chunk。",
        "5. 只输出提醒正文本身，不要「好的」等元话语前缀。",
      ].join("\n"),
    },
    {
      role: "user",
      content: `请根据以下上期未结跨期素材生成跨期提醒正文：\n${material || "（无素材）"}`,
    },
  ];
}

function looksLikeHermesCrossPeriodNag(text: string): boolean {
  const t = (text || "").trim();
  if (t.length < 12) return false;
  if (/orientg:work_report_confirm|##\s*本期进展/i.test(t)) return false;
  return /跨期|未结|阻塞|待办|编号|提醒|有何变化|已解决/.test(t) || /^\s*\d+[\.、)]/m.test(t);
}

/**
 * 主路径用 Hermes 文案；失败/确认稿污染/空回复时回退确定性归并文案。
 */
export function resolveCrossPeriodNagText(opts: {
  rawHints: string[];
  hermesReply?: string | null;
  hermesOk?: boolean;
}): { text: string; source: "hermes" | "fallback" } {
  const raw = (opts.rawHints || []).map((h) => (h || "").trim()).filter(Boolean);
  const cleaned = stripReportEvidenceSpam(opts.hermesReply || "").trim();
  if (opts.hermesOk && cleaned && looksLikeHermesCrossPeriodNag(cleaned)) {
    return { text: cleaned, source: "hermes" };
  }
  return { text: formatCrossPeriodNagMessage(raw), source: "fallback" };
}

export type HermesCrossPeriodNagResult = {
  text: string;
  source: "hermes" | "fallback";
  hermes_session_id?: string | null;
  /** 被新一轮注入/外层 signal 打断：调用方勿展示、勿标记已提醒 */
  aborted?: boolean;
};

/**
 * 有 raw hints → 请求 Hermes 产出跨期提醒；失败/超时 → 确定性 fallback。
 * 主动 abort（换一轮注入）返回 aborted+空文案；超时则仍走 fallback 文案。
 */
export async function requestHermesCrossPeriodNag(
  rawHints: string[],
  opts?: {
    streamFn?: typeof streamReportAssistantHermes;
    timeoutMs?: number;
    hermes_session_id?: string | null;
    orientg_chat_session_id?: string | null;
    signal?: AbortSignal;
  },
): Promise<HermesCrossPeriodNagResult> {
  const raw = (rawHints || []).map((h) => (h || "").trim()).filter(Boolean);
  if (!raw.length) return { text: "", source: "fallback" };

  const streamFn = opts?.streamFn || streamReportAssistantHermes;
  const timeoutMs = Math.max(1000, opts?.timeoutMs ?? 25_000);
  const ac = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => ac.abort();
  opts?.signal?.addEventListener("abort", onOuterAbort);
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);

  const superseded = () =>
    Boolean((ac.signal.aborted || opts?.signal?.aborted) && !timedOut);

  try {
    const result = await streamFn(buildCrossPeriodNagHermesMessages(raw), {
      hermes_session_id: opts?.hermes_session_id,
      orientg_chat_session_id: opts?.orientg_chat_session_id,
      handlers: { signal: ac.signal },
    });
    if (superseded()) {
      return { text: "", source: "fallback", aborted: true };
    }
    const resolved = resolveCrossPeriodNagText({
      rawHints: raw,
      hermesReply: result.reply,
      hermesOk: Boolean(result.ok) && !result.fallback && !timedOut,
    });
    return {
      ...resolved,
      hermes_session_id: result.hermes_session_id,
    };
  } catch (e) {
    if (superseded()) {
      return { text: "", source: "fallback", aborted: true };
    }
    return { text: formatCrossPeriodNagMessage(raw), source: "fallback" };
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onOuterAbort);
  }
}
