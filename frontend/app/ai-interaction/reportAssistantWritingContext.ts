/**
 * 汇报助理写作上下文：修改意图澄清、确认稿 kind 作用域、定稿绑定。
 * 纯函数，便于 TDD；面板只接线，不在此抢 Hermes 权威正文。
 */

import { workReportKindLabel } from "./workReportPublicCard";
import {
  DEPT_WEEKLY_CONFIRM_HANDOFF_HINT,
  formatOpenCrossSourceMaterialsBlock,
  openCrossChecklistHasSourceSubmitters,
} from "./reportAssistantWeeklyFlows";
import {
  defaultPeriod,
  defaultWorkReportTitle,
  formatPeriodZh,
  periodFormatOk,
  sanitizeWorkReportTitle,
  type WorkReportKind,
} from "./workReportStructure";

const KIND_ALIASES: Array<{ kind: WorkReportKind; re: RegExp }> = [
  // 周/月优先于日：确认稿常同时出现「日报素材」与「个人周报」
  { kind: "personal_weekly", re: /周\s*报/ },
  { kind: "personal_monthly", re: /月\s*报/ },
  { kind: "personal_daily", re: /日\s*报/ },
  { kind: "dept_weekly", re: /部门\s*周\s*报/ },
  { kind: "dept_monthly", re: /部门\s*月\s*报/ },
];

/** 从用户话术推断目标 report_kind（无则 null）。部门优先于个人周/月；个人周/月优先于日。 */
export function inferTargetReportKindFromText(text: string): WorkReportKind | null {
  const t = (text || "").trim();
  if (!t) return null;
  if (/部门\s*周/.test(t)) return "dept_weekly";
  if (/部门\s*月/.test(t)) return "dept_monthly";
  for (const { kind, re } of KIND_ALIASES) {
    if (kind.startsWith("dept_")) continue;
    if (re.test(t)) return kind;
  }
  return null;
}

/**
 * 用户说「按今天日报重生成/润色整份」等 → 允许整份重出确认稿。
 */
export function isExplicitFullRegenerateIntent(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  return /(按(今天|今日|本周|本月).{0,12}(重生成|重新生成|再生成|整份|全文)|润色整份|整份(重写|润色|生成)|重新(生成|写)整份|把(今天|今日).{0,8}日报.{0,12}(合进|并入|生成).{0,6}周报)/i.test(
    t,
  );
}

/**
 * 「修改周报/改一下周报」且未说明改点、也非显式整份重生成 → 须先澄清。
 */
export function isVagueReviseReportIntent(text: string): boolean {
  const t = (text || "").trim();
  if (!t || t.length > 80) return false;
  if (isExplicitFullRegenerateIntent(t)) return false;
  // 已带改点：改进展 / 改风险 / 把××改成 / 第N节 等
  if (
    /(改(一下|下|掉)?|修改|调整|更新).{0,20}(进展|风险|跨期|待办|需协助|备注|第\s*\d|某一|哪几|这几|那几)/.test(
      t,
    ) ||
    /(把|将).{0,40}(改成|改为|换成|删掉|去掉)/.test(t) ||
    /(补充|加上|删掉|去掉).{0,20}(进展|风险|跨期|待办)/.test(t)
  ) {
    return false;
  }
  return /^(请)?(帮我)?(修改|改一下|改下|改一改|调整一下|更新一下|重写一下)?\s*(一下)?\s*(个人)?(日|周|月)?报\s*[。.!！]?$/.test(
    t,
  ) || /^(请)?(帮我)?(修改|改一下|改下|改一改)\s*(个人)?(日|周|月)报/.test(t);
}

export function vagueReviseClarifyPrompt(kind: WorkReportKind): string {
  const label = workReportKindLabel(kind);
  return [
    `你要改的是「${label}」。请先说明改点，例如：`,
    "1. 改哪几节（进展 / 风险 / 跨期 / 需协助）？",
    "2. 改哪几条、改成什么？",
    "3. 或者明确说「按今天日报重生成/润色整份」。",
    "未说明改点前，我不会整份重出确认稿。",
  ].join("\n");
}

export type WritingContextSnapshot = {
  kind: WorkReportKind;
  period: string;
  reportId: string | null;
  title: string;
};

/**
 * 确认稿出现后对齐写作上下文：以 lastConfirmKind（或用户意图 kind）为准；
 * 若与当前绑定的 reportId 类型不一致则解绑，避免「屏上是周报确认稿却定成日报」。
 */
export function resolveWritingContextForConfirm(opts: {
  current: WritingContextSnapshot;
  /** 本轮确认稿应对应的 kind（用户意图 / 会话切换后） */
  confirmKind: WorkReportKind;
  /** 已绑定 report 的 kind（来自 list/card）；未知则 null */
  boundReportKind?: string | null;
}): WritingContextSnapshot {
  const confirmKind = opts.confirmKind;
  let period = opts.current.period;
  if (!periodFormatOk(confirmKind, period)) {
    period = defaultPeriod(confirmKind);
  }
  let reportId = opts.current.reportId;
  const bound = (opts.boundReportKind || "").trim();
  if (reportId && bound && bound !== confirmKind) {
    reportId = null;
  }
  if (reportId && opts.current.kind !== confirmKind) {
    reportId = null;
  }
  const title =
    opts.current.kind === confirmKind && opts.current.title.trim()
      ? opts.current.title
      : defaultWorkReportTitle(confirmKind, period);
  return { kind: confirmKind, period, reportId, title };
}

/**
 * 定稿前最终作用域：优先 lastConfirmKind；绑定 id 与 kind 冲突则清空 id。
 */
export function resolveFinalizeWritingContext(opts: {
  kind: WorkReportKind;
  period: string;
  reportId: string | null;
  title: string;
  lastConfirmKind?: WorkReportKind | null;
  boundReportKind?: string | null;
}): WritingContextSnapshot {
  const kind = (opts.lastConfirmKind || opts.kind) as WorkReportKind;
  return resolveWritingContextForConfirm({
    current: {
      kind: opts.kind,
      period: opts.period,
      reportId: opts.reportId,
      title: opts.title,
    },
    confirmKind: kind,
    boundReportKind: opts.boundReportKind,
  });
}

/** 展示用周期：压平折行/碎屑，优先中文，避免 ISO 连字符被 Markdown 误拆成列表。 */
export function sanitizePeriodForDisplay(period: string): string {
  const collapsed = (period || "")
    .replace(/[\r\n\u2028\u2029]+/g, "")
    .replace(/\s+/g, "")
    .trim();
  if (!collapsed) return "未定周期";
  // 常见折行残片：2026\n\n11-13 → 2026-11-13
  const repaired = collapsed.replace(/^(\d{4})(\d{2}-\d{2})$/, "$1-$2");
  const zh = formatPeriodZh(repaired);
  if (zh) return zh.replace(/[\r\n]+/g, "").trim();
  return repaired;
}

export type ContinueInAssistantRow = {
  report_id: string;
  report_kind?: string | null;
  period?: string | null;
  title?: string | null;
  body_md?: string | null;
  status?: string | null;
};

export type ContinueInAssistantLoad = {
  kind: WorkReportKind;
  period: string;
  title: string;
  reportId: string | null;
  bodyMd: string;
  hasBody: boolean;
  mode: "analyze" | "fill";
};

/** 合并 list 行与可选 GET 详情；飞书镜像稿以详情 body 为准。 */
export function resolveContinueInAssistantLoad(
  row: ContinueInAssistantRow,
  fetched?: ContinueInAssistantRow | null,
): ContinueInAssistantLoad {
  const src = fetched?.report_id ? { ...row, ...fetched } : row;
  const kind = ((src.report_kind || row.report_kind || "personal_daily").trim() ||
    "personal_daily") as WorkReportKind;
  const periodRaw = (src.period || row.period || "").trim() || defaultPeriod(kind);
  const period = periodRaw.replace(/[\r\n]+/g, "").trim() || defaultPeriod(kind);
  const title = sanitizeWorkReportTitle(
    (src.title || row.title || "").trim(),
    kind,
    period,
  );
  const listBody = (row.body_md || "").trim();
  const fetchedBody = (fetched?.body_md || "").trim();
  const bodyMd = fetchedBody || listBody;
  const hasBody = Boolean(bodyMd);
  const rid = (src.report_id || row.report_id || "").trim();
  return {
    kind,
    period,
    title,
    reportId: rid && rid !== "session-draft" ? rid : null,
    bodyMd,
    hasBody,
    mode: hasBody ? "analyze" : "fill",
  };
}

/** 展示标题：去掉 ISO 日/周次碎屑，避免气泡 Markdown 误拆。 */
function sanitizeTitleForLoadedNotice(
  title: string,
  kind: WorkReportKind,
  period: string,
  reportId?: string | null,
): string {
  let t =
    sanitizeWorkReportTitle(title || "", kind, period).trim() ||
    (reportId || "").trim() ||
    workReportKindLabel(kind);
  t = t
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "")
    .replace(/\b\d{4}-W\d{1,2}\b/gi, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return t || workReportKindLabel(kind);
}

/** 「已载入」系统提示：单行中文，无 ISO 连字符折行碎屑。 */
export function buildContinueInAssistantLoadedNotice(opts: {
  title: string;
  reportId?: string | null;
  kind: WorkReportKind;
  period: string;
  hasBody: boolean;
}): string {
  const label = workReportKindLabel(opts.kind);
  const periodZh = sanitizePeriodForDisplay(opts.period);
  const title = sanitizeTitleForLoadedNotice(
    opts.title,
    opts.kind,
    opts.period,
    opts.reportId,
  );
  const head = `已载入「${title}」到当前写作上下文（${label} · ${periodZh}）。`;
  if (opts.hasBody) {
    return `${head}正在对照质量门、跨期与润色要求分析已载入正文，随后给出「可改为」与文末操作指引（可回复「按建议润色整份」等）。`;
  }
  return `${head}正文为空，请先补充本期进展等要点。`;
}

/** 「继续改」分析后 chip / 固定话术：触发 Hermes 按建议出确认稿。 */
export const CONTINUE_EDIT_POLISH_ALL_CHIP = "按建议润色整份";

/** 有正文：触发 Hermes 做对照分析（禁止甩空模板）。 */
export function buildContinueInAssistantAnalyzeUserPrompt(opts: {
  kind: WorkReportKind;
  period: string;
  title?: string;
  body_md: string;
}): string {
  const label = workReportKindLabel(opts.kind);
  const periodZh = sanitizePeriodForDisplay(opts.period);
  return [
    `【继续改·已载入正文】请对照 skill.finance.work_report.v1 的质量门、跨期/待办与润色要求，分析当前已载入的「${label}」（${periodZh}）正文。`,
    "【质量门判定·必做】先用 1–3 句写出具体判定（哪几节弱/缺时限/缺负责人/偏活动句），须点名正文原句；禁止「质量门判定/可改为」几乎空壳却只剩操作指引。",
    "要求：弱句用编号「可改为：」给 1–3 条贴原句改写；每条旁写清「你可回复『采纳第k条』或『按建议润色整份』」。",
    "缺真实数字时：禁止用 N/X/M 等字母占位糊弄；本分析轮改为「请补充：…」问项；后续确认稿未补则保持原句，禁止写入「待补量化/待补充/自检/缺量化请补数」。",
    "文末必须附短「操作指引」块（可点选回复）：① 回复「按建议润色整份」→ 直接出确认稿；② 回复「只改第 N 条」/「采纳 1、3」→ 局部改后出确认稿或说明；③ 回复「我自己补充：…」→ 按补充再改。",
    "结构/跨期已够好则明确说可定稿或微调即可，仍须附操作指引（可写「无改写建议，可直接定稿或回复按建议润色整份做结构微调」）；仍须先写质量门判定一句，禁止仅操作指引。",
    "禁止输出空白四节让用户重新填写；禁止假装正文不存在。本轮不要整份重出确认稿。",
    opts.title?.trim() ? `标题：${opts.title.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 「按建议润色整份」：只改业务表述，出确认稿；禁止过程回执旁白。 */
export function buildContinueEditPolishAllUserPrompt(opts: {
  kind: WorkReportKind;
  period: string;
  title?: string;
  openCrossChecklist?: Array<
    string | { item: string; username?: string; display?: string }
  >;
}): string {
  const label = workReportKindLabel(opts.kind);
  const periodZh = sanitizePeriodForDisplay(opts.period);
  const isDeptWeekly = opts.kind === "dept_weekly";
  const lines = [
    `【按建议润色整份】请基于已载入的「${label}」（${periodZh}）与上一轮「可改为」建议，直接产出确认稿。`,
    "硬约束：只改业务表述与结构微调；禁止编造数字；禁止在任一节写入过程回执/旁白（含「这是周报确认稿」「已按建议润色」「三节齐备」「可直接点定稿」「补充说明：」「未提供异常项」「保持原表述」等）。",
    "短定稿 CTA（如「请确认后点击「定稿」或回复「定稿」」）只允许在四节之后、气泡末尾；禁止写入跨期/备注等任一节。",
    "输出带 <!-- orientg:work_report_confirm --> 与标准四节的确认 Markdown。",
  ];
  if (isDeptWeekly) {
    lines.push(DEPT_WEEKLY_CONFIRM_HANDOFF_HINT);
    lines.push(
      "【跨期负责人·由你判断】① 条目/正文已明确写出负责人 → 用该人；② 否则 → 该条素材的「来源提交人」即为负责人；③ 仅真正无来源提交人且正文未写负责人时才「待业务确认」。有来源提交人时禁止整表「待业务确认」。",
    );
    const sourceBlock = formatOpenCrossSourceMaterialsBlock(
      opts.openCrossChecklist,
    );
    if (sourceBlock) {
      lines.push(
        `【跨期素材·按来源提交人标注·须归并写入跨期】\n${sourceBlock}`,
      );
    }
    if (openCrossChecklistHasSourceSubmitters(opts.openCrossChecklist)) {
      lines.push(
        "上方已给出源提交人：请据此判定负责人；禁止无视来源提交人而整表「待业务确认」。",
      );
    }
  }
  if (opts.title?.trim()) lines.push(`标题：${opts.title.trim()}`);
  return lines.join("\n");
}

/** 正文真空：追问补齐。 */
export function buildContinueInAssistantFillUserPrompt(opts: {
  kind: WorkReportKind;
  period: string;
  title?: string;
}): string {
  const label = workReportKindLabel(opts.kind);
  const periodZh = sanitizePeriodForDisplay(opts.period);
  return [
    `【继续改·正文为空】已载入「${label}」（${periodZh}），但正文为空。`,
    "请一次性问齐缺项：本期进展（必填）→ 问题与风险 → 跨期/待办（须下期重点）→ 可选需协助/备注；用户可编号一并答。",
    opts.title?.trim() ? `标题：${opts.title.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
