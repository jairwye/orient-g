export type MonthlySeries = {
  labels: string[];
  reportMonth?: number;
  currentYear: (number | null)[];
  previousYear: number[];
};

export type KpiCardItem = {
  key: string;
  title: string;
  value: number;
  asOf?: string;
  lastYear?: number;
  yoy?: number;
  yoyRate?: number | null;
  kpi?: number;
  kpiRate?: number;
  overseas?: number;
  overseasRatio?: number;
  financing?: number;
  financingRatio?: number;
};

export type OverviewPayload = {
  period: { currentYear: string; previousYear: string; latestMonth: string; reportDate?: string };
  cards: KpiCardItem[];
  monthlyFlow: MonthlySeries;
  monthlyProfit: MonthlySeries;
  monthlyOperatingCashflow: MonthlySeries;
};

export type TreemapNode = {
  name: string;
  size?: number;
  children?: TreemapNode[];
};

import type { WaterfallItem } from "./waterfall";

export type ProfitDriversPayload = {
  waterfall: { items: WaterfallItem[] };
  treemap: { name: string; children: TreemapNode[] };
};

export type ProjectCard = {
  title: string;
  flow: number;
  flowLastYear: number;
  flowYoy: number;
  flowYoyRate: number | null;
  income: number;
  incomeLastYear: number;
  incomeYoy: number;
  incomeYoyRate: number | null;
  profit: number;
  profitLastYear: number;
  profitYoy: number;
  profitYoyRate: number | null;
  profitMargin: number | null;
  kpiRate: number | null;
};

export type ProjectItem = {
  name: string;
  category: string;
  guishu: string;
  flow: number;
  flowLastYear: number;
  flowYoy: number;
  /** 项目核算 sheet 收入（截至报告月）/ 去年同期 / 变动额；旧后端无此字段 */
  income?: number;
  incomeLastYear?: number;
  incomeYoy?: number;
  cost: number;
  other: number;
  profit: number;
  profitLastYear: number;
  profitYoy: number;
  kpiRate: number | null;
  monthlyFlow: (number | null)[];
  monthlyProfit: (number | null)[];
};

export type ProjectAccountingPayload = {
  cards: ProjectCard[];
  overseasRatio: { domestic: number; overseas: number; overseasRatioPct: number };
  projects: ProjectItem[];
  flowByProject: { labels: string[]; currentYear: number[]; previousYear: number[] };
  profitByProject: { labels: string[]; currentYear: number[]; previousYear: number[] };
  flowAchievement: { labels: string[]; actual: number[]; target: number[] };
  profitAchievement: { labels: string[]; actual: number[]; lastYearPeriod: number[]; lastYearFull: number[] };
  projectRatios: { labels: string[]; profitMargin: (number | null)[]; channelFeeRatio: (number | null)[] };
  flowDeltaByProject: { labels: string[]; delta: number[] };
  profitDeltaByProject: { labels: string[]; delta: number[] };
  /** 收入变动额（数据源收入 − 上年同期收入）；旧后端无此字段 */
  incomeDeltaByProject?: { labels: string[]; delta: number[] };
  /** 数据所属报表年份；旧后端无此字段 */
  period?: { currentYear: string; previousYear: string };
  flowProfitScatter: { name: string; category: string; flow: number; profit: number }[];
  monthlyTrend: { labels: string[]; series: { name: string; data: number[] }[] };
  accountingTable: { headers: string[]; rows: (string | number | null)[][] };
};

export type MonthRow = {
  name: string;
  data: (number | null)[];
  unit?: string;
  decimals?: number;
  total?: number | null;
  children?: MonthRow[];
};

export type ProjectDetailPayload = {
  project: string;
  currentYear: string;
  labels: string[];
  monthlyTrend: { labels: string[]; flow: (number | null)[]; profit: (number | null)[] };
  peopleFlow: { labels: string[]; headcount: (number | null)[]; flow: (number | null)[] };
  accounting: {
    labels: string[];
    rows: MonthRow[];
  };
  fixedVariable: { labels: string[]; rows: MonthRow[] };
  comparison: { labels: string[]; rows: ComparisonRow[] };
  costComparison: ComparisonRow;
};

export type ComparisonRow = {
  name: string;
  decimals?: number;
  unit?: string;
  cum: number | null;
  lastCum: number | null;
  cumDelta: number | null;
  cumYoy: number | null;
  cur: number | null;
  last: number | null;
  curDelta: number | null;
  curYoy: number | null;
  prev: number | null;
  momDelta: number | null;
  momRate: number | null;
  children?: ComparisonRow[];
};
