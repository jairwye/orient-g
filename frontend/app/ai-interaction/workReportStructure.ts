/**
 * 汇报助理：自然语言 → 标准结构 + 缺项/质量门 + 跨期三态（1.2.4.a A8/A10）。
 * Canonical 节与 Agent 追问序对齐 skill.finance.work_report.v1。
 * 不调用外网模型；静默不编造正文。
 */

export type WorkReportKind =
  | "personal_daily"
  | "personal_weekly"
  | "personal_monthly"
  | "dept_weekly"
  | "dept_monthly";

export const PERSONAL_REPORT_KINDS: WorkReportKind[] = [
  "personal_daily",
  "personal_weekly",
  "personal_monthly",
];

/** Orient-G 标准汇报节（body_md 二级标题，顺序固定；需协助为可选第五节）。 */
export const SECTION_HEADERS = ["本期进展", "问题与风险", "跨期/待办", "备注", "需协助"] as const;

export type CanonicalSectionId =
  | "period"
  | "progress"
  | "risk"
  | "cross"
  | "notes"
  | "asks";

/** 市场收敛后的 canonical schema：必填/可选 + Agent 追问序（首轮可一次抛齐必问项）。 */
export const CANONICAL_REPORT_SCHEMA: Array<{
  id: CanonicalSectionId;
  header?: (typeof SECTION_HEADERS)[number];
  required: boolean;
  allowExplicitNone: boolean;
  askOrder: number;
  askHint: string;
}> = [
  {
    id: "period",
    required: true,
    allowExplicitNone: false,
    askOrder: 1,
    askHint: "确认汇报周期（日 YYYY-MM-DD / 周 YYYY-Www / 月 YYYY-MM）",
  },
  {
    id: "progress",
    header: "本期进展",
    required: true,
    allowExplicitNone: false,
    askOrder: 2,
    askHint: "本期做成了什么？（≥1 条具体成果；禁止只写「无」）",
  },
  {
    id: "risk",
    header: "问题与风险",
    required: true,
    allowExplicitNone: true,
    askOrder: 3,
    askHint: "有何阻塞或风险？没有请明确说「无」；有则点名风险+影响",
  },
  {
    id: "cross",
    header: "跨期/待办",
    required: true,
    allowExplicitNone: false,
    askOrder: 4,
    askHint: "下期重点或未结处置？（禁止只写「无」）",
  },
  {
    id: "notes",
    header: "备注",
    required: false,
    allowExplicitNone: true,
    askOrder: 5,
    askHint: "可选：量化补充或决策备忘（可跳过）",
  },
  {
    id: "asks",
    header: "需协助",
    required: false,
    allowExplicitNone: true,
    askOrder: 6,
    askHint: "可选：需要谁协助？（可写「无」或跳过）",
  },
];

/** Agent 追问序：默认一次给出全部缺项/必问提示（首轮抛齐；调用方可收窄 limit）。 */
export function nextCanonicalAskHints(
  gaps: string[],
  limit = 6,
): string[] {
  if (gaps.length) return nextGapQuestions(gaps, limit);
  return CANONICAL_REPORT_SCHEMA.filter((s) => s.required)
    .sort((a, b) => a.askOrder - b.askOrder)
    .slice(0, Math.max(1, Math.min(6, limit)))
    .map((s) => s.askHint);
}

/** 将分节字段映射为编排器 body_md（Agent/工具组稿用；不强迫用户填表）。 */
export function composeCanonicalBodyMd(sections: {
  progress?: string;
  risk?: string;
  cross?: string;
  notes?: string;
  asks?: string;
  includeAsks?: boolean;
}): string {
  const orPending = (v: string | undefined) => {
    const t = (v || "").trim();
    return t || "（待补录）";
  };
  const parts = [
    `## ${SECTION_HEADERS[0]}`,
    orPending(sections.progress),
    "",
    `## ${SECTION_HEADERS[1]}`,
    orPending(sections.risk),
    "",
    `## ${SECTION_HEADERS[2]}`,
    orPending(sections.cross),
    "",
    `## ${SECTION_HEADERS[3]}`,
    orPending(sections.notes),
    "",
  ];
  const asks = (sections.asks || "").trim();
  if (sections.includeAsks || asks) {
    parts.push(`## ${SECTION_HEADERS[4]}`, asks || "无", "");
  }
  return parts.join("\n");
}

export type StructuredWorkReport = {
  report_kind: WorkReportKind;
  period: string;
  title: string;
  body_md: string;
  gaps: string[];
};

export type FinalizeChecklistItem = {
  key: "period" | "progress" | "risk" | "cross";
  label: string;
  ok: boolean;
  blocking: boolean;
  hint: string;
};

export type CrossPeriodDisposition = "still_blocked" | "resolved" | "changed";

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function defaultPeriod(kind: WorkReportKind): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  if (kind === "personal_daily") return todayIsoDate();
  if (kind === "personal_monthly" || kind === "dept_monthly") return `${y}-${m}`;
  const iso = getIsoWeekLabel(d);
  return iso;
}

export function getIsoWeekLabel(d: Date = new Date()): string {
  // ISO week: Thursday-based
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/** 内部 period → 中文展示（周：ISO 周一所在月的「第×周」）。 */
export function formatPeriodZh(period: string): string {
  const raw = (period || "").trim();
  if (!raw) return "";
  const wm = raw.match(/^(\d{4})-W(\d{1,2})$/i);
  if (wm) {
    const y = Number(wm[1]);
    const w = Number(wm[2]);
    // ISO week Monday ≈ fromisocalendar(y, w, 1)
    const isoThu = new Date(Date.UTC(y, 0, 4));
    const isoThuDow = isoThu.getUTCDay() || 7;
    const week1Mon = new Date(isoThu);
    week1Mon.setUTCDate(isoThu.getUTCDate() - isoThuDow + 1);
    const mon = new Date(week1Mon);
    mon.setUTCDate(week1Mon.getUTCDate() + (w - 1) * 7);
    const year = mon.getUTCFullYear();
    const month = mon.getUTCMonth() + 1;
    const day = mon.getUTCDate();
    const wom = Math.floor((day - 1) / 7) + 1;
    return `${year}年${month}月第${wom}周`;
  }
  const dm = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dm) {
    return `${Number(dm[1])}年${Number(dm[2])}月${Number(dm[3])}日`;
  }
  const mm = raw.match(/^(\d{4})-(\d{2})$/);
  if (mm) {
    return `${Number(mm[1])}年${Number(mm[2])}月`;
  }
  return raw;
}

function kindTitlePrefix(kind: WorkReportKind): string {
  switch (kind) {
    case "personal_daily":
      return "个人日报";
    case "personal_weekly":
      return "个人周报";
    case "personal_monthly":
      return "个人月报";
    case "dept_weekly":
      return "部门周报";
    case "dept_monthly":
      return "部门月报";
    default:
      return "汇报";
  }
}

/** 草稿默认展示标题；period 内部仍可为 YYYY-Www。 */
export function defaultWorkReportTitle(
  kind: WorkReportKind | string,
  period: string,
  departmentId?: string | null,
): string {
  const zh = formatPeriodZh(period);
  const k = (kind || "").trim();
  if (k === "dept_weekly") {
    const dept = (departmentId || "").trim() || "部门";
    return zh ? `${dept}周报 · ${zh}` : `${dept}周报`;
  }
  if (k === "dept_monthly") {
    const dept = (departmentId || "").trim() || "部门";
    return zh ? `${dept}月报 · ${zh}` : `${dept}月报`;
  }
  const prefix = kindTitlePrefix(k as WorkReportKind);
  return zh ? `${prefix} · ${zh}` : prefix;
}

/** 洗掉 ISO 周次 / 「部门周报2026-W46草稿」类脏标题，回落中文默认展示名。 */
export function sanitizeWorkReportTitle(
  title: string,
  kind: WorkReportKind | string,
  period: string,
  departmentId?: string | null,
): string {
  const t = (title || "").trim();
  const fallback = defaultWorkReportTitle(kind, period, departmentId);
  if (!t) return fallback;
  // 中文邻接时 \b 不可靠（如 W46周报）
  if (/\d{4}-W\d{1,2}|W\d{1,2}/i.test(t)) return fallback;
  if (/^(?:个人|部门)?[日周月]报\d{4}(?:-W?\d{1,2})?草稿$/i.test(t)) return fallback;
  return t;
}

/** 仅以四/五节标准 ## 为边界；误升的 ## 软主题不得截断本节。 */
const SECTION_BOUNDARY_AHEAD =
  "(?=\\n##\\s*(?:本期进展|问题与风险|跨期\\/待办|备注|需协助)\\s*(?:\\n|$)|" +
  "\\n+(?:请确认|确认无误|可点[「\"']?定稿|请回复[「\"']?定稿|请点界面[「\"']?定稿)|$)";

export function extractSection(body: string, header: string): string {
  const re = new RegExp(
    `##\\s*${header.replace("/", "\\/")}\\s*\\n([\\s\\S]*?)${SECTION_BOUNDARY_AHEAD}`,
  );
  const m = (body || "").match(re);
  return (m?.[1] || "").trim();
}

function replaceSection(body: string, header: string, content: string): string {
  const re = new RegExp(
    `##\\s*${header.replace("/", "\\/")}\\s*\\n([\\s\\S]*?)${SECTION_BOUNDARY_AHEAD}`,
  );
  const next = (content || "").trim() || "（待补录）";
  if (re.test(body)) {
    return body.replace(re, `## ${header}\n${next}\n\n`);
  }
  return `${body.trim()}\n\n## ${header}\n${next}\n`;
}

function isEmptySection(section: string): boolean {
  const s = (section || "").trim();
  return !s || s === "（待补录）" || s === "-" || s === "—" || s === "…" || s === "...";
}

function isExplicitNone(section: string): boolean {
  const s = (section || "").trim();
  if (!s) return false;
  if (s === "无" || s === "无。" || s === "无风险" || s === "无待办" || s === "暂无") {
    return true;
  }
  const bare = s.replace(/[。.!！]/g, "").trim();
  return bare === "无" || bare === "无风险" || bare === "无待办" || bare === "暂无" || bare === "没有";
}

const PERIOD_RE: Partial<Record<WorkReportKind, RegExp>> = {
  personal_daily: /^\d{4}-\d{2}-\d{2}$/,
  personal_weekly: /^\d{4}-W\d{2}$/,
  dept_weekly: /^\d{4}-W\d{2}$/,
  personal_monthly: /^\d{4}-\d{2}$/,
  dept_monthly: /^\d{4}-\d{2}$/,
};

export function periodFormatOk(report_kind: WorkReportKind | string, period: string): boolean {
  const p = (period || "").trim();
  if (!p) return false;
  const re = PERIOD_RE[report_kind as WorkReportKind];
  if (!re) return true;
  return re.test(p);
}

const MAX_BULLET_CHARS = 120;

const SECTION_HEADER_SET = new Set<string>([...SECTION_HEADERS]);

/** 解析软主题行正文：##/###/#### 主题 / **主题** / 残缺 *主题**·**主题*（节名除外）。 */
export function extractSoftThemeContent(line: string): string | null {
  const t = (line || "").trim();
  if (!t) return null;
  // 含误升为 ## 的软主题；四节名由 isSoftThemeHeadingLine 排除
  const hx = t.match(/^#{2,4}\s+(.+)$/);
  if (hx) return (hx[1] || "").trim() || null;
  // 对称或残缺加粗（Hermes/展示层常见 *foo** / **foo*）
  const bold = t.match(/^\*{1,2}(.+?)\*{1,2}$/);
  if (bold && t.startsWith("*") && t.endsWith("*")) {
    const content = (bold[1] || "").trim();
    if (content && !content.startsWith(" ") && !content.includes("*")) {
      return content;
    }
  }
  return null;
}

/**
 * 软主题行：短主题分组（非 username、非日期·来源、非节名）。
 * 例：`### 退伙协议…` / `## 财务与资金计划`（误升） / `**主题**` / `*主题**`。
 */
export function isSoftThemeHeadingLine(line: string): boolean {
  const content = extractSoftThemeContent(line);
  if (!content || content.length > 48) return false;
  if (SECTION_HEADER_SET.has(content)) return false;
  if (/orientg/i.test(content)) return false;
  if (/\d{4}-\d{2}-\d{2}|\d{4}-W\d{1,2}|\b\d{4}\b/.test(content)) return false;
  if (/个人[日周月]报|部门[周月]报|成员周报|负责人周报|负责人日报|日报|周报|月报/.test(content)) {
    return false;
  }
  // username · period…
  if (
    /^[A-Za-z0-9_\u4e00-\u9fff.-]{2,64}\s*[·•\-–—]\s*(?:\d{4}|\d{1,2}-\d{1,2})/i.test(content)
  ) {
    return false;
  }
  return /[\u4e00-\u9fffA-Za-z]/.test(content);
}

/** 软主题 ##/### / 残缺加粗 → 对称 **主题**（保留分组，避免再变来源碎屑或与四节同级）。 */
export function demoteSoftThemeHeading(line: string): string {
  const t = (line || "").trim();
  if (!isSoftThemeHeadingLine(t)) return t;
  const content = extractSoftThemeContent(t) || "";
  return content ? `**${content}**` : t;
}

function _isSourceCrumbContent(content: string): boolean {
  const c = (content || "").trim();
  if (!c) return true;
  if (/^\d{4}$/.test(c)) return true;
  if (/^\d{1,2}-\d{1,2}$/.test(c)) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(c)) return true;
  if (/^\d{4}-W\d{1,2}$/i.test(c)) return true;
  if (/^\d{4}-\d{2}$/.test(c)) return true;
  if (
    /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}|\d{4}-W\d{1,2})\s*[·•\-–—]\s*.+/i.test(c) &&
    /个人[日周月]报|部门[周月]报|日报|周报|月报|成员周报|负责人周报/.test(c)
  ) {
    return true;
  }
  // 部门周报按人分块：`example_lead · 2026-W46 · 个人周报`
  if (
    /^[A-Za-z0-9_\u4e00-\u9fff.-]{2,64}\s*[·•\-–—]\s*(?:\d{4}-\d{2}-\d{2}|\d{4}-W\d{1,2}|\d{1,2}-\d{1,2})\s*[·•\-–—]\s*.+/i.test(
      c,
    ) &&
    /个人[日周月]报|部门[周月]报|日报|周报|月报|成员周报|负责人周报|负责人日报/.test(c)
  ) {
    return true;
  }
  if (/^个人[日周月]报\s*\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(c)) return true;
  if (/^部门[周月]报\s*\d{4}(?:-W?\d{1,2})?(?:\s*草稿)?$/i.test(c)) return true;
  if (/^(?:个人|部门)?[日周月]报\d{4}-W\d{1,2}\s*草稿$/i.test(c)) return true;
  if (/^(?:成员|负责人)周报(?:\s*\d{4}(?:-W?\d{1,2})?)?$/i.test(c)) return true;
  return false;
}

/** 合成种子/漏洗确认稿来源碎屑：日期·来源 ##/###、孤立日期、个人日报标签行。软主题与四节标题不剥。 */
export function isSynthSourceNoiseLine(line: string): boolean {
  const t = (line || "").trim();
  if (!t) return false;
  if (/^[-*•]\s*$/.test(t)) return true;
  const hx = t.match(/^#{2,4}\s+(.+)$/);
  if (hx) {
    const content = (hx[1] || "").trim();
    if (SECTION_HEADER_SET.has(content)) return false;
    if (isSoftThemeHeadingLine(t)) return false;
    return true;
  }
  const content = t.replace(/^[-*•]\s+/, "").trim();
  if (!content) return true;
  return _isSourceCrumbContent(content);
}

/** 短定稿 CTA（确认稿气泡末尾、四节之外可展示；不进 body_md 四节）。 */
export function isFinalizeCtaLine(line: string): boolean {
  const t = (line || "").trim();
  if (!t) return false;
  const content = t
    .replace(/^[-*•]\s+/, "")
    .trim()
    .replace(/^[（(「"'']+|[）)」"']+$/g, "")
    .trim();
  if (!content) return false;
  // 夹带重组/过滤等元话语 → 非纯 CTA
  if (
    /过滤对照|已下沉|基础事项|素材已按|按负责人主线|合并说明|重组说明|风格评估|各条均为结果导向|无需改写|确认稿外|不进四节|稿件已齐/.test(
      content,
    )
  ) {
    return false;
  }
  return /^(?:请确认[；;，,]?[^\n]{0,48}定稿[」"']?[。.]?(?:[，,]?\s*或(?:回复[「"']?定稿[」"']?|继续补充(?:修改)?)[。.]?)?|请点界面[「"']?定稿[」"']?[。.]?|可点[「"']?定稿[」"']?[。.]?(?:[，,]?\s*或继续补充(?:修改)?[。.]?)?|请回复[「"']?定稿[」"']?[。.]?)$/.test(
    content,
  );
}

/** 系统/智能体元话语、流程提示、风格评估——不得进入四节正文（含备注）。短定稿 CTA 白名单除外。 */
export function isMetaDiscourseLine(line: string): boolean {
  const t = (line || "").trim();
  if (!t) return false;
  const content = t
    .replace(/^[-*•]\s+/, "")
    .trim()
    .replace(/^[（(「"'']+|[）)」"']+$/g, "")
    .trim();
  if (!content) return false;
  // 纯短定稿 CTA：确认稿气泡可保留，不算元话语
  if (isFinalizeCtaLine(t)) return false;
  if (
    /过滤对照|已下沉日常基础事项|基础事项已下沉|已下沉基础事项|基础事项[^\n]{0,24}(?:已下沉|详见)|素材已按|按负责人主线合并|合并说明|重组说明|风格评估|各条均为结果导向|无需改写|确认稿外|不进四节|同周期已定稿|仍为草稿/.test(
      content,
    )
  ) {
    return true;
  }
  // 「补充说明：未提供…保持原表述」等缺数过程旁白（确认稿任意节硬禁）
  if (/补充说明[：:]|未提供异常项|保持原表述/.test(content)) {
    return true;
  }
  // 质量自检 / 缺数量化旁白（确认稿四节硬禁；空节占位「（待补录）」除外）
  if (
    /^(?:自检[：:]|待补量化|待补充(?:[：:]|$)|待补(?!录))/.test(content) ||
    /不影响定稿|可后续补充|缺量化[，,]?请补数/.test(content)
  ) {
    return true;
  }
  // 润色操作回执 / 齐备过程旁白（任意节硬禁；勿误伤业务「文档齐备」）
  if (
    // 勿用裸「按建议润色整份」：会误伤「可回复『按建议润色整份』」操作指引/载入提示
    /已按建议润色|润色要点|三节齐备|四节齐备|无备注节|备注节已删除|已从跨期节删除|已从备注节删除|未写入自检|未写入待补|确认稿如下|定稿前可补充|不补充也可定稿|补充后稿子更实|这是(?:周|月|日)?报确认稿|这是确认稿/.test(
      content,
    )
  ) {
    return true;
  }
  // 夹带定稿 CTA 的过程自述（纯短 CTA 已白名单；混合旁白进 body 须剥）
  if (
    /可(?:直接)?点[「"']?定稿|请确认后点击[「"']?定稿|请点界面[「"']?定稿|请回复[「"']?定稿/.test(
      content,
    )
  ) {
    return true;
  }
  if (/^(?:稿件已齐[，,]?[^\n]{0,40}|已按[^\n]{0,20}合并[^\n]{0,40})$/.test(content)) {
    return true;
  }
  // 同周期旁白被 list-glue 拆坏后的日期碎屑行（如 `- 10、11` / `- 11）。…`）
  if (/^(?:\d{1,2}[、,]\d{1,2}|[）)].{0,8}仍为草稿)/.test(content)) {
    return true;
  }
  return false;
}

/**
 * 剥气泡旁白整块：「同周期已定稿…仍为草稿/可点定稿」。
 * 只用于 body_md / save_draft；气泡展示可另保留。
 */
export function stripSamePeriodBubbleMeta(text: string): string {
  let t = (text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!t) return "";
  t = t.replace(
    /\n*同周期已定稿[：:][\s\S]*?(?:仍为草稿[^\n]*|可点[「"']?定稿[^\n]*)/g,
    "",
  );
  t = t.replace(/\n{3,}/g, "\n\n").trim();
  return t;
}

const WEEKLY_INTRA_OPEN_TODO_RE =
  /本周(?:[一二三四五六日天]|内|末|底)(?:\s*[（(][^）)]{0,24}[）)])?\s*前?|本周内(?:邀约|完成|签署|跟进|推进|关闭|处理|提交|交付)/;
const MONTHLY_INTRA_OPEN_TODO_RE =
  /本月(?:内|底|末|[0-9]{1,2}\s*日)(?:\s*[（(][^）)]{0,24}[）)])?\s*前?|本月内(?:完成|跟进|推进|关闭|处理|提交|交付)/;

/** 周/月报跨期是否以「本期内仍待完成」口吻写当期未结。 */
export function crossHasIntraPeriodOpenTodos(
  cross: string,
  report_kind?: WorkReportKind | string,
): boolean {
  const kind = (report_kind || "").trim();
  const text = (cross || "").trim();
  if (!text) return false;
  const pat =
    kind === "personal_weekly" || kind === "dept_weekly"
      ? WEEKLY_INTRA_OPEN_TODO_RE
      : kind === "personal_monthly" || kind === "dept_monthly"
        ? MONTHLY_INTRA_OPEN_TODO_RE
        : null;
  if (!pat) return false;
  for (const ln of text.split("\n")) {
    const content = ln.trim().replace(/^[-*•]\s+/, "").trim();
    if (!content || !pat.test(content)) continue;
    if (/已结|已完成|已关闭|已解决|本周已|本月已|已落实/.test(content)) continue;
    return true;
  }
  return false;
}

/** 定稿前本地规范化（与编排器 polish_work_report_body 对齐）。 */
export function polishWorkReportBody(body_md: string, maxBulletChars = MAX_BULLET_CHARS): string {
  let text = scrubCarryoverFromProgressBody(
    stripSamePeriodBubbleMeta(body_md || ""),
  );
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) return text;

  text = text
    .split("\n")
    .filter(
      (line) =>
        !/(?:doc_chunk|evidence_pack|\bdoc_id\b|citations?|基于证据约束|引用证据)/i.test(
          line.trim(),
        ) &&
        !isSynthSourceNoiseLine(line) &&
        !isMetaDiscourseLine(line) &&
        !isFinalizeCtaLine(line),
    )
    .map((line) =>
      line
        .replace(
          /\s*\[(?:doc_chunk|evidence_pack|doc_id|document|source|chunk_id)[^\]]*\]\s*/gi,
          " ",
        )
        .replace(/[ \t]{2,}/g, " ")
        .replace(/\s+$/g, ""),
    )
    .join("\n");
  text = text.replace(/\n{3,}/g, "\n\n").trim() + "\n";

  const fillerRe = /^(?:简单说一下|大概就是|总之|嗯+|啊+|那个|就是说|补充一下)[：:\s]*/;
  const polishSec = (sec: string): string => {
    const lines: string[] = [];
    let prev = "";
    for (const ln of sec.split("\n")) {
      const cur = ln.trim().replace(fillerRe, "");
      if (
        !cur ||
        isSynthSourceNoiseLine(cur) ||
        isMetaDiscourseLine(cur) ||
        isFinalizeCtaLine(cur)
      ) {
        continue;
      }
      if (isSoftThemeHeadingLine(cur)) {
        const theme = demoteSoftThemeHeading(cur);
        if (theme === prev) continue;
        prev = theme;
        lines.push(theme);
        continue;
      }
      // 须空白分隔，避免 **主题** 被吃掉一颗 *
      const m = cur.match(/^[-*•]\s+(.+)$/);
      let content = (m ? m[1] : cur).replace(/\s+/g, " ").trim();
      if (
        !content ||
        isSynthSourceNoiseLine(content) ||
        isMetaDiscourseLine(content) ||
        isFinalizeCtaLine(content)
      ) {
        continue;
      }
      if (content.length > maxBulletChars) {
        content = content.slice(0, maxBulletChars - 1).replace(/\s+$/g, "") + "…";
      }
      if (content === prev) continue;
      prev = content;
      lines.push(m ? `- ${content}` : content);
    }
    if (lines.length > 1 && lines.every((x) => isExplicitNone(x.replace(/^[-]\s*/, "")))) {
      return "无";
    }
    return lines.join("\n").trim();
  };

  const headers = [...SECTION_HEADERS];
  const present = headers.filter((h) => new RegExp(`##\\s*${h.replace("/", "\\/")}\\s*\\n`).test(text));
  if (!present.length) return text;

  const parts: string[] = [];
  for (const h of present) {
    const raw = extractSection(text, h);
    const polished = polishSec(raw);
    if (h === "需协助" && !polished) continue;
    // 备注可选：剥元话语后空/仅「（待补录）」→「无」，勿留未完成旁白感
    const notesEmpty =
      h === "备注" && (!polished || polished === "（待补录）" || polished === "待补录");
    const emptyPlaceholder = h === "备注" ? "无" : "（待补录）";
    parts.push(`## ${h}`, notesEmpty ? "无" : polished || emptyPlaceholder, "");
  }
  return scrubCarryoverFromProgressBody(
    parts.join("\n").replace(/\s+$/g, "") + "\n",
  );
}

/** 将用户自然语言整理进标准四段；空段保留标题供补录，不编造内容。 */
export function structureWorkReportNl(input: {
  report_kind: WorkReportKind;
  period?: string;
  nl: string;
  title?: string;
}): StructuredWorkReport {
  const kind = input.report_kind;
  const period = (input.period || "").trim() || defaultPeriod(kind);
  const nl = (input.nl || "").trim();
  const title = sanitizeWorkReportTitle(input.title || "", kind, period);

  const progress = nl;
  const body_md = [
    `## ${SECTION_HEADERS[0]}`,
    progress || "（待补录）",
    "",
    `## ${SECTION_HEADERS[1]}`,
    "（待补录）",
    "",
    `## ${SECTION_HEADERS[2]}`,
    "（待补录）",
    "",
    `## ${SECTION_HEADERS[3]}`,
    "（待补录）",
    "",
  ].join("\n");

  const gaps = detectWorkReportGaps({ report_kind: kind, period, body_md, nl });
  return { report_kind: kind, period, title, body_md, gaps };
}

export function detectWorkReportGaps(input: {
  report_kind: WorkReportKind;
  period: string;
  body_md: string;
  nl?: string;
}): string[] {
  const gaps: string[] = [];
  const period = (input.period || "").trim();
  const body = input.body_md || "";
  const nl = (input.nl || "").trim();

  if (!period) gaps.push("请填写汇报周期（period）");
  if (!nl && /（待补录）/.test(body)) {
    const progress = extractSection(body, "本期进展");
    if (isEmptySection(progress)) {
      gaps.push("请用自然语言补录「本期进展」要点");
    }
  }

  for (const h of SECTION_HEADERS) {
    const section = extractSection(body, h);
    if (isEmptySection(section)) {
      if (h === "本期进展") {
        if (!gaps.some((g) => g.includes("本期进展"))) {
          gaps.push("「本期进展」仍为空，请补充后再定稿");
        }
      } else if (h === "问题与风险") {
        gaps.push("「问题与风险」尚未填写（可写「无」）");
      } else if (h === "跨期/待办") {
        gaps.push("「跨期/待办」尚未填写（请写下期重点或未结处置）");
      }
    }
  }
  return gaps;
}

/** 定稿质量门（§1.3）：进展禁裸「无」；跨期禁纯「无」；风险可显式「无」。 */
export function buildFinalizeChecklist(input: {
  period: string;
  body_md: string;
  report_kind?: WorkReportKind | string;
}): FinalizeChecklistItem[] {
  const kind = (input.report_kind || "personal_daily") as WorkReportKind;
  const period = (input.period || "").trim();
  const progress = extractSection(input.body_md || "", "本期进展");
  const risk = extractSection(input.body_md || "", "问题与风险");
  const cross = extractSection(input.body_md || "", "跨期/待办");

  const periodOk = periodFormatOk(kind, period);
  const progressEmpty = isEmptySection(progress);
  const progressNone = isExplicitNone(progress);
  const progressOk = !progressEmpty && !progressNone;
  const riskFilled = !isEmptySection(risk);
  const crossEmpty = isEmptySection(cross);
  const crossNone = isExplicitNone(cross);
  const crossIntra = crossHasIntraPeriodOpenTodos(cross, kind);
  const crossOk = !crossEmpty && !crossNone && !crossIntra;

  return [
    {
      key: "period",
      label: "周期",
      ok: periodOk,
      blocking: true,
      hint: periodOk
        ? period
        : period
          ? "汇报周期格式不正确"
          : "请填写汇报周期",
    },
    {
      key: "progress",
      label: "本期进展",
      ok: progressOk,
      blocking: true,
      hint: progressEmpty
        ? "进展为空，硬拦定稿"
        : progressNone
          ? "进展不可仅为「无」"
          : "已填写",
    },
    {
      key: "risk",
      label: "问题与风险",
      ok: riskFilled,
      blocking: true,
      hint: riskFilled ? (isExplicitNone(risk) ? "已显式「无」" : "已填写") : "须填写或显式「无」",
    },
    {
      key: "cross",
      label: "跨期/待办",
      ok: crossOk,
      blocking: true,
      hint: crossEmpty
        ? "须填写下期重点或未结处置"
        : crossNone
          ? "跨期不可仅为「无」"
          : crossIntra
            ? kind === "personal_weekly" || kind === "dept_weekly"
              ? "跨期不可写本周内仍待完成；请改下期表述或说明本周已结"
              : "跨期不可写本期内仍待完成；请改下期表述或说明本期已结"
            : "已填写",
    },
  ];
}

export function blockingFinalizeReasons(input: {
  period: string;
  body_md: string;
  report_kind?: WorkReportKind | string;
}): string[] {
  return buildFinalizeChecklist(input)
    .filter((c) => c.blocking && !c.ok)
    .map((c) => c.hint);
}

/** 跨期三态 → 回写「跨期/待办」（可附备注）。 */
export function applyCrossPeriodDisposition(
  body_md: string,
  disposition: CrossPeriodDisposition,
  note?: string,
): string {
  const extra = (note || "").trim();
  let line: string;
  switch (disposition) {
    case "still_blocked":
      line = extra ? `仍阻塞：${extra}` : "仍阻塞（上期未结项本期未解除）";
      break;
    case "resolved":
      line = extra ? `已解决：${extra}` : "已解决";
      break;
    case "changed":
      line = extra ? `有变化：${extra}` : "有变化（详见进展）";
      break;
    default:
      line = extra || "（待补录）";
  }
  const prev = extractSection(body_md, "跨期/待办");
  const merged =
    !prev || isEmptySection(prev) || isExplicitNone(prev) ? line : `${prev}\n- ${line}`;
  return replaceSection(body_md || "", "跨期/待办", merged);
}

/** 将用户一句回复写入指定段落（缺项追问）。 */
export function applyGapReply(
  body_md: string,
  gapHint: string,
  reply: string,
): string {
  const text = (reply || "").trim();
  if (!text) return body_md;
  if (gapHint.includes("进展")) {
    const prev = extractSection(body_md, "本期进展");
    const combined = isEmptySection(prev) ? text : `${prev}\n${text}`;
    const { progress, cross } = splitProgressAndCarryover(combined);
    const out = replaceSection(body_md, "本期进展", progress || combined);
    if (cross) {
      const prevCross = extractSection(out, "跨期/待办");
      const mergedCross =
        !prevCross || isEmptySection(prevCross) || isExplicitNone(prevCross)
          ? cross
          : mergeCrossWithoutDup(prevCross, cross);
      out = replaceSection(out, "跨期/待办", mergedCross);
    }
    return scrubCarryoverFromProgressBody(out);
  }
  if (gapHint.includes("风险")) {
    return replaceSection(body_md, "问题与风险", text);
  }
  if (gapHint.includes("跨期") || gapHint.includes("待办")) {
    const prevCross = extractSection(body_md, "跨期/待办");
    // 编号多答时：进展拆出的「再约…」须与显式跨期项 UNION；「无」不得冲掉已有未结
    if (isExplicitNone(text) || isTrivialNoneReply(text)) {
      if (prevCross && sectionHasRealContent(prevCross) && !isExplicitNone(prevCross)) {
        return body_md;
      }
      return replaceSection(body_md, "跨期/待办", text);
    }
    const merged =
      !prevCross || isEmptySection(prevCross) || isExplicitNone(prevCross)
        ? text
        : mergeCrossWithoutDup(prevCross, text);
    return replaceSection(body_md, "跨期/待办", merged);
  }
  if (gapHint.includes("需协助") || gapHint.includes("协助")) {
    return replaceSection(body_md, "需协助", text);
  }
  if (gapHint.includes("周期") || gapHint.includes("period")) {
    return body_md;
  }
  // 默认写入备注
  const prev = extractSection(body_md, "备注");
  const next = isEmptySection(prev) ? text : `${prev}\n${text}`;
  return replaceSection(body_md, "备注", next);
}

/** 用户短答「无 / 没有」等（只应写入当前所问节）。 */
export function isTrivialNoneReply(text: string): boolean {
  const t = (text || "").trim();
  return /^(无|没有|无。|暂无|没有了|无风险|无待办|没事)([。.!！]?)$/.test(t);
}

/**
 * 跨期三态意图（窄匹配）。禁止用「完成」等进展常用词误触发。
 */
export function detectCrossPeriodDisposition(text: string): CrossPeriodDisposition | null {
  const t = (text || "").trim();
  if (!t) return null;
  if (/仍阻塞|还在阻塞|尚未解决|仍未解决|仍未结|还没结清/.test(t)) return "still_blocked";
  if (
    /^(已解决|已关闭|跨期已解决|待办已解决|已结清)([。.!！]?)$/.test(t) ||
    /(?:跨期|待办).{0,12}(?:已解决|已关闭|已结清)/.test(t) ||
    /(?:已解决|已关闭|已结清).{0,12}(?:跨期|待办)/.test(t)
  ) {
    return "resolved";
  }
  if (/有变化|情况有变|处置有变|状态有变/.test(t)) return "changed";
  return null;
}

/**
 * 后续/待办起句标记（不含「后续优化了…」类已完成叙述）。
 * 含口语「后需要 / 后再约」（无「续」）与「后续需…」。
 */
const CARRYOVER_MARKER =
  /(?:后(?:续)?还?(?:需要|需)|后续要|后续[:：]|后再约|后还要|还需要约|还需约|还需再|待(?:办|再约|约)[:：]?|未结[:：]|下期重点|下周重点|明日重点)/;

/**
 * 进展叙述里拆出「已完成」与「后续/待办」（同句混写时）。
 * 支持逗号/句号/分号/换行/连字符（签署-后续还需…）及无标点紧贴（签署完成后续还需…）。
 */
export function splitProgressAndCarryover(text: string): {
  progress: string;
  cross: string;
} {
  const raw = (text || "").trim();
  if (!raw) return { progress: "", cross: "" };

  const markerRe = new RegExp(
    `(?:^|[\\n；;。]|[，,]\\s*|[-—–/｜|]\\s*)(${CARRYOVER_MARKER.source})`,
  );
  const m = raw.match(markerRe);
  let cut: number | undefined = m?.index;
  if (cut !== undefined && m) {
    const afterPunct = raw.slice(cut).match(/^[\n；;。，,\-—–/｜|]\s*/);
    if (afterPunct) cut += afterPunct[0].length;
  } else {
    // 无标点：完成/签署 等词后紧贴「后续还需…」
    const loose = raw.match(
      new RegExp(
        `(.+?(?:完成|签署|办结|落地|提交|对齐|确认))\\s*(${CARRYOVER_MARKER.source}.*)$`,
      ),
    );
    if (loose) {
      const progress = loose[1].replace(/[，,；;。.\s\-—–/｜|]+$/, "").trim();
      const cross = loose[2].trim();
      if (progress && cross) return peelCompletedClausesFromCarryover(progress, cross);
    }
    return { progress: raw, cross: "" };
  }

  const progressHead = raw.slice(0, cut).replace(/[，,；;。.\s\-—–/｜|]+$/, "").trim();
  const crossRaw = raw.slice(cut).trim();
  if (!progressHead && crossRaw) {
    return peelCompletedClausesFromCarryover("", crossRaw);
  }
  if (!crossRaw) return { progress: raw, cross: "" };
  return peelCompletedClausesFromCarryover(progressHead || raw, crossRaw);
}

/** 分号后的已完成从句留在进展，仅未来向从句进跨期。 */
const COMPLETED_CLAUSE_MARK =
  /(?:完成了|已完成|已收到|做了|办结了|提交了|落地了|签署了|分析了|汇析|写完|跑完|搞定了)/;

function isFutureCarryoverClause(clause: string): boolean {
  const s = (clause || "").trim();
  if (!s) return false;
  if (CARRYOVER_MARKER.test(s)) return true;
  return /^(?:后(?:续)?|下期|下周|明日|待办|未结|还要|还需|需要约|后再约)/.test(s);
}

function isCompletedProgressClause(clause: string): boolean {
  const s = (clause || "").trim();
  if (!s || isFutureCarryoverClause(s)) return false;
  return COMPLETED_CLAUSE_MARK.test(s);
}

function peelCompletedClausesFromCarryover(
  progressHead: string,
  crossRaw: string,
): { progress: string; cross: string } {
  const parts = crossRaw
    .split(/[；;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return { progress: progressHead, cross: crossRaw };
  }
  const crossParts: string[] = [];
  const extraProgress: string[] = [];
  for (const part of parts) {
    if (isCompletedProgressClause(part)) extraProgress.push(part);
    else crossParts.push(part);
  }
  if (!extraProgress.length) {
    return { progress: progressHead, cross: crossRaw };
  }
  const progress = [progressHead, ...extraProgress].filter(Boolean).join("；");
  const cross = crossParts.join("；");
  return { progress, cross };
}

function mergeCrossWithoutDup(prev: string, incoming: string): string {
  const a = (prev || "").trim();
  const b = (incoming || "").trim();
  if (!b) return a;
  if (!a || isEmptySection(a) || isExplicitNone(a)) return b;
  const norm = (s: string) => s.replace(/\s+/g, "").replace(/^[-*•]\s*/, "");
  if (norm(a).includes(norm(b)) || norm(b).includes(norm(a))) return a;
  return `${a}\n${b}`;
}

/**
 * 定稿/确认前清扫：本期进展不得残留「后续…」从句；拆出的内容并入跨期（去重）。
 */
export function scrubCarryoverFromProgressBody(body_md: string): string {
  const body = body_md || "";
  if (!body.trim()) return body;
  const progress = extractSection(body, "本期进展");
  if (!progress || isEmptySection(progress) || isExplicitNone(progress)) return body;

  const lines = progress.split("\n");
  const keep: string[] = [];
  const moved: string[] = [];
  for (const ln of lines) {
    const t = ln.trim();
    if (!t) continue;
    const bullet = t.match(/^[-*•]\s*(.+)$/);
    const content = bullet ? bullet[1].trim() : t;
    const { progress: p, cross: c } = splitProgressAndCarryover(content);
    if (c) {
      if (p) keep.push(bullet ? `- ${p}` : p);
      moved.push(c);
    } else if (
      CARRYOVER_MARKER.test(content) &&
      /后(?:续)?|下期|下周|明日|待办|未结|再约/.test(content)
    ) {
      // 整行都是后续口吻 → 迁出
      moved.push(content);
    } else {
      keep.push(t);
    }
  }

  if (!moved.length) return body;
  const out = replaceSection(
    body,
    "本期进展",
    keep.length ? keep.join("\n") : "（待补录）",
  );
  const prevCross = extractSection(out, "跨期/待办");
  let merged = prevCross || "";
  for (const c of moved) {
    merged = mergeCrossWithoutDup(merged, c);
  }
  return replaceSection(out, "跨期/待办", merged || "（待补录）");
}

const WORK_REPORT_CTA_LINE =
  /^(?:请回复编号|请回复[「"']?定稿|请确认|确认后出确认稿|确认无误|可点[「"']?定稿|或继续补充)/;

/** 规范节内多行进展/待办：全部拉成同级 `- `，避免首行散文 + 次行列表错位。 */
function alignCanonicalSectionBullets(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const headerMatch = lines[i]
      .trim()
      .match(/^#{1,4}\s*(本期进展|问题与风险|跨期\/待办|备注|需协助)\s*$/);
    if (!headerMatch) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    const header = `## ${headerMatch[1]}`;
    i += 1;
    const body: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (!t) {
        body.push("");
        i += 1;
        continue;
      }
      if (isFinalizeCtaLine(t) || WORK_REPORT_CTA_LINE.test(t)) break;
      // 误升 ## 软主题留在本节内；仅标准节名 / 非软主题标题才结束本节
      if (/^#{1,4}\s+/.test(t)) {
        if (isSoftThemeHeadingLine(t)) {
          body.push(lines[i]);
          i += 1;
          continue;
        }
        break;
      }
      body.push(lines[i]);
      i += 1;
    }
    const normalizedBody = body.map((ln) => {
      const t = ln.trim();
      if (!t) return "";
      if (isSoftThemeHeadingLine(t)) return demoteSoftThemeHeading(t);
      const m = t.match(/^[-*•]\s+(.+)$/);
      return m ? `- ${m[1].trim()}` : t;
    });
    const contentLines = normalizedBody.filter(Boolean);
    const multiOrAnyBullet =
      contentLines.length > 1 ||
      body.some((ln) => /^\s*[-*•]\s+/.test(ln) || /^[ \t]{2,}\S/.test(ln));
    out.push(header);
    if (
      multiOrAnyBullet &&
      contentLines.every((c) => {
        if (isSoftThemeHeadingLine(c)) return true;
        const bare = c.replace(/^[-]\s*/, "").trim();
        return !isExplicitNone(bare) && bare !== "（待补录）";
      })
    ) {
      for (const c of contentLines) {
        if (isSoftThemeHeadingLine(c)) {
          out.push(demoteSoftThemeHeading(c));
        } else {
          const bare = c.replace(/^[-]\s*/, "").trim();
          out.push(`- ${bare}`);
        }
      }
    } else if (contentLines.length === 1) {
      const only = contentLines[0];
      if (isSoftThemeHeadingLine(only)) {
        out.push(demoteSoftThemeHeading(only));
      } else {
        const wasBullet = body.some((ln) => /^\s*[-*•]\s+/.test(ln));
        const bare = only.replace(/^[-]\s*/, "").trim();
        out.push(wasBullet ? `- ${bare}` : bare);
      }
    } else {
      for (const ln of normalizedBody) {
        if (!ln) {
          out.push("");
          continue;
        }
        out.push(ln);
      }
    }
    out.push("");
  }
  return out.join("\n");
}

/**
 * 客户端展示规范化（非正文权威）：列表对齐、粘连 CTA 换行。
 * Hermes 仍拥有分节/追问/验收语义；此处只修 Markdown 呈现。
 */
export function normalizeWorkReportAssistantMarkdown(text: string): string {
  // 先拆 ##本期进展-正文 / ## 问题与风险无（与确认稿解析同源）；展示层再剥 marker
  let t = stripWorkReportConfirmMarker(normalizeHermesConfirmNoise(text || ""));
  if (!t.trim()) return "";

  // 进展/正文粘连操作引导：「…汇析请回复编号」/「无---请确认」→ 换行
  t = t.replace(
    /([\u4e00-\u9fffA-Za-z0-9」』”’）)])(?:-{2,}|—+)?(请回复编号|请回复[「"']?定稿|请确认后|请确认以上|请确认|确认后出确认稿|确认无误后请|可点[「"']?定稿)/g,
    "$1\n\n$2",
  );
  t = t.replace(
    /([^\n#\s])(请回复编号[，,]?)/g,
    "$1\n\n$2",
  );
  t = t.replace(/(-{2,}|—+)(?=请确认|请回复)/g, "\n\n");

  const outLines: string[] = [];
  for (const rawLine of t.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      outLines.push("");
      continue;
    }

    const headerMatch = trimmed.match(
      /^#{1,4}\s*(本期进展|问题与风险|跨期\/待办|备注|需协助)\s*$/,
    );
    if (headerMatch) {
      outLines.push(`## ${headerMatch[1]}`);
      continue;
    }
    // 软主题须先于通用标题透传：误升 ## / ### 主题 → **主题**，避免与四节同级
    if (isSoftThemeHeadingLine(trimmed)) {
      outLines.push(demoteSoftThemeHeading(trimmed));
      continue;
    }
    // 元话语（重组说明/风格评估等）剥掉；短定稿 CTA 白名单保留在四节外
    if (isMetaDiscourseLine(trimmed)) {
      continue;
    }
    if (/^#{1,4}\s+/.test(trimmed)) {
      outLines.push(trimmed);
      continue;
    }
    if (isFinalizeCtaLine(trimmed) || WORK_REPORT_CTA_LINE.test(trimmed)) {
      outLines.push(trimmed);
      continue;
    }

    // 须空白分隔，避免 **主题** → *主题** 残缺
    const bullet = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bullet) {
      outLines.push(`- ${bullet[1].trim()}`);
      continue;
    }

    // 缩进正文行（常见：第二项无 `-` 却带前导空格）→ 与进展项同级 `- `
    if (/^[ \t]{2,}\S/.test(rawLine) && !trimmed.startsWith("|")) {
      outLines.push(`- ${trimmed}`);
      continue;
    }

    outLines.push(trimmed);
  }

  t = alignCanonicalSectionBullets(outLines.join("\n"));
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

/** 定稿前确认复述：用会话权威 body_md 生成干净 Markdown（不依赖 Hermes 粘连复述）。 */
export function formatWorkReportConfirmMarkdown(opts: {
  body_md: string;
  period?: string;
  report_kind?: WorkReportKind;
  title?: string;
}): string {
  const polished = polishWorkReportBody(opts.body_md || "");
  const kindLabel = opts.report_kind
    ? ({
        personal_daily: "个人日报",
        personal_weekly: "个人周报",
        personal_monthly: "个人月报",
        dept_weekly: "部门周报",
        dept_monthly: "部门月报",
      }[opts.report_kind] || "汇报")
    : "汇报";
  const head = [
    "稿件已齐，请确认后定稿：",
    "",
    opts.title?.trim() ? `**标题**：${opts.title.trim()}` : null,
    opts.period?.trim() ? `**周期**：${opts.period.trim()}（${kindLabel}）` : `**类型**：${kindLabel}`,
    "",
  ]
    .filter((x) => x !== null)
    .join("\n");
  return normalizeWorkReportAssistantMarkdown(
    `${head}${polished.trim()}\n\n可点「定稿」，或继续补充修改。`,
  );
}

type SectionHeader = (typeof SECTION_HEADERS)[number];

function sectionFromAskFragment(frag: string): SectionHeader | null {
  const q = frag || "";
  // 开场「先说进展；一并问齐风险/跨期/需协助」须优先判进展，避免被后文节名抢匹配
  if (
    /做成了什么|完成了什么|本期做|做成啥|说说本期|先说[^。.!！\n]{0,12}进展|本期进展/.test(
      q,
    )
  ) {
    return "本期进展";
  }
  if (/需协助|谁帮忙|需要谁|需要[^。.!！\n]{0,12}协助/.test(q)) return "需协助";
  if (/备注|补充数字|决策备忘/.test(q)) return "备注";
  if (/问题与风险|阻塞|风险/.test(q)) return "问题与风险";
  if (/跨期|待办|下期重点|下周重点|明日重点/.test(q)) return "跨期/待办";
  if (/进展/.test(q)) return "本期进展";
  return null;
}

/** 解析用户「1. … 2. …」分项答复。 */
export function parseNumberedUserParts(text: string): string[] {
  const t = (text || "").trim();
  if (!t) return [];
  const inline = [...t.matchAll(/(\d+)[\.、．]\s*([^]*?)(?=\s*\d+[\.、．]\s*|$)/g)];
  if (inline.length >= 2) {
    return inline.map((x) => x[2].replace(/\s+/g, " ").trim()).filter(Boolean);
  }
  return [];
}

/**
 * 若助理用编号追问多节、用户也用编号答复，按序映射到各节。
 */
export function mapNumberedAnswersToSections(
  userText: string,
  assistantAsk: string,
): Partial<Record<SectionHeader, string>> | null {
  const answers = parseNumberedUserParts(userText);
  if (answers.length < 2) return null;
  const ask = assistantAsk || "";
  const askParts = [...ask.matchAll(/(\d+)[\.、．]\s*([^\d]+?)(?=\s*\d+[\.、．]|$)/g)].map((x) =>
    x[2].trim(),
  );
  const mapped: Partial<Record<SectionHeader, string>> = {};
  if (askParts.length >= 2) {
    const n = Math.min(answers.length, askParts.length);
    for (let i = 0; i < n; i++) {
      const sec = sectionFromAskFragment(askParts[i]);
      if (!sec) continue;
      const prev = mapped[sec];
      mapped[sec] = prev ? `${prev}\n${answers[i]}` : answers[i];
    }
    if (Object.keys(mapped).length >= 1) return mapped;
  }
  // 启发式：用户一次用编号答满多节（常见 进展×N + 风险「无」+ 跨期）
  if (answers.length >= 3 && answers.some((a) => isTrivialNoneReply(a))) {
    const noneIdx = answers.findIndex((a) => isTrivialNoneReply(a));
    if (noneIdx <= 0) return null;
    const progressParts = answers.slice(0, noneIdx);
    mapped["本期进展"] = progressParts.join("\n");
    mapped["问题与风险"] = answers[noneIdx];
    if (answers[noneIdx + 1]) mapped["跨期/待办"] = answers[noneIdx + 1];
    if (answers[noneIdx + 2]) mapped["备注"] = answers[noneIdx + 2];
    return mapped;
  }
  return null;
}

/** 从上一轮助理追问推断目标节。 */
export function inferAskedSectionFromAssistant(
  text: string,
): (typeof SECTION_HEADERS)[number] | null {
  const t = text || "";
  // 去掉确认/回写前缀，避免「已更新跨期…可继续说进展」误判为跨期。
  const scrubbed = t
    .replace(/[^。.!！\n]*已记录[。.!！]?\s*/g, "")
    .replace(/[^。.!！\n]*已根据[^。.!！\n]{0,40}更新[^。.!！\n]{0,40}[。.!！]?\s*/g, "")
    .replace(/[^。.!！\n]*已(?:记入|写入|更新)[^。.!！\n]{0,40}[。.!！]?\s*/g, "")
    .trim();
  const base = scrubbed || t;
  // 取末句（追问通常在确认之后）；编号多问时用整段推断首个缺节
  const sentences = base
    .split(/[。.!！\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const preferAsk = [...sentences].reverse().find((s) =>
    /[？?]|做成了什么|有没有|请说|说说|补充|接下来|可继续|最后/.test(s),
  );
  const q = preferAsk || sentences[sentences.length - 1] || base;

  const fromQ = sectionFromAskFragment(q);
  if (fromQ) return fromQ;
  // 编号多问：按出现顺序取第一个可识别节
  const numbered = [...base.matchAll(/(\d+)[\.、．]\s*([^\d]+?)(?=\s*\d+[\.、．]|$)/g)];
  for (const nm of numbered) {
    const sec = sectionFromAskFragment(nm[2]);
    if (sec) return sec;
  }
  return sectionFromAskFragment(base);
}

function sectionHasRealContent(section: string): boolean {
  return !isEmptySection(section);
}

/**
 * 合并 Hermes/本地组稿：已有实填节不被「待补录 / 空」覆盖；
 * 「本期进展」一旦有实填，永不被「无」或其它检索稿覆盖（会话态权威）。
 */
export function mergeWorkReportBodyPreserve(
  currentBody: string,
  incomingBody: string,
): string {
  const cur = (currentBody || "").trim();
  const inc = (incomingBody || "").trim();
  if (!inc) return currentBody || "";
  if (!cur) {
    const progress = extractSection(inc, "本期进展");
    if (isExplicitNone(progress) || isEmptySection(progress)) {
      return replaceSection(inc, "本期进展", "（待补录）");
    }
    return inc;
  }
  let out = cur;
  for (const h of SECTION_HEADERS) {
    if (!new RegExp(`##\\s*${h.replace("/", "\\/")}`).test(inc)) continue;
    const prev = extractSection(out, h);
    const next = extractSection(inc, h);
    if (h === "本期进展") {
      if (sectionHasRealContent(prev)) continue;
      if (!sectionHasRealContent(next) || isExplicitNone(next)) continue;
      out = replaceSection(out, h, next);
      continue;
    }
    // 空/待补录不覆盖已有；「无」视为合法实填，可写入空节或更新
    if (!sectionHasRealContent(next)) continue;
    out = replaceSection(out, h, next);
  }
  return out;
}

/**
 * 将「进展 + 后续」混写答复拆入对应节；返回更新后的 body。
 */
export function applyProgressWithCarryoverSplit(
  body_md: string,
  userText: string,
): string {
  const { progress, cross } = splitProgressAndCarryover(userText);
  let out = body_md;
  if (progress) {
    // 直接写入进展（避免 applyGapReply 再对已拆片段二次拼接）
    const prev = extractSection(out, "本期进展");
    const next = isEmptySection(prev) ? progress : `${prev}\n${progress}`;
    out = replaceSection(out, "本期进展", next);
  }
  if (cross) {
    const prevCross = extractSection(out, "跨期/待办");
    const merged =
      !prevCross || isEmptySection(prevCross) || isExplicitNone(prevCross)
        ? cross
        : mergeCrossWithoutDup(prevCross, cross);
    out = replaceSection(out, "跨期/待办", merged);
  }
  return scrubCarryoverFromProgressBody(out);
}

/** UI 识别 Hermes 确认稿的结构化 marker。 */
export const HERMES_WORK_REPORT_CONFIRM_MARKER =
  "<!-- orientg:work_report_confirm -->";

export type HermesConfirmParseResult = {
  hasConfirmBlock: boolean;
  body_md: string | null;
  marker: boolean;
};

/** 打开残片：`<!` / `<!--` / `` `markdown<! `` 等（常单独成行）。 */
const CONFIRM_MARKER_OPEN_FRAG =
  /^(?:`+markdown\s*)?<\s*!\s*-{0,2}\s*$/i;
/** 关闭残片：`orientg:work_report_confirm -->`（可带前缀 `- -`）。 */
const CONFIRM_MARKER_CLOSE_FRAG =
  /^(?:-\s*){0,2}orientg:work_report_confirm\s*-{0,2}\s*>(.*)$/i;

/**
 * 把拆行/破损确认标记拼回单行 `<!-- orientg:work_report_confirm -->`。
 * 覆盖：`<!`+换行+`orientg:…-->`、`<!--` 拆行、fence `` `markdown<! ``、`- - orientg…`。
 */
function stitchWorkReportConfirmMarker(text: string): string {
  let t = (text || "").replace(/\r\n/g, "\n");
  // fence 开头整段吃掉 `<!` / `<!--`，勿只吃 `<` 留下孤立 `!`
  t = t.replace(/`+markdown\s*<!\s*-{0,2}/gi, "<!--");
  t = t.replace(/`+markdown\s*</gi, "<!--");
  t = t.replace(
    /-\s*-\s*orientg:work_report_confirm\s*-->/gi,
    "orientg:work_report_confirm -->",
  );
  // 跨行优先：开残片（可粘在中文后）+ 空行 + 关残片 → 单行 marker
  t = t.replace(
    /(?:`+markdown\s*)?<\s*!\s*-{0,2}[ \t]*\n(?:[ \t]*\n)*(?:-\s*){0,2}orientg:work_report_confirm\s*-{0,2}\s*>/gi,
    `\n${HERMES_WORK_REPORT_CONFIRM_MARKER}\n`,
  );
  // 同行完整
  t = t.replace(
    /<\s*!\s*-{0,2}\s*orientg:work_report_confirm\s*-{0,2}\s*>/gi,
    HERMES_WORK_REPORT_CONFIRM_MARKER,
  );

  const lines = t.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    // 行尾开残片（「确认稿如下：<!」）
    const inlineOpen = trimmed.match(/^(.*?)(?:`+markdown\s*)?<\s*!\s*-{0,2}\s*$/i);
    if (inlineOpen && /<\s*!/.test(trimmed)) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j += 1;
      const next = (lines[j] || "").trim();
      const close = next.match(CONFIRM_MARKER_CLOSE_FRAG);
      if (close) {
        const head = (inlineOpen[1] || "").trim();
        if (head) out.push(head);
        out.push(HERMES_WORK_REPORT_CONFIRM_MARKER);
        const rest = (close[1] || "").trim();
        if (rest) out.push(rest);
        i = j;
        continue;
      }
      if (CONFIRM_MARKER_OPEN_FRAG.test(trimmed)) {
        // 孤立开残片整行丢弃
        continue;
      }
      // 有正文 + 未配对开残片：丢掉尾部 `<!…`
      if ((inlineOpen[1] || "").trim()) {
        out.push(inlineOpen[1].trimEnd());
        continue;
      }
    }
    if (CONFIRM_MARKER_OPEN_FRAG.test(trimmed)) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j += 1;
      const next = (lines[j] || "").trim();
      const close = next.match(CONFIRM_MARKER_CLOSE_FRAG);
      if (close) {
        out.push(HERMES_WORK_REPORT_CONFIRM_MARKER);
        const rest = (close[1] || "").trim();
        if (rest) out.push(rest);
        i = j;
        continue;
      }
      continue;
    }
    const closeOnly = trimmed.match(CONFIRM_MARKER_CLOSE_FRAG);
    if (closeOnly && /orientg:work_report_confirm/i.test(trimmed)) {
      const last = out[out.length - 1]?.trim();
      if (last !== HERMES_WORK_REPORT_CONFIRM_MARKER) {
        out.push(HERMES_WORK_REPORT_CONFIRM_MARKER);
      }
      const rest = (closeOnly[1] || "").trim();
      if (rest) out.push(rest);
      continue;
    }
    out.push(rawLine);
  }
  t = out.join("\n");
  t = t.replace(/`+(?=\s*请回复|\s*$)/g, "");
  return t;
}
/** 展示层剥确认标记（含残片），避免 MarkdownBubble 把 HTML 注释当正文。 */
export function stripWorkReportConfirmMarker(text: string): string {
  let t = (text || "").replace(/\r\n/g, "\n");
  t = t.replace(/\s*<!--\s*orientg:work_report_confirm\s*-->\s*/gi, "\n");
  t = t.replace(/^\s*<!\s*-{0,2}\s*$/gim, "");
  t = t.replace(/^\s*(?:-\s*){0,2}orientg:work_report_confirm\s*-{0,2}\s*>\s*/gim, "");
  t = t.replace(/`+markdown\s*<!\s*-{0,2}/gi, "");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 落库/会话存储前：拼回单行 marker + 节标题规范化（保留 marker 供 parse）。
 */
export function sanitizeHermesWorkReportReply(reply: string): string {
  return normalizeHermesConfirmNoise(reply || "");
}

/**
 * 从 Hermes 回复解析确认稿（权威 body）。
 * 优先 marker；否则要求至少「本期进展」+「问题与风险」+「跨期/待办」三节标题。
 * 追问散文（无完整三节）不当作确认稿。
 */
/** 修复 Hermes 常见粘连：`## 问题与风险无` / `##本期进展` / fence 破损 / 确认标记拆行。 */
export function normalizeHermesConfirmNoise(reply: string): string {
  let t = stitchWorkReportConfirmMarker(reply || "");
  // 裸节名 / 任意级 # 节名 → 标准 ##（仅整行；组内非规范小标题不动）
  for (const h of SECTION_HEADERS) {
    const esc = h.replace("/", "\\/");
    t = t.replace(
      new RegExp(
        `(^|\\n)[ \\t]*(?:#{1,6}\\s*|[-*•]\\s*)?${esc}[ \\t]*(?=\\n|$)`,
        "gm",
      ),
      `$1## ${h}`,
    );
  }
  // ##节名 + 同行正文（无/有内容）→ 拆行
  for (const h of SECTION_HEADERS) {
    const esc = h.replace("/", "\\/");
    t = t.replace(
      new RegExp(`##\\s*${esc}(?!\\n)([^\\n#]*)`, "g"),
      (_m, rest: string) => {
        const r = (rest || "").trim();
        return r ? `## ${h}\n${r}` : `## ${h}`;
      },
    );
  }
  return t;
}
export function parseHermesConfirmMarkdown(reply: string): HermesConfirmParseResult {
  const raw = normalizeHermesConfirmNoise(reply || "").trim();
  if (!raw) return { hasConfirmBlock: false, body_md: null, marker: false };

  const marker = raw.includes("orientg:work_report_confirm");
  // 中文标题后勿用 \b（JS 视汉字为非 word，边界会失败）
  const hasProgress = /##\s*本期进展(?:\s|$)/m.test(raw);
  const hasRisk = /##\s*问题与风险(?:\s|$)/m.test(raw);
  const hasCross = /##\s*跨期\/待办(?:\s|$)/m.test(raw);
  const hasConfirmBlock = marker || (hasProgress && hasRisk && hasCross);
  if (!hasConfirmBlock || !hasProgress) {
    return { hasConfirmBlock: false, body_md: null, marker };
  }

  const start = raw.search(/##\s*本期进展(?:\s|$)/m);
  if (start < 0) return { hasConfirmBlock: false, body_md: null, marker };

  let chunk = raw.slice(start);
  // 去掉确认稿后的引导句 / 同周期旁白（非 ## 节；不得进 body_md）
  chunk = chunk.replace(
    /\n+(?:请确认|确认无误|可点[「"]?定稿|或回复[「"]?定稿|同周期已定稿|这份.{0,24}仍为草稿)[\s\S]*$/i,
    "\n",
  );
  chunk = stripSamePeriodBubbleMeta(chunk);

  const parts: string[] = [];
  for (const h of SECTION_HEADERS) {
    if (!new RegExp(`##\\s*${h.replace("/", "\\/")}(?:\\s|$)`, "m").test(chunk)) continue;
    const content = extractSection(chunk, h);
    if (content === "" && h !== "备注" && h !== "需协助") {
      // 标题在但内容空：仍保留标题，便于质量门指出
      parts.push(`## ${h}`, "（待补录）", "");
    } else if (content !== "" || h === "备注" || h === "需协助") {
      if (content === "" && (h === "备注" || h === "需协助")) continue;
      parts.push(`## ${h}`, content || "（待补录）", "");
    }
  }
  if (!parts.length) return { hasConfirmBlock: false, body_md: null, marker };
  const body_md = parts.join("\n").trim() + "\n";
  return { hasConfirmBlock: true, body_md, marker };
}

/**
 * Hermes 确认稿优先；无确认块时 fallback 到 accumulate（启发式）。
 * 服务端 polish / quality_gate 仍为安全网，此处只组会话 draft。
 */
export function resolveWorkReportDraftFromHermes(opts: {
  report_kind: WorkReportKind;
  period?: string;
  currentBody: string;
  userText: string;
  assistantReply?: string;
  assistantAsk?: string;
  askedSection?: string | null;
}): string {
  const parsed = parseHermesConfirmMarkdown(opts.assistantReply || "");
  if (parsed.hasConfirmBlock && parsed.body_md) {
    // 安全网：确认稿落会话 draft 时剥合成来源碎屑（权威仍是 Hermes 事实要点）
    return polishWorkReportBody(scrubCarryoverFromProgressBody(parsed.body_md));
  }
  return accumulateWorkReportDraft(opts);
}

/**
 * 会话态草稿累积（fallback）：短答只写入所问节；全文稿则 preserve-merge。
 * Hermes 已产出确认稿时请用 resolveWorkReportDraftFromHermes，勿以此对抗 Hermes。
 */
export function accumulateWorkReportDraft(opts: {
  report_kind: WorkReportKind;
  period?: string;
  currentBody: string;
  userText: string;
  assistantReply?: string;
  assistantAsk?: string;
  askedSection?: string | null;
}): string {
  const kind = opts.report_kind;
  const period = (opts.period || "").trim() || defaultPeriod(kind);
  const user = (opts.userText || "").trim();
  let body = (opts.currentBody || "").trim();
  if (!body) {
    body = structureWorkReportNl({
      report_kind: kind,
      period,
      nl: "",
    }).body_md;
  }

  const askText = (opts.assistantAsk || "").trim();
  const numberedMap = mapNumberedAnswersToSections(user, askText);
  if (numberedMap) {
    let out = body;
    for (const h of SECTION_HEADERS) {
      const v = numberedMap[h];
      if (v === undefined) continue;
      if (h === "本期进展") {
        out = applyProgressWithCarryoverSplit(out, v);
      } else {
        out = applyGapReply(out, h, v);
      }
    }
    return scrubCarryoverFromProgressBody(out);
  }

  const asked = (opts.askedSection || "").trim();
  if (asked && user) {
    // 「无」或针对单节的答复：只改该节；进展混写后续则拆分
    if (isTrivialNoneReply(user) || user.length < 400) {
      if (asked.includes("进展")) {
        return applyProgressWithCarryoverSplit(body, user);
      }
      return scrubCarryoverFromProgressBody(applyGapReply(body, asked, user));
    }
  }

  const reply = (opts.assistantReply || "").trim();
  if (/##\s*本期进展/.test(reply)) {
    const merged = mergeWorkReportBodyPreserve(body, reply);
    // 若用户本轮有实质进展且进展仍空，再写入
    if (
      user &&
      !isTrivialNoneReply(user) &&
      isEmptySection(extractSection(merged, "本期进展"))
    ) {
      return applyProgressWithCarryoverSplit(merged, user);
    }
    return scrubCarryoverFromProgressBody(merged);
  }

  if (user && !isTrivialNoneReply(user) && isEmptySection(extractSection(body, "本期进展"))) {
    return applyProgressWithCarryoverSplit(body, user);
  }

  return scrubCarryoverFromProgressBody(body);
}

/** 取下一批缺项追问（默认一次抛齐，最多 6；禁止默认只吐 1 条）。 */
export function nextGapQuestions(gaps: string[], limit = 6): string[] {
  return (gaps || []).filter(Boolean).slice(0, Math.max(1, Math.min(6, limit)));
}

/** 跨期提醒：仅当当前时间所属周期已晚于该稿 period（周/月结束后；日报 period < 今日）。 */
export function isCrossPeriodHintEligible(
  reportKind: string | null | undefined,
  period: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const kind = (reportKind || "").trim();
  const per = (period || "").trim();
  if (!per) return false;

  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const today = `${y}-${m}-${d}`;
  const currentMonth = `${y}-${m}`;
  const currentWeek = getIsoWeekLabel(now);

  const weekRe = /^(\d{4})-W(\d{1,2})$/i;
  const dayRe = /^\d{4}-\d{2}-\d{2}$/;
  const monthRe = /^\d{4}-\d{2}$/;

  const weekAfter = (a: string, b: string): boolean => {
    const ma = a.match(weekRe);
    const mb = b.match(weekRe);
    if (!ma || !mb) return false;
    const ta: [number, number] = [Number(ma[1]), Number(ma[2])];
    const tb: [number, number] = [Number(mb[1]), Number(mb[2])];
    return ta[0] > tb[0] || (ta[0] === tb[0] && ta[1] > tb[1]);
  };

  if (kind === "personal_weekly" || kind === "dept_weekly" || (!kind && weekRe.test(per))) {
    if (!weekRe.test(per)) return false;
    return weekAfter(currentWeek, per);
  }
  if (kind === "personal_monthly" || kind === "dept_monthly" || (!kind && monthRe.test(per) && !dayRe.test(per))) {
    if (!monthRe.test(per) || dayRe.test(per)) return false;
    return per < currentMonth;
  }
  if (kind === "personal_daily" || (!kind && dayRe.test(per))) {
    if (!dayRe.test(per)) return false;
    return per < today;
  }
  if (weekRe.test(per)) return weekAfter(currentWeek, per);
  if (dayRe.test(per)) return per < today;
  if (monthRe.test(per)) return per < currentMonth;
  return false;
}

/** 跨期单条原始线索（拆 bullet 后）。 */
export type CrossPeriodOpenItem = {
  period: string;
  text: string;
  /** 显式事项主题（如已从【退伙协议】解析）；勿用报告标题充数。 */
  topic?: string;
};

/** 按事项归并后的跨期提醒条目。 */
export type MergedCrossPeriodMatter = {
  topic: string;
  latestPeriod: string;
  latestText: string;
  previousText?: string;
  previousPeriod?: string;
  displayLine: string;
};

const _CROSS_TEMPORAL_NOISE =
  /本周内|本周四前|本周五前|本周前|本期内|本月内|下周一前|下期|下周|明日|今天|今日|继续|跟进|推进|完成|待办|未结|重点/g;

const _TOPIC_NOISE_ONLY =
  /^(本周内?|本期内?|本月内?|下周|下期|明日|今天|今日|继续|跟进|推进|完成|待办|未结|重点|仍在)$/u;

function _isClosedCrossItem(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return true;
  // 「已结 / 不再跨期」类处置不再进入提醒
  if (/不再跨期|已结清|已关闭/.test(t)) return true;
  if (/已结[，,。]/.test(t) && !/仍|未结|继续|跟进中|待/.test(t)) return true;
  return false;
}

/** 拆跨期节/snippet 为单条事项（bullet / 分号 / 换行 / 「 - 」）。 */
export function splitCrossPeriodItemTexts(raw: string): string[] {
  const s = (raw || "").trim();
  if (!s) return [];
  const lines = s
    .split(/\n+/)
    .map((ln) => ln.replace(/^[-*•·]\s+/, "").replace(/^\d+[.)、]\s*/, "").trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const ln of lines) {
    const parts = ln
      .split(/[；;]+|\s+[-–—]\s+/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const p of parts) {
      if (isEmptySection(p) || isExplicitNone(p) || _isClosedCrossItem(p)) continue;
      out.push(p);
    }
  }
  return out;
}

/** 事项主题键：去时态/动作噪声后取稳定短标题，供相似聚类。 */
export function crossPeriodTopicKey(text: string): string {
  let t = (text || "").trim();
  t = t.replace(/^(明日重点|下期重点|下周重点|未结|跨期|待办)[：:]\s*/u, "");
  t = t.replace(/^上期第\d+项[（(]?/u, "");
  const bracket = t.match(/^[【\[]([^】\]]+)[】\]]\s*/u);
  if (bracket && !_TOPIC_NOISE_ONLY.test(bracket[1].trim())) return bracket[1].trim();
  t = t.replace(/^[【\[]([^】\]]+)[】\]]\s*/u, "");
  t = t.replace(/^(继续|跟进|推进)\s*/u, "");
  const labeled = t.match(/^(.{2,16}?)[：:]\s*/u);
  if (
    labeled &&
    !_TOPIC_NOISE_ONLY.test(labeled[1].trim()) &&
    !/[，,]|重点|下期|明日|本周|未结/.test(labeled[1])
  ) {
    return labeled[1].replace(/[的了吗呢啊]$/u, "").trim();
  }
  const cut = t.match(
    /^(.{2,20}?)(?=本周|下周|下期|明日|继续|跟进|推进|仍在|完成|待|须|需|联调|催办|未结|，|,|；|;)/u,
  );
  if (cut) {
    const cand = cut[1].replace(/[的了吗呢啊]$/u, "").trim();
    if (cand && !_TOPIC_NOISE_ONLY.test(cand)) return cand;
  }
  const stripped = t.replace(_CROSS_TEMPORAL_NOISE, "").replace(/\s+/g, "").trim();
  if (stripped.length >= 2 && !_TOPIC_NOISE_ONLY.test(stripped.slice(0, 12))) {
    return stripped.slice(0, 12);
  }
  return t.replace(/\s+/g, "").slice(0, 12);
}

function _periodSortKey(period: string): string {
  const p = (period || "").trim();
  const wm = p.match(/^(\d{4})-W(\d{1,2})$/i);
  if (wm) return `${wm[1]}-W${String(wm[2]).padStart(2, "0")}`;
  return p;
}

function _topicsSimilar(a: string, b: string): boolean {
  const x = (a || "").replace(/\s+/g, "");
  const y = (b || "").replace(/\s+/g, "");
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))) return true;
  const shorter = x.length <= y.length ? x : y;
  const longer = x.length <= y.length ? y : x;
  if (shorter.length >= 4) {
    for (let i = 0; i <= shorter.length - 4; i++) {
      if (longer.includes(shorter.slice(i, i + 4))) return true;
    }
  }
  return false;
}

function _formatMergedDisplayLine(m: {
  topic: string;
  latestPeriod: string;
  latestText: string;
  previousText?: string;
  previousPeriod?: string;
}): string {
  const topic = m.topic || "未命名事项";
  let line = `【${topic}】最新（${m.latestPeriod}）：${m.latestText}`;
  if (m.previousText && m.previousText !== m.latestText) {
    const prevLabel = m.previousPeriod ? `（${m.previousPeriod}）` : "";
    line += `\n  较上期${prevLabel}：${m.previousText}`;
  }
  return line;
}

/**
 * 按事项归并跨期 open items：相似标题/主题聚类，取最近 period 表述为最新进度；
 * 若有演变附「较上期」。确定性规则，不依赖模型。
 */
export function mergeCrossPeriodOpenItems(
  items: CrossPeriodOpenItem[],
  opts?: { limit?: number },
): MergedCrossPeriodMatter[] {
  const limit = Math.max(1, Math.min(5, opts?.limit ?? 3));
  type Raw = { period: string; text: string; topic: string };
  const flat: Raw[] = [];
  for (const it of items || []) {
    const period = (it.period || "").trim();
    const explicitTopic = (it.topic || "").trim();
    const preferTopic =
      explicitTopic.length >= 2 &&
      explicitTopic.length <= 16 &&
      !explicitTopic.includes("·") &&
      !_TOPIC_NOISE_ONLY.test(explicitTopic);
    const parts = splitCrossPeriodItemTexts(it.text || "");
    for (const text of parts) {
      const topic =
        (preferTopic ? explicitTopic : "") ||
        crossPeriodTopicKey(text) ||
        text.slice(0, 8);
      flat.push({ period, text, topic });
    }
  }
  flat.sort((a, b) => {
    const ka = _periodSortKey(a.period);
    const kb = _periodSortKey(b.period);
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    // 同 period：明日/下期重点短句靠前，实质进展靠后作「最新」
    const score = (t: string) =>
      /^(明日重点|下期重点|下周重点)/.test(t.trim()) ? 0 : Math.min(t.length, 200);
    return score(a.text) - score(b.text);
  });

  type Bucket = {
    topic: string;
    entries: Array<{ period: string; text: string }>;
  };
  const buckets: Bucket[] = [];
  for (const row of flat) {
    let hit = buckets.find((b) => _topicsSimilar(b.topic, row.topic));
    if (!hit) {
      hit = { topic: row.topic, entries: [] };
      buckets.push(hit);
    } else if (
      row.topic.length > hit.topic.length &&
      !/^上期第/.test(row.topic) &&
      !/[（(]/.test(row.topic)
    ) {
      // 偏好更具体主题（在职合伙人签署邀约 > 签署邀约）；避开元话语/残括号
      hit.topic = row.topic;
    }
    hit.entries.push({ period: row.period, text: row.text });
  }

  const merged: MergedCrossPeriodMatter[] = [];
  for (const b of buckets) {
    if (!b.entries.length) continue;
    const latest = b.entries[b.entries.length - 1];
    let previous: { period: string; text: string } | undefined;
    for (let i = b.entries.length - 2; i >= 0; i--) {
      if (b.entries[i].text !== latest.text) {
        previous = b.entries[i];
        break;
      }
    }
    const matter = {
      topic: b.topic,
      latestPeriod: latest.period,
      latestText: latest.text,
      previousText: previous?.text,
      previousPeriod: previous?.period,
      displayLine: "",
    };
    matter.displayLine = _formatMergedDisplayLine(matter);
    merged.push(matter);
  }

  merged.sort((a, b) => {
    const ka = _periodSortKey(a.latestPeriod);
    const kb = _periodSortKey(b.latestPeriod);
    if (ka > kb) return -1;
    if (ka < kb) return 1;
    return 0;
  });
  return merged.slice(0, limit);
}

/** 从「period · title：snippet」或已归并 displayLine 解析为 open items。 */
export function parseCrossPeriodHintStrings(hints: string[]): CrossPeriodOpenItem[] {
  const out: CrossPeriodOpenItem[] = [];
  for (const h of hints || []) {
    const raw = (h || "").trim();
    if (!raw) continue;
    const merged = raw.match(/^【([^】]+)】最新（([^）]+)）：([\s\S]+)$/u);
    if (merged) {
      const rest = merged[3].split(/\n\s*较上期/)[0].trim();
      out.push({ period: merged[2].trim(), text: rest, topic: merged[1].trim() });
      continue;
    }
    const m = raw.match(/^(.+?)：([\s\S]+)$/u);
    if (m) {
      const label = m[1].trim();
      const snippet = m[2].trim();
      const period =
        (label.match(/(\d{4}-\d{2}-\d{2}|\d{4}-W\d{1,2}|\d{4}-\d{2})/i) || [])[1] || "";
      out.push({ period, text: snippet });
    } else {
      out.push({ period: "", text: raw });
    }
  }
  return out;
}

/** 从历史稿中抽出「跨期/待办」非空线索（按事项归并，取最新进度）。仅纳入周期已结束的稿。 */
export function extractOpenCrossPeriodHints(
  reports: Array<{
    title?: string | null;
    status?: string | null;
    body_md?: string | null;
    period?: string | null;
    report_kind?: string | null;
  }>,
  opts?: { now?: Date; limit?: number },
): string[] {
  const now = opts?.now ?? new Date();
  const items: CrossPeriodOpenItem[] = [];
  for (const r of reports) {
    const st = (r.status || "").trim();
    if (st === "submitted") continue;
    if (!isCrossPeriodHintEligible(r.report_kind, r.period, now)) continue;
    const section = extractSection(r.body_md || "", "跨期/待办");
    if (isEmptySection(section) || isExplicitNone(section)) continue;
    const period = (r.period || "").trim();
    for (const text of splitCrossPeriodItemTexts(section)) {
      // 防截断：整条事项保留，不做 80 字硬切
      items.push({ period, text });
    }
  }
  return mergeCrossPeriodOpenItems(items, { limit: opts?.limit ?? 3 }).map((m) => m.displayLine);
}

/**
 * 上期未结 raw hints（可含多日、未按事项归并）——供 Hermes 跨期提醒作素材。
 * 不做主题归并；整条事项保留（防截断）。
 */
export function collectRawOpenCrossPeriodHintStrings(
  reports: Array<{
    title?: string | null;
    status?: string | null;
    body_md?: string | null;
    period?: string | null;
    report_kind?: string | null;
  }>,
  opts?: { now?: Date; limit?: number },
): string[] {
  const now = opts?.now ?? new Date();
  const limit = Math.max(1, Math.min(20, opts?.limit ?? 12));
  const out: string[] = [];
  for (const r of reports) {
    const st = (r.status || "").trim();
    if (st === "submitted") continue;
    if (!isCrossPeriodHintEligible(r.report_kind, r.period, now)) continue;
    const section = extractSection(r.body_md || "", "跨期/待办");
    if (isEmptySection(section) || isExplicitNone(section)) continue;
    const period = (r.period || "").trim();
    const title = (r.title || "").trim();
    const label = [period, title].filter(Boolean).join(" · ") || period || "未命名稿";
    for (const text of splitCrossPeriodItemTexts(section)) {
      out.push(`${label}：${text}`);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * 开写/首轮：把 open cross items 编成编号问项，便于 Hermes 并入 batch ask。
 * 优先按【事项】主题提问，避免按日重复两套。
 */
export function formatOpenCrossItemsAsNumberedAsks(hints: string[]): string {
  const raw = (hints || []).map((h) => (h || "").trim()).filter(Boolean);
  if (!raw.length) return "";
  const merged = mergeCrossPeriodOpenItems(parseCrossPeriodHintStrings(raw), { limit: 3 });
  const items = merged.length
    ? merged.map((m) => `【${m.topic}】`)
    : raw.slice(0, 3);
  return items
    .map((h, i) => `${i + 1}. ${h} —— 仍阻塞 / 已解决 / 有何变化？`)
    .join("\n");
}

/**
 * 跨期系统提醒文案：按事项归并后点名 1–3 条最新进度（明确 > 防刷屏）。
 * 开写/二次开写均用此格式，禁止仅「仍有未结…」空泛短句。
 * 附编号问项（按事项，不按日重复），便于并入首轮必问。
 */
export function formatCrossPeriodNagMessage(
  hints: string[],
  opts?: { mergeByMatter?: boolean },
): string {
  const raw = (hints || []).map((h) => (h || "").trim()).filter(Boolean);
  if (!raw.length) return "";
  const shouldMerge = opts?.mergeByMatter !== false;
  const merged = shouldMerge
    ? mergeCrossPeriodOpenItems(parseCrossPeriodHintStrings(raw), { limit: 3 })
    : [];
  const items = merged.length ? merged.map((m) => m.displayLine) : raw.slice(0, 3);
  if (!items.length) return "";
  const preview = items.map((h) => `· ${h.replace(/\n/g, "\n  ")}`).join("\n");
  const numbered = formatOpenCrossItemsAsNumberedAsks(
    merged.length ? merged.map((m) => m.displayLine) : items,
  );
  return [
    "跨期提醒：上期未结事项已按主题归并并点名最新进度。请在对话里逐条说明仍阻塞 / 已解决 / 有变化，或直接描述近况（我会据此写入「跨期/待办」）。",
    preview,
    "编号问项（可与风险等一并编号答复）：",
    numbered,
  ].join("\n");
}
