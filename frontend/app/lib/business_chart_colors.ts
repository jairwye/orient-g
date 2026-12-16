/**
 * 与经营数据展示页（BusinessDashboard）图表系列一致的颜色 token。
 * 其它页面（如知识库、Agent 顶栏）如需视觉对齐，请从这里引用，避免各处硬编码分叉。
 *
 * 流体字号/间距：见 `fluid_type.ts` + `styles/fluid_tokens.css`（`--og-text-*` / `--og-space-*`）。
 *
 * UI 变更流程：先更新 specs/ui/*.md → Read ~/.cursor/skills/frontend-design/SKILL.md
 *（Orient-G 约束节）→ 再改 frontend/（见 .cursor/rules/frontend-ui-design.mdc）。
 */
import { OG_FLUID_TEXT } from "./fluid_type";
import type { ResolvedTheme } from "./theme";

/** 深色图表系列（现网基线） */
export const BUSINESS_CHART_COLORS_DARK = {
  current: "#2563eb",
  previous: "#3f3f46",
  actual: "#22c55e",
  target: "#3f3f46",
  lastYear: "#52525b",
} as const;

/**
 * 浅色图表系列：主色仍为站点蓝；灰阶/绿略加深，避免白底上不可读。
 * previous/target 用更深 zinc，非紫系。
 */
export const BUSINESS_CHART_COLORS_LIGHT = {
  current: "#2563eb",
  previous: "#71717a",
  actual: "#16a34a",
  target: "#71717a",
  lastYear: "#52525b",
} as const;

type ChartColorKey = keyof typeof BUSINESS_CHART_COLORS_DARK;

let _chartTheme: ResolvedTheme = "dark";

/** 由 ThemeProvider 在切换外观时调用；图表读 getter 时随主题变 */
export function setResolvedChartTheme(theme: ResolvedTheme): void {
  _chartTheme = theme;
}

function chartColor(key: ChartColorKey): string {
  const pack =
    _chartTheme === "light"
      ? BUSINESS_CHART_COLORS_LIGHT
      : BUSINESS_CHART_COLORS_DARK;
  return pack[key];
}

/**
 * 与经营数据展示页图表系列一致的颜色 token（随 resolved 主题切换）。
 * 其它页面如需视觉对齐，请从这里引用，避免各处硬编码分叉。
 */
export const BUSINESS_CHART_COLORS = {
  get current() {
    return chartColor("current");
  },
  get previous() {
    return chartColor("previous");
  },
  get actual() {
    return chartColor("actual");
  },
  get target() {
    return chartColor("target");
  },
  get lastYear() {
    return chartColor("lastYear");
  },
};

/**
 * 涨跌 / 上下箭头语义色（全站唯一权威；勿与图表系列色混用）。
 * - up：站点蓝 = BUSINESS_CHART_COLORS.current
 * - down：竞品财报 MetricDeltaBadge / 原 deltaAccentColor("down") = #ef4444（Tailwind red-500）
 */
export const BUSINESS_TREND_COLORS = {
  up: BUSINESS_CHART_COLORS.current,
  down: "#ef4444",
  neutral: "#71717a",
} as const;

/**
 * 图表 chrome（轴字 / 轴线 / 网格 / 上年刻度 / Tooltip / Brush）：值为 CSS 变量引用，
 * 深浅色实际取值在 `styles/theme.css`（html.dark / html.light）。
 * 可直接用于 Recharts props 与 inline style；切换主题无需重渲染。
 * 新图表一律引用这里，勿再写 "#a1a1aa" / "#27272a" 等深色写死值。
 */
export const CHART_CHROME = {
  axisText: "var(--og-chart-axis-text)",
  axisLine: "var(--og-chart-axis-line)",
  grid: "var(--og-chart-grid)",
  axisLineSoft: "var(--og-chart-axis-line-soft)",
  gridSoft: "var(--og-chart-grid-soft)",
  sparkLine: "var(--og-chart-spark-line)",
  /** 上年同期短刻度 */
  prevTick: "var(--og-chart-prev-tick)",
  /** 全年平均虚线（站点蓝浅蓝版；深 #93c5fd / 浅 #60a5fa） */
  avgLine: "var(--og-chart-avg-line)",
  /**
   * KPI-B / 上年全年底层柱。与平均线同色相：深色 blue-300，浅色改 blue-400
   * （白底上 #93c5fd 过淡）。渐变用 color-mix，勿再拼 8 位 hex。
   */
  kpiSoft: "var(--og-chart-kpi-soft)",
  /** 横向条底轨（浅色 zinc-200） */
  track: "var(--og-chart-track)",
  tooltipBg: "var(--og-chart-tooltip-bg)",
  tooltipBorder: "var(--og-chart-tooltip-border)",
  tooltipText: "var(--og-chart-tooltip-text)",
  tooltipShadow: "var(--og-chart-tooltip-shadow)",
  brushStroke: "var(--og-brush-stroke)",
  brushFill: "var(--og-brush-fill)",
  brushTravellerFill: "var(--og-brush-traveller-fill)",
  brushTravellerStroke: "var(--og-brush-traveller-stroke)",
  brushSpark: "var(--og-brush-spark)",
} as const;

/**
 * 经营数据页图表「轴 / 网格」统一 props（基准 = MonthlyYoyChart）。
 * 用法：`<XAxis dataKey="name" {...BUSINESS_X_AXIS} />`、`<YAxis {...BUSINESS_Y_AXIS} />`、
 * `<CartesianGrid {...BUSINESS_GRID} />`；需微调时后置覆盖，如 `{...BUSINESS_Y_AXIS} width={34}`。
 * 仅限经营数据页；竞品财报 / 汇率页不使用（保持各自固定轴线与底色）。
 */
export const BUSINESS_AXIS_TICK_SIZE = 11;
export const BUSINESS_Y_AXIS_WIDTH = 56;

export const BUSINESS_X_AXIS = {
  tick: { fill: CHART_CHROME.axisText, fontSize: BUSINESS_AXIS_TICK_SIZE },
  axisLine: { stroke: CHART_CHROME.axisLine },
  tickLine: false,
} as const;

export const BUSINESS_Y_AXIS = {
  width: BUSINESS_Y_AXIS_WIDTH,
  tick: { fill: CHART_CHROME.axisText, fontSize: BUSINESS_AXIS_TICK_SIZE },
  axisLine: false,
  tickLine: false,
  tickMargin: 0,
} as const;

export const BUSINESS_GRID = {
  strokeDasharray: "3 3",
  stroke: CHART_CHROME.grid,
  vertical: false,
} as const;

/** Recharts <Tooltip contentStyle> 的主题版（深色值与历史写死值一致） */
export const CHART_TOOLTIP_CONTENT_STYLE = {
  background: CHART_CHROME.tooltipBg,
  border: `1px solid ${CHART_CHROME.tooltipBorder}`,
  borderRadius: 4,
  padding: "4px 8px",
  fontSize: 10,
  lineHeight: 1.625,
  color: CHART_CHROME.tooltipText,
  boxShadow: CHART_CHROME.tooltipShadow,
} as const;

/**
 * 经营数据页壳层 / 字号基线：对齐旧版 BusinessDashboard（v1.1.x）。
 * 卡片用 zinc 边框半透明底，标题用 zinc-300 medium（非 cyan 渐变套系）。
 */
/** 底框圆角 class：接 --og-radius-panel（= AI 主圆角框 / 设置面板） */
const PANEL_RADIUS = "rounded-[length:var(--og-radius-panel)]";
/** 浅色轻阴影挂载点（深色为 none；阴影值唯一来源 theme.css --og-panel-shadow） */
const PANEL_ELEV = "og-card-elev";

export const BUSINESS_PANEL = {
  card: `min-w-0 overflow-hidden ${PANEL_RADIUS} ${PANEL_ELEV} border border-zinc-800 bg-zinc-900/50`,
  cardPad: `min-w-0 overflow-hidden ${PANEL_RADIUS} ${PANEL_ELEV} border border-zinc-800 bg-zinc-900/50 p-[var(--og-space-4)]`,
  cardPadLg: `min-w-0 overflow-hidden ${PANEL_RADIUS} ${PANEL_ELEV} border border-zinc-800 bg-zinc-900/50 p-[var(--og-space-5)]`,
  nested: `min-w-0 overflow-hidden ${PANEL_RADIUS} border border-zinc-800 bg-zinc-950/50 p-[var(--og-space-4)]`,
  title: `${OG_FLUID_TEXT.body} font-medium text-zinc-300`,
  titleMuted: `${OG_FLUID_TEXT.body} font-medium text-zinc-400`,
  rule: "border-l-2 border-zinc-600 pl-2",
  ruleCol: "flex flex-col gap-3 border-l-2 border-zinc-600 pl-3",
  divider: "border-zinc-800",
  dividerStrong: "border-zinc-700",
  stickyBg: "bg-zinc-950",
  /** @deprecated 改用 BUSINESS_TAB；保留以免旧引用断裂 */
  tabActive: "border-zinc-700 bg-zinc-800 text-zinc-100",
  /** @deprecated 改用 BUSINESS_TAB */
  tabIdle: "border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:text-zinc-200",
  selectActive: "border-zinc-700 bg-zinc-800 text-zinc-100",
  accentDot: "bg-blue-600",
} as const;

/**
 * 经营数据模块页签：细线底轨（Underline rail）。
 * 运行时权威：`theme.css` 在 html.dark / html.light 上写入 --biz-tab-*。
 * 下列常量仅作文档/单测对照；组件勿再 style 内联 DARK，否则会盖掉浅色。
 */
export const BUSINESS_TAB_VARS_DARK = {
  "--biz-tab-rail": "#27272a" /* zinc-800 */,
  "--biz-tab-idle": "#71717a" /* zinc-500 */,
  "--biz-tab-hover": "#d4d4d8" /* zinc-300 */,
  "--biz-tab-active": "#f4f4f5" /* zinc-100 */,
  "--biz-tab-accent": "#2563eb" /* BUSINESS_CHART_COLORS.current */,
} as const;

export const BUSINESS_TAB_VARS_LIGHT = {
  "--biz-tab-rail": "#d4d4d8" /* zinc-300 */,
  "--biz-tab-idle": "#3f3f46" /* zinc-700：浅色未选可读 */,
  "--biz-tab-hover": "#18181b" /* zinc-900 */,
  "--biz-tab-active": "#09090b" /* zinc-950 */,
  "--biz-tab-accent": "#2563eb",
} as const;

export const BUSINESS_TAB = {
  /** 唯一灰底轨（border-b）；高度锁 --og-tab-rail-y，与侧栏首项加亮背景下沿对齐 */
  rail: "relative w-full min-w-0 border-b border-[color:var(--biz-tab-rail)]",
  /**
   * 页头内层：固定高 = 侧栏首项加亮底（相对 pad 内顶）；
   * h1 顶齐；nav absolute 拉满，选中线 ::after bottom:0 贴灰轨。
   */
  railPad: "relative flex h-[var(--og-tab-rail-y)] w-full min-w-0 items-start",
  /**
   * 与 contracts/competitor 同级 h1（text-2xl 层级 token + 默认行高）。
   * 无大 pb——轨高由 --og-tab-rail-y 锁定；pointer-events-none 避免挡页签。
   */
  title: `pointer-events-none relative z-10 min-w-0 w-fit max-w-full truncate leading-8 ${OG_FLUID_TEXT.title} font-semibold tracking-tight text-zinc-100`,
  /**
   * 水平居中；top-0 + bottom-[-1px] 使 nav 下沿 = 灰轨下沿（叠进 1px border）。
   * 禁止用 transform 抬选中线；禁止四标签叠同一点。
   */
  list: "absolute bottom-[-1px] left-1/2 top-0 z-0 flex -translate-x-1/2",
  /** 等宽槽基类（列数由调用方加 grid-cols-N）；拉满 nav 高、水平排开、点击不位移 */
  listGrid: "grid h-full items-stretch gap-x-1",
  listGridCols3: "grid-cols-3",
  listGridCols4: "grid-cols-4",
  /**
   * 按钮 h-full 相对 nav：字底与标题 leading-8（2rem）行盒底齐；
   * pt = 2rem − 1em（tab 字号），勿动 h1。选中线 ::after bottom:0 仍贴灰轨。
   */
  itemBase: `relative box-border flex h-full w-[min(8.75rem,22vw)] shrink-0 items-start justify-center px-2.5 pt-[calc(2rem-1em)] ${OG_FLUID_TEXT.tab} font-medium leading-none transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--biz-tab-accent)]/40`,
  idle: "text-[color:var(--biz-tab-idle)] hover:text-[color:var(--biz-tab-hover)]",
  active: "text-[color:var(--biz-tab-active)]",
  /**
   * 壳 h-full 拉满按钮；::after left/right=文字宽、bottom:0、height:2px；下沿=灰轨下沿。
   * ghost 字重占位防点击位移。
   */
  labelShell:
    "relative flex h-full w-fit max-w-full flex-col items-center after:pointer-events-none after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:content-['']",
  labelSlot: "inline-grid place-items-center",
  labelIdle: "after:bg-transparent",
  labelActive: "after:bg-[color:var(--biz-tab-accent)]",
  labelGhost: "invisible col-start-1 row-start-1 truncate font-semibold leading-none",
  labelText: "col-start-1 row-start-1 truncate leading-none",
} as const;

/**
 * 系列色不够时借用竞品八公司色板（不含本公司蓝 yycq=#2563eb）。
 * 来源：competitor_chart_colors.COMPANY_COLORS。
 */
export const BUSINESS_SERIES_EXTRA = {
  indigo: "#818CF8",
  rose: "#FB7185",
  lime: "#4ADE80",
  amber: "#FBBF24",
  violet: "#A78BFA",
  sky: "#38BDF8",
  orange: "#FB923C",
} as const;

/**
 * Agent 页 / 历史 Agent 会话：与经营数据图表「当期」(#2563eb) 对齐的 Tailwind 类。
 * 与 AiAvatar、用户气泡（BUSINESS_CHART_COLORS.current）同一色系。
 */
export const AGENT_CHART_ACCENT_CLASS = {
  icon: "text-blue-600",
  iconMuted: "text-blue-600/65",
  headerBar: "border-b border-blue-900/45 bg-blue-950/30",
  headerTitle: "font-medium text-zinc-100",
  headerDesc: "text-xs text-zinc-500",
  modeGroup: "border border-blue-900/50 bg-zinc-950/40",
  modeActive: "bg-blue-600/30 text-blue-100",
  modeIdle: "text-zinc-500 hover:bg-blue-950/40 hover:text-blue-100/90",
  streamStatusBorder: "border-l-2 border-blue-600/45",
} as const;

/**
 * 正向 / 成功 / 实际值：与图表 actual（#22c55e，Tailwind green-500）对齐。
 * 用于 Excel 解析附件、上传成功提示、工作流选中等。
 */
export const CHART_POSITIVE_CLASS = {
  text: "text-green-500",
  textMuted: "text-green-500/90",
  icon: "text-green-500/90",
  attachmentBorder: "border-green-900/50",
  attachmentBg: "bg-green-950/20",
  progressBar: "bg-green-500/80",
  chipActive: "border-green-800/60 bg-green-950/25 text-green-100",
  statusText: "text-green-500",
  statusBg: "bg-green-500",
  resultBox: "text-green-500 bg-green-950/30",
  bannerText: "text-green-500/80",
  toastBorder: "border-green-800/50",
  toastBg: "bg-green-950/90",
  toastTitle: "text-green-200",
  toastMessage: "text-green-300/80",
} as const;

/**
 * 工作流「开发中」：与图表当期 blue-600（#2563eb）同色系。
 */
export const WORKFLOW_WIP_CLASS = {
  listRowBorder: "border border-dashed border-blue-900/45 bg-blue-950/15 hover:bg-blue-950/25",
  listTitle: "text-zinc-400",
  badge:
    "rounded border border-blue-600/35 bg-blue-600/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-blue-400/95",
  chipBorder: "border border-dashed border-blue-900/50 text-zinc-400",
  chipBadge: "rounded bg-blue-600/15 px-1 py-px text-[10px] font-medium leading-none text-blue-400/90",
  pageBanner:
    "flex flex-wrap items-center gap-2 rounded-lg border border-blue-900/45 bg-blue-950/25 px-3 py-2 text-xs text-blue-200/90",
  cardBorder:
    "border border-dashed border-blue-900/45 bg-blue-950/15 hover:border-blue-800/55 hover:bg-blue-950/25",
} as const;

/** 工作流「规划中」：zinc 虚线，弱于开发中 */
export const WORKFLOW_PLANNED_CLASS = {
  listRowBorder: "border border-dashed border-zinc-700/50 bg-zinc-900/20 hover:bg-zinc-900/30",
  listTitle: "text-zinc-400",
  badge:
    "rounded border border-zinc-600/40 bg-zinc-800/40 px-1.5 py-0.5 text-[10px] font-medium leading-none text-zinc-500",
  chipBorder: "border border-dashed border-zinc-700/55 text-zinc-400",
  chipBadge: "rounded bg-zinc-800/50 px-1 py-px text-[10px] font-medium leading-none text-zinc-500",
} as const;

/** 工作流「测试中」：与正向绿 #22c55e 同色系 */
export const WORKFLOW_TESTING_CLASS = {
  listRowBorder: "border border-dashed border-emerald-900/45 bg-emerald-950/15 hover:bg-emerald-950/25",
  listTitle: "text-zinc-400",
  badge:
    "rounded border border-emerald-600/35 bg-emerald-600/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-emerald-400/95",
  chipBorder: "border border-dashed border-emerald-900/50 text-zinc-400",
  chipBadge: "rounded bg-emerald-600/15 px-1 py-px text-[10px] font-medium leading-none text-emerald-400/90",
} as const;
