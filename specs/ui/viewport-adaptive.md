# 视口自适应满屏壳（全站规范）

经营数据页「经营总览」落地的满屏做法，提升为全站可复用约定。其它带页头 / tabs 的 Dashboard 页应按同一套执行，而不是各算一套 `100vh − Npx`。

## Token（`frontend/app/styles/fluid_tokens.css`）

| Token | 含义 |
|-------|------|
| `--og-main-pad` | 主区左 / 顶 / 底内边距（与侧栏标题顶对齐） |
| `--og-main-pad-r` | 主区右缘（对齐 AI 内网圆角框外缘 `p-1` / `md:p-1.5`） |
| `--og-header-mb` | 页头（标题+tabs 轨）底距 |
| `--og-tab-rail-y` | 灰轨高度（与侧栏首项加亮底几何同源） |
| `--og-page-chrome` | 页 chrome 估算：`2×main-pad + header-mb + tab-rail-y + 8px` |
| `--og-page-avail-h` | 满屏内容高：`100dvh − chrome`（无 `dvh` 时回退 `100vh`） |
| `--og-chart-min-h` | 图表区流体下限 |

兼容别名（勿再写新逻辑到别名上）：

- `--og-overview-chrome` → `--og-page-chrome`
- `--og-business-tab-avail-h` → `--og-page-avail-h`

## Class（`frontend/app/lib/fluid_type.ts`）

```tsx
import { OG_FLUID_LAYOUT, OG_FLUID_SPACE } from "@/app/lib/fluid_type";

<div className={OG_FLUID_SPACE.mainPad}>
  {/* 页头 / BusinessTabHeader（自带 headerMb） */}
  <div className={OG_FLUID_LAYOUT.pageShell}>
    <div className={OG_FLUID_LAYOUT.pageBody}>{/* 内容 */}</div>
  </div>
</div>
```

- `pageShell`：锁高为 `--og-page-avail-h`，`overflow-hidden`，避免与 `main` 外层双滚。
- `pageBody`：`flex-1 min-h-0`，子项在壳内伸缩；长表在壳内滚。
- 历史别名：`businessTabShell` / `overviewShell` ≡ `pageShell`。

## 公式与边距

```
满屏内容高 = 100dvh/100vh − --og-page-chrome
左 / 顶 / 底 = --og-main-pad
右           = --og-main-pad-r
```

- 壳放在 `mainPad` **内侧**；chrome 已计入上下 pad，勿再给壳加 `mt-6` / 额外底距破坏对齐。
- 子项：`min-h-0` / `min-w-0`；总览行内图用 `OG_FLUID_LAYOUT.chartFill`；独立图卡才用 `chartMinH` / `--og-chart-min-h`。
- 字号用 `--og-text-*`（clamp / 窄列再 `cqw`）；禁止散落固定大字号导致 150% 裁切。

## 滚动策略

| 场景 | 做法 |
|------|------|
| 结构固定、应吃满一屏（总览三行、利润驱动双层） | 壳锁高；内部 flex / absolute 铺满；**不要**再 `min(92vh,1024px)` 封顶留白 |
| 长表 / 长列表 | 壳对齐满屏；**壳内** `OgScrollArea` / `overflow-y`；勿让整页 main 与壳同时滚同一内容 |
| 内容天然高于一屏且无内滚需求 | 可用 `min-h` 代替固定 `h`，允许 main 滚；仍用同一 chrome / pad |

**视口适配型面板禁止为装内容而出现滚动条**（含原生条与 `OgScrollArea` / `OgCustomScrollbar`）。内容装不下时优先 `clamp` 字号、`min-h-0` 收缩与 `overflow-hidden`（可略裁），绝不要在 KPI 卡、总览行、图表框本身上挂 `overflow-y-auto`。注意：`overflow-x-hidden` + `overflow-y-visible` 会按 CSS 规范把 `overflow-y` 算成 `auto`，矮视口下会误冒条——两侧应同为 `hidden`。

## 结构冻结 / 禁止

- 任意宽度下模块相对位置不变（例：总览左 KPI | 右图、三行对照）。
- 仅极窄允许预定义降级（上卡下图）。
- **禁止** Apple HIG 审美套系、紫色渐变 AI 套系。
- **禁止**各 tab / 各页自写 `h-[calc(100vh-200px)]` 等魔数。

## 已知限制

- Windows **150%** 缩放下逻辑视口变矮（如 2560×1440 @150% ≈ 1707×960）：总览左栏主数用 FitText `fill` 按格宽高取最大完整字号（下限 9px），「万元」固定槽宽、不回挤数字。项目明细左栏主数用流体 `clamp`（`--og-text-hero-flow` 与卡宽 `14cqw`）与「万元」同一基线，标题与迷你趋势之间垂直居中；副指标仍用 FitText 按卡宽缩小、不截断。到下限仍可能轻微裁切，以 `overflow-hidden` 收口。**禁止**为此自动出滚动条或改结构。
- `+ 8px` chrome 微调用于避免外层出现一条多余滚动条；改 pad / 轨高后需四 tab 抽查边距。

## 项目总览分栏比例

- 项目总览（`ProjectAccountingModule`）左（汇总卡 / 海外占比 / 散点）右（三轮播图表）为 flex 比例分栏：左 `flex-[30_1_0%]`、右 `flex-[70_1_0%]`（原 36 : 64，左侧相对缩窄约 17%）；左列保留 `min-w-[min(100%,22rem)]` 下限，窄视口不再继续压缩，卡内文字靠 FitText / clamp 收口。
- 「项目同比增减额」图：渠道费比例、利润率两列棒棒糖线长由 `lib/lollipop_scale.ts` 的 `softClipFraction` 逐行独立映射（数据单位为百分点，如 35 = 35%）：|v| ≤ T(=100) 线性占比 = max(0.06, |v|/T × K(=0.85))；|v| > T 为 K + (1−K)(1 − exp(−(|v|−T)/T))，单调趋近 1，极端值不压缩其它行；超出 T 的行在线段近端加斜切双竖线「║」标记，tooltip 说明「超出 ±100% 已压缩显示」，数字仍为真实值；最大线长 `LOLLI_LINE_MAX` = clamp(32px, 3vw, 60px)（原 clamp(24px, 2vw, 40px)，线长上限约 +33%~50%），列宽下限 `LOLLI_MIN_W` = 66px（原 54px）；收入/利润增减额柱区仍为 flex-1，但 `maxWidth` 封顶为 `clamp(240px, 30vw, 560px)`（`DELTA_BAR_MAX_W`，表头同步，并 `min-w-0`，窄视口表头截断而不挤进数值列），柱长比例不变。列宽在负值侧、正值侧分别取最宽数字与最长线，避免线长随视口变化时估窄裁切。

## 参考实现

- 经营数据：`BusinessDashboard` + `OG_FLUID_LAYOUT.pageShell`（四 tab 共用外壳）。
- 总览内部三行：`overviewStack` / `overviewBlock`（结构可保留，外壳与其它 tab 对齐）。

## 框阴影与裁切（浅色）

- 阴影唯一来源：`theme.css` 的 `--og-panel-shadow`（深色 none）；右/下外延须 ≤ `--og-main-pad-r`。
- 满屏壳 / 总览行用 `og-clip-shadow`（`overflow:clip` + `overflow-clip-margin: --og-shadow-bleed`）代替 `overflow-hidden`，贴边卡片阴影不被截断。
- 图表轴/网格/上年刻度/Tooltip/Brush 一律取 `CHART_CHROME`（`business_chart_colors.ts`，对应 `--og-chart-*` / `--og-brush-*`），勿写死深色值。
- 横向条底轨（利润驱动树图等）取 `CHART_CHROME.track`（`--og-chart-track`：深色 #3f3f46 不变，浅色 zinc-200）。竞品财报仅「轴刻度文字」走 `--og-chart-axis-text`；轴线/网格保持固定值，浅色底色不动。当前浅色阴影启用 B 方案。

## 经营数据图表轴 / 网格统一（使用说明）

- 轴 / 网格公共 props 在 `business_chart_colors.ts`：`BUSINESS_X_AXIS`（轴线取 `CHART_CHROME.axisLine`、无刻度线、tick 11px）、`BUSINESS_Y_AXIS`（无轴线、无刻度线、width=`BUSINESS_Y_AXIS_WIDTH`=56、tick 11px、tickMargin 0）、`BUSINESS_GRID`（虚线、仅横向）。
- 用法：`<XAxis dataKey="name" {...BUSINESS_X_AXIS} />`、`<YAxis {...BUSINESS_Y_AXIS} tickFormatter={...} />`、`<CartesianGrid {...BUSINESS_GRID} />`；需要微调时在展开之后覆盖（如散点图 `width={34}`）。
- 仅限经营数据页（月度柱图、项目趋势对比、流水-利润散点）；竞品财报 / 汇率页不使用（保持各自固定轴线与底色）。隐藏轴的迷你趋势图（`<YAxis hide>`）不适用。
- 图例字号与轴 tick 同为 11px。
- 总览流水卡、项目明细收入趋势可画平均虚线，取 `CHART_CHROME.avgLine`（`--og-chart-avg-line`）。口径：已有月份（非 null、有限数）算术平均；无有效月不画线。
- 项目流水 / 利润的 KPI 或上年全年底层柱取 `CHART_CHROME.kpiSoft`（`--og-chart-kpi-soft`）。浅色不用 blue-300，避免白底发灰。
- 项目流水行尾达成率颜色取 `--og-rate-ok` / `--og-rate-low`（达到或超过 100% / 低于 100%；目标 ≤ 0 显示「—」）。列 `shrink-0`，柱区 `min-w-0`，名称与达成率不互相覆盖。
- 项目明细左侧迷你面积图 Y 域锚定真实 0（全正从 0 起，含负值时画零轴），不用 `dataMin`–`dataMax` 把小波动拉满。

## 文件夹签轮播面板（TabCarouselPanel）阴影

- 内容框挂 `og-card-elev`，选中签挂 `og-card-elev-tab`（同一 `--og-panel-shadow`，clip-path 裁掉底边）；根容器用 `og-clip-shadow`（不要用 `overflow-hidden`，否则外沿阴影被截）。
- 嵌入轮播的子面板（embedded）不得再带外框 / 阴影。
- 外层卡片的直接父容器若需裁切，一律用 `og-clip-shadow` 而非 `overflow-hidden`。

## 利润驱动竖向把手

- 中部为单 chevron：把手中心在视口水平中线及其右侧时朝左，进入左半屏后朝右。静止慢脉冲（约 1.4s）；`prefers-reduced-motion: reduce` 时停动画。拖拽位移超过 4px 后，松手约 100ms 内吞掉随后一次合成 click，避免指针落在侧栏链接上误跳转。
- 描边取 `BUSINESS_CHART_COLORS.current`（active 时 `--og-text`），药丸底取 `--og-reveal-handle-bg`。无 API / DB / 环境变量变更。
