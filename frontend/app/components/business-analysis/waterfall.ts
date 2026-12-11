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

export const WF_LAST_YEAR = "#71717a";
/** 增加（正值）用绿色 */
export const WF_INCREASE = "#16a34a";
/** 减少（负值）用橙色 */
export const WF_DECREASE = "#ea580c";

// 起点/小计/合计类锚点科目保持蓝色，其余按数值方向着色
const ANCHOR_KEYS = new Set(["flow", "income", "netProfit"]);

// 商务配色：锚点蓝
const CUR_COLORS: Record<string, string> = {
  flow: "#2563eb",
  channelFee: "#9a3412",
  income: "#2563eb",
  cost: "#b45309",
  salesExpense: "#c2410c",
  adminExpense: "#ea580c",
  rdExpense: "#f97316",
  financeExpense: "#fb923c",
  otherPL: "#16a34a",
  tax: "#d97706",
  netProfit: "#1e40af",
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
  return CUR_COLORS[item.key] || "#2563eb";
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
