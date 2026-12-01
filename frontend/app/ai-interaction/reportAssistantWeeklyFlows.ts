/**
 * 个人周/月报「合成种子→Hermes 润色」与部门周报「合成/过滤基础事项」提示文案（Hermes 主导）。
 */

/** 个人周报主入口：synthesize-from-dailies + Hermes 润色（合并原「写本周周报」空白路径）。 */
export const PERSONAL_WEEKLY_SYNTH_CHIP = "生成本周周报初稿";
/** 个人月报主入口：synthesize-from-weeklies + Hermes 润色（合并原「写本月月报」空白路径）。 */
export const PERSONAL_MONTHLY_SYNTH_CHIP = "生成本月月报初稿";
/** 部门周报主入口（负责人）：HTTP synthesize。 */
export const DEPT_WEEKLY_SYNTH_CHIP = "生成本周部门周报初稿";
export const DEPT_FILTER_BASIC_CHIP = "过滤基础事项";

/** HTTP 聚合种子后，请 Hermes 梳理成专业周报确认稿（非纯拼接终稿）。
 * 注意：勿把完整种子贴进 user 文本（易触发历史查阅误判）；种子走会话 body_md 上下文。
 */
export function buildPersonalWeeklyHermesPolishPrompt(opts: {
  period: string;
  sourceCount: number;
  seedBodyMd?: string;
}): string {
  const period = (opts.period || "").trim() || "本周";
  const n = Math.max(0, Number(opts.sourceCount) || 0);
  return [
    `请把当前会话中的个人周报聚合种子（周期 ${period}，约 ${n} 篇已定稿日报素材）梳理润色成专业确认稿。`,
    "要求：合并重复、突出结果与影响、保留风险与跨期实质；勿编造未出现的事实；输出带标准四节的确认 Markdown（可用 <!-- orientg:work_report_confirm -->）。",
    "硬禁：禁止把素材标题、日期行、来源标签带进终稿各节（含 `### YYYY-… · …`、孤立 `2026`/`11-10`、`11-10 ·个人日报…`、`username · period · 个人周报` 等）；只保留事实要点 bullet。",
    "允许软主题行：可用短主题分组（如 `**退伙协议与合伙企业治理**` 或无日期/无 username 的 `### 主题`）；禁止按人分块、禁止带日期·来源的 `###`。",
    "周报跨期时态：确认稿阶段若出现「本周内/本周四前」等本期内未结口吻，须先改写成下期重点/未结跨期（下周一前、下期关闭）或「本周已结」，再出确认稿。",
    "种子正文已在系统上下文 body_md；请主导重组，勿原样堆砌。本轮是写报润色，不是查阅往期。",
  ].join("\n");
}

/** HTTP 聚合种子后，请 Hermes 梳理成专业月报确认稿（素材为本月已定稿周报）。 */
export function buildPersonalMonthlyHermesPolishPrompt(opts: {
  period: string;
  sourceCount: number;
  seedBodyMd?: string;
}): string {
  const period = (opts.period || "").trim() || "本月";
  const n = Math.max(0, Number(opts.sourceCount) || 0);
  return [
    `请把当前会话中的个人月报聚合种子（周期 ${period}，约 ${n} 篇已定稿周报素材）梳理润色成专业确认稿。`,
    "要求：合并重复、突出月度结果与影响、保留风险与跨期实质；勿编造未出现的事实；输出带标准四节的确认 Markdown（可用 <!-- orientg:work_report_confirm -->）。",
    "硬禁：禁止把素材标题、日期行、来源标签带进终稿各节（含 `### YYYY-… · …`、孤立日期、`个人周报…` 来源行）；只保留事实要点 bullet。",
    "允许软主题行（短主题分组）；禁止按人分块。月报跨期禁「本月内仍待完成」口吻，确认稿前须改下期表述。",
    "种子正文已在系统上下文 body_md；请主导重组，勿原样堆砌周报。本轮是写报润色，不是查阅往期。",
  ].join("\n");
}

/**
 * 部门周报跨期素材条目。
 * username/display = 来源周报提交人（owner），供 Hermes 判定负责人；
 * 客户端不做主题键硬匹配成稿。
 */
export type OpenCrossChecklistEntry =
  | string
  | { item: string; username?: string; display?: string };

function normalizeChecklistEntry(
  entry: OpenCrossChecklistEntry,
): { item: string; username: string; display: string } | null {
  if (typeof entry === "string") {
    const item = entry.trim();
    return item ? { item, username: "", display: "" } : null;
  }
  const item = String(entry?.item || "").trim();
  if (!item) return null;
  const username = String(entry.username || "").trim();
  const display = String(entry.display || username || "").trim();
  return { item, username, display };
}

/** 规范化清单（不去改负责人归属；归属由 Hermes 按 Skill 判断）。 */
export function normalizeOpenCrossChecklist(
  checklist?: OpenCrossChecklistEntry[] | null,
): Array<{ item: string; username?: string; display?: string }> {
  return (checklist || [])
    .map(normalizeChecklistEntry)
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .map((row) => ({
      item: row.item,
      ...(row.username ? { username: row.username } : {}),
      ...(row.display ? { display: row.display } : {}),
    }));
}

/**
 * 按「来源提交人」分组注入跨期原文，供 Hermes 判断负责人。
 * 不做主题相似度匹配；明确写出负责人的条目由模型优先采用，否则用提交人。
 */
export function formatOpenCrossSourceMaterialsBlock(
  checklist?: OpenCrossChecklistEntry[] | null,
  limit = 24,
): string {
  const rows = normalizeOpenCrossChecklist(checklist).slice(
    0,
    Math.max(1, Math.min(40, limit)),
  );
  if (!rows.length) return "";
  const groups = new Map<string, string[]>();
  const orphan: string[] = [];
  for (const row of rows) {
    const submitter = String(row.display || row.username || "").trim();
    const bullet = `- ${row.item}`;
    if (!submitter) {
      orphan.push(bullet);
      continue;
    }
    const list = groups.get(submitter) || [];
    list.push(bullet);
    groups.set(submitter, list);
  }
  const parts: string[] = [];
  for (const [submitter, bullets] of groups) {
    parts.push(`来源提交人：${submitter}\n${bullets.join("\n")}`);
  }
  if (orphan.length) {
    parts.push(`来源提交人：（未标注）\n${orphan.join("\n")}`);
  }
  return parts.join("\n---\n");
}

/** @deprecated 兼容旧测试名；等价于 formatOpenCrossSourceMaterialsBlock */
export function formatOpenCrossChecklistBlock(
  checklist?: OpenCrossChecklistEntry[] | null,
  limit = 24,
): string {
  return formatOpenCrossSourceMaterialsBlock(checklist, limit);
}

/** 清单是否至少有一条带来源提交人（非空 username/display）。 */
export function openCrossChecklistHasSourceSubmitters(
  checklist?: OpenCrossChecklistEntry[] | null,
): boolean {
  return normalizeOpenCrossChecklist(checklist).some((e) =>
    Boolean(String(e.display || e.username || "").trim()),
  );
}

/** 部门周报确认稿交接短提示（详规见 Skill「确认稿交接清单」）。 */
export const DEPT_WEEKLY_CONFIRM_HANDOFF_HINT =
  "成稿须遵守 skill.finance.work_report.v1「确认稿交接清单」：标准四节+confirm 标记；跨期每条「事项：时限…（负责人：…）」由你按负责人规则判定；禁过程旁白/补充说明/自检/待补进任一节；短定稿 CTA 仅四节外。";

/** HTTP 聚合部门周报种子后，请 Hermes 按负责人主线重组确认稿（非按人堆砌终稿）。 */
export function buildDeptWeeklyHermesPolishPrompt(opts: {
  period: string;
  sourceCount: number;
  seedBodyMd?: string;
  /** lead+成员跨期原文（带来源提交人）；由 Hermes 判定负责人并成稿。 */
  openCrossChecklist?: OpenCrossChecklistEntry[];
}): string {
  const period = (opts.period || "").trim() || "本周";
  const n = Math.max(0, Number(opts.sourceCount) || 0);
  const sourceBlock = formatOpenCrossSourceMaterialsBlock(opts.openCrossChecklist);
  const hasSubmitters = openCrossChecklistHasSourceSubmitters(
    opts.openCrossChecklist,
  );
  const lines = [
    `请把当前会话中的部门周报聚合种子（周期 ${period}，约 ${n} 份已定稿素材）梳理润色成面向管理层的专业确认稿。`,
    DEPT_WEEKLY_CONFIRM_HANDOFF_HINT,
    "主线：以负责人（lead）周报事项为主线，合并成员同主题进展并去重；写团队成果，勿按人分块叙事。",
    "跨期硬合并：须汇总 lead+成员全部未结；禁止只留负责人三条而丢掉成员未结。",
    "【跨期负责人·由你判断】① 条目/正文已明确写出负责人 → 用该人；② 否则 → 该条素材的「来源提交人」即为负责人；③ 仅真正无来源提交人、正文也未写负责人时才写「待业务确认」。有来源提交人时禁止整表「待业务确认」。",
    "硬禁过程旁白进任一节（详规见 Skill 交接清单）：含「这是周报确认稿」「已按建议润色」「三节齐备」「补充说明：」「未提供异常项」「保持原表述」「自检」「待补」等。",
    "允许软主题行；禁止按人分块与日期·来源 ### 碎屑。周报跨期禁「本周内…」口吻，须先改下期表述。",
    "过滤基础事项：过基础日常操作下沉；异常/专项/内控等保留。标题用中文周次。勿编造。输出带 <!-- orientg:work_report_confirm --> 与标准四节；短定稿 CTA 仅四节外。本轮是写报润色，不是查阅往期。",
  ];
  if (sourceBlock) {
    lines.splice(
      4,
      0,
      `【跨期素材·按来源提交人标注·须归并写入「跨期/待办」】\n${sourceBlock}`,
    );
  }
  if (hasSubmitters) {
    lines.push(
      "上方已给出源提交人：请据此判定负责人；禁止无视来源提交人而整表「待业务确认」。",
    );
  }
  return lines.join("\n");
}

/** 部门周报过滤后，可选请 Hermes 再压一遍口径（正文在 body_md 上下文，勿贴长文进 user）。 */
export function buildDeptFilterHermesPolishPrompt(opts: {
  period: string;
  removedCount: number;
  afterBodyMd?: string;
}): string {
  const period = (opts.period || "").trim() || "本周";
  const n = Math.max(0, Number(opts.removedCount) || 0);
  return [
    `部门周报（${period}）已过滤下沉约 ${n} 条过基础财务日常事项。`,
    "请按当前会话 body_md（过滤后正文）梳理成面向管理层的确认稿：以负责人主线合并同主题；团队成果、风险与跨组依赖；勿按人分块；勿把日常流水写回进展；标题用中文周次；勿编造。本轮是写报润色，不是查阅往期。",
  ].join("\n");
}

export function formatDeptFilterCompareBubbles(opts: {
  message: string;
  removedItems: string[];
  beforeBodyMd: string;
  afterBodyMd: string;
}): { summary: string; beforeBubble: string; afterBubble: string } {
  const removed = (opts.removedItems || []).filter(Boolean);
  const summary = [
    opts.message || "已完成基础事项过滤。",
    removed.length
      ? `下沉示例：${removed.slice(0, 5).map((x) => `「${x.slice(0, 40)}」`).join("、")}${
          removed.length > 5 ? "…" : ""
        }`
      : "无需下沉条目。",
    "可打开对照查看过滤前/后；确认后可采用过滤稿并请我再润色。",
  ].join("\n");
  return {
    summary,
    beforeBubble: `【过滤前】\n\n${(opts.beforeBodyMd || "").trim() || "（空）"}`,
    afterBubble: `【过滤后】\n\n${(opts.afterBodyMd || "").trim() || "（空）"}`,
  };
}
