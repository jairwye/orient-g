/**
 * Orient-G 流体字号 / 间距 / 满屏壳 — Tailwind 友好 class。
 * CSS 变量定义见 `frontend/app/styles/fluid_tokens.css`。
 * 满屏自适应约定见 `specs/ui/viewport-adaptive.md`。
 * 新 UI 优先用这些 token，避免散落 text-2xl / text-5xl / p-6 / 100vh−N 硬编码。
 */

export const OG_FLUID_TEXT = {
  hero: "text-[length:var(--og-text-hero)]",
  /** 经营总览左栏主数（流水 / 利润 / 资金 LeftBandHero） */
  heroFlow: "text-[length:var(--og-text-hero-flow)]",
  title: "text-[length:var(--og-text-title)]",
  tab: "text-[length:var(--og-text-tab)]",
  body: "text-[length:var(--og-text-body)]",
  muted: "text-[length:var(--og-text-muted)]",
  caption: "text-[length:var(--og-text-caption)]",
} as const;

export const OG_FLUID_SPACE = {
  /**
   * 页壳内边距：左/顶/底用 --og-main-pad（与侧栏标题顶对齐），
   * 右用 --og-main-pad-r（main 内，叠在 gutter 上 → 与 AI 内网圆角主框右缘齐）。
   * fixed 叠层请用 CSS `--og-align-inset-r`，勿再手写 scrollbar 偏移。
   */
  mainPad:
    "pt-[var(--og-main-pad)] pl-[var(--og-main-pad)] pb-[var(--og-main-pad)] pr-[var(--og-main-pad-r)]",
  /** 仅右缘：对齐 AI 内网圆角主框右缘（main 内） */
  mainPadR: "pr-[var(--og-main-pad-r)]",
  headerMb: "mb-[var(--og-header-mb)]",
  gap1: "gap-[var(--og-space-1)]",
  gap2: "gap-[var(--og-space-2)]",
  gap3: "gap-[var(--og-space-3)]",
  gap4: "gap-[var(--og-space-4)]",
  pad2: "p-[var(--og-space-2)]",
  pad3: "p-[var(--og-space-3)]",
  pad4: "p-[var(--og-space-4)]",
  pad5: "p-[var(--og-space-5)]",
} as const;

/**
 * 全站满屏内容壳 + 经营总览三行特有结构。
 * 高度：锁 --og-page-avail-h（100dvh/100vh − --og-page-chrome）；壳 overflow-hidden。
 * 长列表在壳内用 OgScrollArea；KPI / 总览行 / 图表框本身禁止为装内容而滚动。
 * 总览：三行 flex-1 均分；结构冻结左 KPI | 右图；极窄才允许上卡下图降级。
 */
export const OG_FLUID_LAYOUT = {
  overviewGap: "gap-x-[var(--og-overview-gap-x)] gap-y-[var(--og-overview-gap-y)]",
  /**
   * 全站满屏内容壳（经营四 tab / 其它带 chrome 的页）：
   * 相对 tabs（或页头）下缘顶齐；左右随外层 mainPad；
   * h/max-h 吃满 --og-page-avail-h；og-clip-shadow（= overflow:clip + 阴影 bleed，勿 overflow-y-auto 冒条）；
   * 真正需要滚的长表在壳内自建 OgScrollArea，勿各页自写 100vh−N。
   */
  pageShell:
    "flex h-[var(--og-page-avail-h)] max-h-[var(--og-page-avail-h)] w-full min-h-0 min-w-0 flex-col justify-start og-clip-shadow",
  /** 壳内主区：flex 吃满、min-h-0 防双重滚动外溢 */
  pageBody: "flex min-h-0 min-w-0 w-full flex-1 flex-col",
  /** @deprecated 用 pageShell；经营数据页历史名 */
  businessTabShell:
    "flex h-[var(--og-page-avail-h)] max-h-[var(--og-page-avail-h)] w-full min-h-0 min-w-0 flex-col justify-start og-clip-shadow",
  /** @deprecated 用 pageShell */
  overviewShell:
    "flex h-[var(--og-page-avail-h)] max-h-[var(--og-page-avail-h)] w-full min-h-0 min-w-0 flex-col justify-start og-clip-shadow",
  /** 三块纵向 flex-1 均分剩余高度 */
  overviewStack:
    "mx-auto flex w-full min-h-0 min-w-0 max-w-[var(--og-overview-max-w)] flex-1 flex-col gap-y-[var(--og-overview-gap-y)] og-clip-shadow",
  /**
   * 单块：左栏宽 | 右图剩余；flex-1 + min-h-0 可缩（勿用过大 min-h 撑破壳冒条）；
   * 竖隔线见 OverviewBlock。
   */
  overviewBlock:
    "grid min-h-0 w-full min-w-0 flex-1 grid-cols-[minmax(0,var(--og-overview-kpi-col))_minmax(0,1fr)] items-stretch gap-x-[var(--og-space-3)] og-clip-shadow",
  /**
   * 独立图卡可读下限（ModulePanel 等）；总览行内图用 chartFill，避免 min-h 撑破三行壳。
   */
  chartMinH: "h-full min-h-[var(--og-chart-min-h)]",
  /** 总览等已锁行高的图区：跟父级伸缩，禁止再设 min-h 冒条 */
  chartFill: "h-full min-h-0",
} as const;
