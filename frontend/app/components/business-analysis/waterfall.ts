import {
  BUSINESS_CHART_COLORS,
  BUSINESS_SERIES_EXTRA,
} from "../../lib/business_chart_colors";

export type WaterfallItem = {
  key: string;
  label: string;
  value: number;
  /** 数据源原始符号的金额（成本/费用为正），仅用于展示 */
  displayValue?: number;
  displayLastYear?: number;
  lastYear?: number;
  pct?: number | null;
  pctLastYear?: number | null;
  kind: "start" | "delta" | "subtotal" | "total";
};

export type WaterfallBar = {
  name: string;
  base: number;
  delta: number;
  value: number;
  /** 数据源原始符号的金额（成本/费用为正），仅用于展示 */
  displayValue: number;
  displayLastYear: number;
  fill: string;
  pct?: number | null;
  baseLastYear: number;
  deltaLastYear: number;
  lastYear: number;
  pctLastYear?: number | null;
  fillLastYear: string;
};

export const WF_LAST_YEAR = BUSINESS_CHART_COLORS.lastYear;
/** 增加（正值）用经营绿 */
export const WF_INCREASE = BUSINESS_CHART_COLORS.actual;
/** 减少（负值）借竞品橙 */
export const WF_DECREASE = BUSINESS_SERIES_EXTRA.orange;

// 起点/小计/合计类锚点科目保持蓝色，其余按数值方向着色
const ANCHOR_KEYS = new Set(["flow", "income", "netProfit"]);

// 锚点用经营蓝；费用类借竞品色板区分
const CUR_COLORS: Record<string, string> = {
  flow: BUSINESS_CHART_COLORS.current,
  channelFee: BUSINESS_SERIES_EXTRA.rose,
  income: BUSINESS_CHART_COLORS.current,
  cost: BUSINESS_SERIES_EXTRA.amber,
  salesExpense: BUSINESS_SERIES_EXTRA.orange,
  adminExpense: BUSINESS_SERIES_EXTRA.violet,
  rdExpense: BUSINESS_SERIES_EXTRA.indigo,
  financeExpense: BUSINESS_SERIES_EXTRA.sky,
  otherPL: BUSINESS_SERIES_EXTRA.lime,
  tax: BUSINESS_SERIES_EXTRA.amber,
  netProfit: BUSINESS_CHART_COLORS.current,
};

function calcOne(kind: string, value: number, running: number): { base: number; delta: number; next: number } {
  switch (kind) {
    case "start":
      return { base: 0, delta: value, next: value };
    case "delta": {
      const base = value >= 0 ? running : running + value;
      return { base, delta: Math.abs(value), next: running + value };
    }
    case "subtotal":
      return { base: 0, delta: value, next: value };
    case "total":
      return { base: 0, delta: value, next: value };
    default:
      return { base: 0, delta: value, next: value };
  }
}

/** 柱子颜色：锚点科目（流水/收入/净利润）按原配色；增减项按数值方向（绿增 / 橙减）。 */
function barFill(item: WaterfallItem): string {
  if (item.kind === "delta" && !ANCHOR_KEYS.has(item.key)) {
    return item.value >= 0 ? WF_INCREASE : WF_DECREASE;
  }
  return CUR_COLORS[item.key] || BUSINESS_CHART_COLORS.current;
}

/** 把瀑布图 items 换算成 recharts 堆叠柱数据（本年 + 上年同期两组并列）。 */
export function buildWaterfall(items: WaterfallItem[]): WaterfallBar[] {
  let runningCur = 0;
  let runningPrev = 0;
  return items.map((item) => {
    const cur = calcOne(item.kind, item.value, runningCur);
    runningCur = cur.next;
    const prev = calcOne(item.kind, item.lastYear ?? 0, runningPrev);
    runningPrev = prev.next;
    return {
      name: item.label,
      base: cur.base,
      delta: cur.delta,
      value: item.value,
      displayValue: item.displayValue ?? item.value,
      displayLastYear: item.displayLastYear ?? item.lastYear ?? 0,
      fill: barFill(item),
      pct: item.pct,
      pctLastYear: item.pctLastYear,
      baseLastYear: prev.base,
      deltaLastYear: prev.delta,
      lastYear: item.lastYear ?? 0,
      fillLastYear: WF_LAST_YEAR,
    };
  });
}

export type SubjectSankeyNode = {
  name: string;
  key: string;
  fill: string;
  /** 瀑布 displayValue（万元原始符号），节点标注用 */
  displayValue: number;
};

export type SubjectSankeyLink = {
  source: number;
  target: number;
  value: number;
};

export type SubjectSankeyData = {
  nodes: SubjectSankeyNode[];
  links: SubjectSankeyLink[];
};

/**
 * 利润驱动桑基图：左→右列序（有数据才占列，缺则跳过）。
 * 仅约束水平列位；上下关系仍由 Recharts layout 决定。
 * 标签对照：流水/其他损益/收入/净利润/税费/渠道费/财务费用/研发费用/管理费用/销售费用/营业成本
 */
export const SUBJECT_SANKEY_COLUMN_KEYS = [
  "flow",
  "otherPL",
  "income",
  "netProfit",
  "tax",
  "channelFee",
  "financeExpense",
  "rdExpense",
  "adminExpense",
  "salesExpense",
  "cost",
] as const;

export type SubjectSankeyColumnKey = (typeof SUBJECT_SANKEY_COLUMN_KEYS)[number];

/** 按列序过滤出当前数据里实际出现的 key（缺数据跳过）。 */
export function presentSubjectSankeyColumns(nodes: { key: string }[]): SubjectSankeyColumnKey[] {
  const present = new Set(nodes.map((n) => n.key));
  return SUBJECT_SANKEY_COLUMN_KEYS.filter((k) => present.has(k));
}

/**
 * 「税费 / 财务费用 / 渠道费 / 净利润」四节点的左→右显示顺序（产品约定）。
 * 它们在 SUBJECT_SANKEY_COLUMN_KEYS 里占据的 4 个列位（x 坐标）保持不变，只重新分配给这四个 key，
 * 因此其它节点的 x 与间距完全不受影响；上下关系由 Recharts 布局决定，不在此处改动。
 */
export const SUBJECT_SANKEY_TAIL_ORDER = ["tax", "financeExpense", "channelFee", "netProfit"] as const;

/** 就地重排上述四节点占用的列位 x（仅对「当前存在」的节点生效）。 */
export function applySubjectSankeyTailOrder(map: Map<string, number>): Map<string, number> {
  const present = SUBJECT_SANKEY_TAIL_ORDER.filter((k) => map.has(k));
  const slots = present.map((k) => map.get(k)!).sort((a, b) => a - b);
  present.forEach((k, i) => map.set(k, slots[i]!));
  return map;
}

/** 收入↔净利润左缘首选间距（适度；二者中点大致对齐绘图区水平中心） */
export const SUBJECT_SANKEY_ANCHOR_SPAN = 56;
/**
 * @deprecated 侧翼已改为「左/右可用宽度均匀铺满」，不再使用固定侧距。
 * 保留常量仅供旧测试/对照。
 */
export const SUBJECT_SANKEY_SIDE_SPAN = 44;
/** 保序不重叠时的最小左缘间距（极端挤压） */
export const SUBJECT_SANKEY_MIN_SPAN = 22;

export type SubjectSankeyAnchorXOptions = {
  /** 收入↔净利左缘间距；默认 SUBJECT_SANKEY_ANCHOR_SPAN */
  anchorSpan?: number;
  /**
   * @deprecated 忽略：侧翼改为铺满可用宽度，不再用固定 sideSpan。
   */
  sideSpan?: number;
  /** 压缩下限；默认 SUBJECT_SANKEY_MIN_SPAN */
  minSpan?: number;
  /** 水平内边距（相对 content 左右）；默认 8 */
  padX?: number;
};

/**
 * 兼容旧名：已改为锚点 + 侧翼铺满布局。
 * @see subjectSankeyAnchorXMap
 */
export function subjectSankeyColumnXMap(
  columns: readonly string[],
  contentWidth: number,
  nodeWidth: number,
  leftMargin: number,
  options?: SubjectSankeyAnchorXOptions
): Map<string, number> {
  return subjectSankeyAnchorXMap(columns, contentWidth, nodeWidth, leftMargin, options);
}

/**
 * 以「收入 / 净利润」为水平锚推算各列左缘 x（已含 leftMargin）。
 * - 相对左右序不变；收入在净利左侧
 * - 二者中点（柱心）≈ midX，二者间距适度（不必很大）
 * - 左侧：在 [左 margin, 收入左缘] 均匀拉开铺满
 * - 右侧：在 [净利左缘, 右 margin] 均匀拉开铺满
 * - 优先大气铺满；居中只需大致，不为保锚中心而压缩侧距
 */
export function subjectSankeyAnchorXMap(
  columns: readonly string[],
  contentWidth: number,
  nodeWidth: number,
  leftMargin: number,
  options?: SubjectSankeyAnchorXOptions
): Map<string, number> {
  const map = new Map<string, number>();
  const n = columns.length;
  if (n === 0 || !(contentWidth > 0) || !(nodeWidth > 0)) return map;

  const padX = options?.padX ?? 8;
  const preferAnchor = options?.anchorSpan ?? SUBJECT_SANKEY_ANCHOR_SPAN;

  const minLeft = leftMargin + padX;
  const maxLeft = leftMargin + contentWidth - padX - nodeWidth;
  const midX = leftMargin + contentWidth / 2;

  if (!(maxLeft >= minLeft)) {
    const x = leftMargin + Math.max(0, (contentWidth - nodeWidth) / 2);
    columns.forEach((key) => map.set(key, x));
    return map;
  }

  if (n === 1) {
    map.set(columns[0]!, clampNum(midX - nodeWidth / 2, minLeft, maxLeft));
    return map;
  }

  const incomeIdx = columns.indexOf("income");
  const netIdx = columns.indexOf("netProfit");
  const hasIncome = incomeIdx >= 0;
  const hasNet = netIdx >= 0;

  // 无锚：整列在 [minLeft, maxLeft] 均匀铺满
  if (!hasIncome && !hasNet) {
    spreadEvenLeftEdges(map, columns, minLeft, maxLeft);
    return map;
  }

  // 单锚：锚柱心 ≈ midX；左右各自铺满可用段
  if (hasIncome !== hasNet) {
    const anchorIdx = hasIncome ? incomeIdx : netIdx;
    const anchorLeft = clampNum(midX - nodeWidth / 2, minLeft, maxLeft);
    const leftKeys = columns.slice(0, anchorIdx);
    const rightKeys = columns.slice(anchorIdx + 1);
    map.set(columns[anchorIdx]!, anchorLeft);
    spreadTowardRightEdge(map, leftKeys, minLeft, anchorLeft);
    spreadTowardLeftEdge(map, rightKeys, anchorLeft, maxLeft);
    return clampXMapKeepOrder(map, columns, minLeft, maxLeft);
  }

  // 双锚（产品约定列序：… → income → netProfit → …）
  const leftKeys = columns.slice(0, incomeIdx);
  const betweenKeys = columns.slice(incomeIdx + 1, netIdx);
  const rightKeys = columns.slice(netIdx + 1);
  const betweenCount = betweenKeys.length;

  let betweenPack =
    betweenCount === 0
      ? preferAnchor
      : Math.max(preferAnchor, (betweenCount + 1) * (preferAnchor / 2));

  // 收入/净利柱心中点 ≈ midX（大致居中）
  let incomeLeft = midX - (betweenPack + nodeWidth) / 2;
  let netLeft = incomeLeft + betweenPack;

  // 越界时只平移/必要时缩短锚距，不压缩侧翼（侧翼随后铺满剩余宽度）
  if (incomeLeft < minLeft) {
    const shift = minLeft - incomeLeft;
    incomeLeft += shift;
    netLeft += shift;
  }
  if (netLeft > maxLeft) {
    const shift = netLeft - maxLeft;
    incomeLeft -= shift;
    netLeft -= shift;
  }
  if (incomeLeft < minLeft - 1e-6 || netLeft - incomeLeft > maxLeft - minLeft + 1e-6) {
    betweenPack = Math.max(0, maxLeft - minLeft);
    incomeLeft = minLeft;
    netLeft = minLeft + betweenPack;
  } else {
    betweenPack = netLeft - incomeLeft;
  }

  map.set("income", incomeLeft);
  map.set("netProfit", netLeft);

  if (betweenCount > 0 && betweenPack > 0) {
    const step = betweenPack / (betweenCount + 1);
    betweenKeys.forEach((key, i) => {
      map.set(key, incomeLeft + step * (i + 1));
    });
  }

  spreadTowardRightEdge(map, leftKeys, minLeft, incomeLeft);
  spreadTowardLeftEdge(map, rightKeys, netLeft, maxLeft);

  return clampXMapKeepOrder(map, columns, minLeft, maxLeft);
}

/** 多列左缘在 [lo, hi] 上等分（首=lo，末=hi）。 */
function spreadEvenLeftEdges(
  map: Map<string, number>,
  keys: readonly string[],
  lo: number,
  hi: number
): void {
  const m = keys.length;
  if (m === 0) return;
  if (m === 1) {
    map.set(keys[0]!, (lo + hi) / 2);
    return;
  }
  const step = (hi - lo) / (m - 1);
  keys.forEach((key, i) => map.set(key, lo + i * step));
}

/**
 * 左侧节点：在 [lo, rightEdge) 均匀铺满；左缘贴 lo，右邻为 rightEdge（收入等）。
 * L 个节点 → step = (rightEdge - lo) / L；第 i 个在 lo + i * step。
 */
function spreadTowardRightEdge(
  map: Map<string, number>,
  keys: readonly string[],
  lo: number,
  rightEdge: number
): void {
  const L = keys.length;
  if (L === 0) return;
  const span = rightEdge - lo;
  if (!(span > 0)) {
    keys.forEach((key) => map.set(key, lo));
    return;
  }
  const step = span / L;
  keys.forEach((key, i) => map.set(key, lo + i * step));
}

/**
 * 右侧节点：在 (leftEdge, hi] 均匀铺满；右缘贴 hi，左邻为 leftEdge（净利等）。
 * R 个节点 → step = (hi - leftEdge) / R；第 i 个在 leftEdge + (i + 1) * step。
 */
function spreadTowardLeftEdge(
  map: Map<string, number>,
  keys: readonly string[],
  leftEdge: number,
  hi: number
): void {
  const R = keys.length;
  if (R === 0) return;
  const span = hi - leftEdge;
  if (!(span > 0)) {
    keys.forEach((key) => map.set(key, hi));
    return;
  }
  const step = span / R;
  keys.forEach((key, i) => map.set(key, leftEdge + (i + 1) * step));
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 越界时整体平移；若仍超出则保序压缩到 [minLeft, maxLeft]。
 * 优先平移（相对间距不变），尽量少动收入/净利相对居中。
 */
function clampXMapKeepOrder(
  map: Map<string, number>,
  columns: readonly string[],
  minLeft: number,
  maxLeft: number
): Map<string, number> {
  if (columns.length === 0) return map;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const key of columns) {
    const x = map.get(key);
    if (x == null || !Number.isFinite(x)) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return map;

  let dx = 0;
  if (minX < minLeft && maxX > maxLeft) {
    dx = (minLeft - minX - (maxX - maxLeft)) / 2;
  } else if (minX < minLeft) {
    dx = minLeft - minX;
  } else if (maxX > maxLeft) {
    dx = maxLeft - maxX;
  }

  if (dx !== 0) {
    for (const key of columns) {
      const x = map.get(key);
      if (x != null) map.set(key, x + dx);
    }
    minX += dx;
    maxX += dx;
  }

  if (minX < minLeft - 0.5 || maxX > maxLeft + 0.5) {
    const span = maxX - minX;
    const room = maxLeft - minLeft;
    if (span <= 0) {
      const x = (minLeft + maxLeft) / 2;
      for (const key of columns) map.set(key, x);
      return map;
    }
    for (const key of columns) {
      const x = map.get(key)!;
      map.set(key, minLeft + ((x - minX) / span) * room);
    }
  }
  return map;
}

const EXPENSE_KEYS = [
  "cost",
  "salesExpense",
  "adminExpense",
  "rdExpense",
  "financeExpense",
  "tax",
] as const;

function magnitude(item: WaterfallItem | undefined): number {
  if (!item) return 0;
  const raw = item.displayValue ?? item.value;
  return Number.isFinite(raw) ? Math.abs(raw) : 0;
}

/**
 * 瀑布「按科目」items → Recharts Sankey nodes/links。
 * 叙事：流水 → 渠道费 / 收入；收入 → 各成本费用（及负向其他损益）；收入 → 净利润；
 * 正向其他损益作为源汇入净利润。
 *
 * 来源：首次引入（agent d94ee6d6，未入库）；无 scaleMismatch / 假尾节点 / 流水差额叙事。
 */
export function buildSubjectSankey(items: WaterfallItem[]): SubjectSankeyData {
  if (!items.length) return { nodes: [], links: [] };

  const byKey = new Map(items.map((it) => [it.key, it]));
  const nodes: SubjectSankeyNode[] = [];
  const index = new Map<string, number>();

  const ensure = (key: string): number | null => {
    const existing = index.get(key);
    if (existing != null) return existing;
    const item = byKey.get(key);
    if (!item) return null;
    const i = nodes.length;
    nodes.push({
      name: item.label,
      key: item.key,
      fill: barFill(item),
      displayValue: item.displayValue ?? item.value,
    });
    index.set(key, i);
    return i;
  };

  const links: SubjectSankeyLink[] = [];
  const pushLink = (sourceKey: string, targetKey: string, value: number) => {
    if (!(value > 0)) return;
    const s = ensure(sourceKey);
    const t = ensure(targetKey);
    if (s == null || t == null) return;
    links.push({ source: s, target: t, value });
  };

  const flow = byKey.get("flow");
  const other = byKey.get("otherPL");

  pushLink("flow", "channelFee", magnitude(byKey.get("channelFee")));
  pushLink("flow", "income", magnitude(byKey.get("income")));

  for (const key of EXPENSE_KEYS) {
    pushLink("income", key, magnitude(byKey.get(key)));
  }

  if (other) {
    if (other.value < 0) {
      pushLink("income", "otherPL", magnitude(other));
    } else if (other.value > 0) {
      // 正向其他损益：作为源汇入净利润（Sankey 左侧会出现该源节点）
      pushLink("otherPL", "netProfit", magnitude(other));
    }
  }

  // 净利润链路：用净利润绝对值；若已有正向其他损益汇入，则从收入侧扣掉以免视觉双计
  let netFromIncome = magnitude(byKey.get("netProfit"));
  if (other && other.value > 0) {
    netFromIncome = Math.max(0, netFromIncome - magnitude(other));
  }
  pushLink("income", "netProfit", netFromIncome);

  // 若流水缺失但有收入/费用，仍保证节点被创建（上面 pushLink 已 ensure）
  if (!links.length && flow) ensure("flow");

  return { nodes, links };
}
