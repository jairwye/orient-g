"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Layer, ResponsiveContainer, Sankey, Tooltip } from "recharts";
import { BUSINESS_CHART_COLORS, BUSINESS_PANEL } from "../../lib/business_chart_colors";
import { OG_FLUID_TEXT } from "../../lib/fluid_type";
import { formatDecimal1 } from "./format";
import { ModulePanel } from "./ModulePanel";
import {
  applySubjectSankeyTailOrder,
  buildSubjectSankey,
  presentSubjectSankeyColumns,
  subjectSankeyAnchorXMap,
  type SubjectSankeyLink,
  type SubjectSankeyNode,
  type WaterfallItem,
} from "./waterfall";

/** 节点柱宽（原 14，加粗至 ≥2 倍；标签居中叠在柱身，柱越宽越不易压出柱外） */
const NODE_WIDTH = 32;
/** 纵向节点间距（柱变粗后略放大，避免上下相邻柱标签相叠） */
const NODE_PADDING = 22;
/** 收入↔净利左缘间距：随柱宽同加（原默认 56 对应柱宽 14，净空 42；现保持净空 42） */
const ANCHOR_SPAN = 56 + (NODE_WIDTH - 14);
const LINK_CURVATURE = 0.5;
/** 收入柱顶相对渠道费柱底的最小间隙（仅调上下，不动其它节点） */
const INCOME_BELOW_CHANNEL_GAP = 14;
/** 标签锚在柱身几何中心；顶边留空避免裁切，侧边可收窄 */
const CHART_MARGIN = { top: 32, right: 36, bottom: 8, left: 36 };

type NodeGeom = { x: number; y: number; width: number; height: number };
type IncomeFix = { y: number; dy: number };
type ChartPan = { dx: number; dy: number };

/** 仅当收入与渠道费垂直重叠或收入偏上时，把收入整体下移到渠道费下方。 */
function computeIncomeBelowChannelFee(
  channelFee: NodeGeom | undefined,
  income: NodeGeom | undefined,
  gap = INCOME_BELOW_CHANNEL_GAP
): IncomeFix | null {
  if (!channelFee || !income) return null;
  const feeBottom = channelFee.y + Math.max(channelFee.height, 1);
  const desiredTop = feeBottom + gap;
  if (income.y >= desiredTop) return null;
  return { y: desiredTop, dy: desiredTop - income.y };
}

/** 列映射 + 收入下移之后的显示几何（尚未整体平移）。 */
function displayedNodeGeom(
  key: string,
  geom: NodeGeom,
  incomeFix: IncomeFix | null
): NodeGeom {
  if (key === "income" && incomeFix) {
    return { ...geom, y: incomeFix.y };
  }
  return geom;
}

/**
 * 仅竖直微调：使「收入」「净利润」包围盒竖直中心靠近绘图区中线。
 * 水平位置已由 subjectSankeyAnchorXMap（收入/净利大致居中 + 侧翼铺满）确定，不再事后整体平移 dx。
 */
function computeVerticalCenterPan(
  geom: Map<string, NodeGeom>,
  incomeFix: IncomeFix | null,
  plot: { width: number; height: number }
): ChartPan {
  if (!(plot.height > 0) || geom.size === 0) {
    return { dx: 0, dy: 0 };
  }

  let contentMinY = Infinity;
  let contentMaxY = -Infinity;
  for (const [key, raw] of geom) {
    const g = displayedNodeGeom(key, raw, incomeFix);
    contentMinY = Math.min(contentMinY, g.y);
    contentMaxY = Math.max(contentMaxY, g.y + g.height);
  }

  const income = geom.get("income");
  const netProfit = geom.get("netProfit");
  const anchors: NodeGeom[] = [];
  if (income) anchors.push(displayedNodeGeom("income", income, incomeFix));
  if (netProfit) anchors.push(displayedNodeGeom("netProfit", netProfit, incomeFix));
  if (anchors.length === 0) return { dx: 0, dy: 0 };

  let aMinY = Infinity;
  let aMaxY = -Infinity;
  for (const g of anchors) {
    aMinY = Math.min(aMinY, g.y);
    aMaxY = Math.max(aMaxY, g.y + g.height);
  }

  let dy = plot.height / 2 - (aMinY + aMaxY) / 2;
  const minDy = -contentMinY;
  const maxDy = plot.height - contentMaxY;
  if (minDy <= maxDy) dy = Math.min(Math.max(dy, minDy), maxDy);
  else dy = (minDy + maxDy) / 2;

  if (!Number.isFinite(dy)) dy = 0;
  return { dx: 0, dy };
}

type SankeyLayoutBag = {
  geom: Map<string, NodeGeom>;
  fix: IncomeFix | null;
};

type SankeyNodeProps = {
  x: number;
  y: number;
  width: number;
  height: number;
  payload: SubjectSankeyNode & { depth?: number; value?: number; dx?: number };
};

type SankeyLinkProps = {
  sourceX: number;
  targetX: number;
  sourceY: number;
  targetY: number;
  sourceControlX: number;
  targetControlX: number;
  linkWidth: number;
  payload: SubjectSankeyLink & {
    source?: SubjectSankeyNode & { fill?: string; key?: string; dx?: number };
    target?: SubjectSankeyNode & { key?: string };
  };
};

function plainValue(v: number): string {
  const s = formatDecimal1(v);
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function SankeyNodeRect({
  x,
  y,
  width,
  height,
  payload,
  columnX,
  layoutBag,
  pan,
}: SankeyNodeProps & {
  columnX: Map<string, number>;
  layoutBag: SankeyLayoutBag;
  pan: ChartPan;
}) {
  const key = payload.key;
  const h = Math.max(height, 1);
  const w = Math.max(width, 1);
  const mappedX = key ? columnX.get(key) : undefined;
  const baseX = mappedX ?? x;

  // 渲染期同步登记列映射后的几何（尚未整体平移；渠道费先于收入创建，同轮即可算 fix）
  if (key) {
    const prev = layoutBag.geom.get(key);
    if (!prev || prev.x !== baseX || prev.y !== y || prev.width !== w || prev.height !== h) {
      layoutBag.geom.set(key, { x: baseX, y, width: w, height: h });
      layoutBag.fix = computeIncomeBelowChannelFee(
        layoutBag.geom.get("channelFee"),
        layoutBag.geom.get("income")
      );
    }
  }

  const fill = payload.fill || BUSINESS_CHART_COLORS.current;
  const incomeY = key === "income" ? layoutBag.fix?.y : undefined;
  const ny = (incomeY != null ? incomeY : y) + pan.dy;
  const nx = baseX + pan.dx;
  const cx = nx + w / 2;
  const midY = ny + h / 2;
  const name = payload.name;
  const amount =
    typeof payload.displayValue === "number" && Number.isFinite(payload.displayValue)
      ? plainValue(payload.displayValue)
      : null;
  // 名称 + 金额叠在柱身几何中心；标签跟节点走
  const nameY = amount != null ? midY - 6 : midY;
  const amountY = midY + 6;

  return (
    <Layer>
      <rect x={nx} y={ny} width={w} height={h} fill={fill} fillOpacity={0.92} />
      <text
        x={cx}
        y={nameY}
        textAnchor="middle"
        dominantBaseline="middle"
        fill="#fff"
        stroke="#18181b"
        strokeWidth={2}
        paintOrder="stroke"
        fontSize={10}
        className="pointer-events-none"
      >
        {name}
      </text>
      {amount != null ? (
        <text
          x={cx}
          y={amountY}
          textAnchor="middle"
          dominantBaseline="middle"
          fill="#fff"
          stroke="#18181b"
          strokeWidth={2}
          paintOrder="stroke"
          fontSize={10}
          className="pointer-events-none tabular-nums"
        >
          {amount}
        </text>
      ) : null}
    </Layer>
  );
}

function SankeyLinkPathMapped(
  props: SankeyLinkProps & {
    columnX: Map<string, number>;
    /** 收入整体下移量；与收入相连的端点同步平移 */
    incomeDy?: number;
    /** 全体节点/链路同加的整体平移 */
    pan?: ChartPan;
  }
) {
  const { linkWidth, payload, columnX, incomeDy = 0, pan = { dx: 0, dy: 0 } } = props;
  const stroke = payload.source?.fill || BUSINESS_CHART_COLORS.current;
  const sourceKey = payload.source?.key;
  const targetKey = payload.target?.key;
  const sourceDx = typeof payload.source?.dx === "number" ? payload.source.dx : NODE_WIDTH;

  const mappedSourceLeft = sourceKey != null ? columnX.get(sourceKey) : undefined;
  const mappedTargetLeft = targetKey != null ? columnX.get(targetKey) : undefined;

  const sourceX =
    (mappedSourceLeft != null ? mappedSourceLeft + sourceDx : props.sourceX) + pan.dx;
  const targetX = (mappedTargetLeft != null ? mappedTargetLeft : props.targetX) + pan.dx;
  const sourceControlX = lerp(sourceX, targetX, LINK_CURVATURE);
  const targetControlX = lerp(sourceX, targetX, 1 - LINK_CURVATURE);

  const sourceY =
    (sourceKey === "income" && incomeDy !== 0 ? props.sourceY + incomeDy : props.sourceY) +
    pan.dy;
  const targetY =
    (targetKey === "income" && incomeDy !== 0 ? props.targetY + incomeDy : props.targetY) +
    pan.dy;

  return (
    <path
      d={`M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
      fill="none"
      stroke={stroke}
      strokeWidth={Math.max(linkWidth, 1)}
      strokeOpacity={0.32}
    />
  );
}

function SankeyTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number; payload?: SubjectSankeyNode }[];
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0];
  const name = row.name ?? row.payload?.name ?? "";
  const display =
    typeof row.payload?.displayValue === "number"
      ? row.payload.displayValue
      : typeof row.value === "number"
        ? row.value
        : null;

  return (
    <div className="rounded-md border border-zinc-600 bg-zinc-900 px-3 py-2 shadow-lg">
      <p className="mb-1 text-xs font-medium text-zinc-400">{name || "科目流量"}</p>
      <p className="text-sm tabular-nums text-zinc-100">
        {display == null ? "—" : `${plainValue(display)} 万`}
      </p>
    </div>
  );
}

export function SubjectSankeyChart({
  items,
  embedded = false,
}: {
  items: WaterfallItem[];
  /** 叠层揭示内嵌：无 ModulePanel 外壳，撑满父级 */
  embedded?: boolean;
}) {
  const data = useMemo(() => buildSubjectSankey(items), [items]);
  const empty = data.nodes.length === 0 || data.links.length === 0;
  const dataEpoch = useMemo(
    () => `${data.nodes.map((n) => n.key).join(",")}|${data.links.length}`,
    [data]
  );

  const hostRef = useRef<HTMLDivElement>(null);
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 });
  /** 节点渲染期写入；供收入 y 覆盖与链路端点平移 */
  const layoutBag = useRef<SankeyLayoutBag>({ geom: new Map(), fix: null }).current;
  /** links 先于 nodes 渲染，需一帧后把 incomeDy / 整体平移推给 link+node */
  const [incomeDy, setIncomeDy] = useState(0);
  const [pan, setPan] = useState<ChartPan>({ dx: 0, dy: 0 });

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      const width = rect?.width ?? 0;
      const height = rect?.height ?? 0;
      setHostSize((cur) =>
        cur.width === width && cur.height === height ? cur : { width, height }
      );
    });
    ro.observe(el);
    setHostSize({ width: el.clientWidth, height: el.clientHeight });
    return () => ro.disconnect();
  }, [empty]);

  // 仅当数据换代时重置布局袋（跳过首次 mount，避免清掉同轮节点刚写入的 fix）
  const prevEpochRef = useRef(dataEpoch);
  useLayoutEffect(() => {
    if (prevEpochRef.current === dataEpoch) return;
    prevEpochRef.current = dataEpoch;
    layoutBag.geom = new Map();
    layoutBag.fix = null;
    setIncomeDy(0);
    setPan({ dx: 0, dy: 0 });
  }, [dataEpoch, layoutBag]);

  // nodes 渲染完后：同步收入下移 dy，并做竖直居中微调（水平由锚点算法决定）
  useLayoutEffect(() => {
    const dy = layoutBag.fix?.dy ?? 0;
    setIncomeDy((cur) => (cur === dy ? cur : dy));
    const nextPan = computeVerticalCenterPan(layoutBag.geom, layoutBag.fix, hostSize);
    setPan((cur) => (cur.dx === nextPan.dx && cur.dy === nextPan.dy ? cur : nextPan));
    // geom 为渲染期原地写入的 Map，fix 可能 null→null；额外挂 data（数值变化但 key 不变时几何会变）以免漏同步
  }, [layoutBag.fix, layoutBag.geom, hostSize, data]);

  const columnX = useMemo(() => {
    const columns = presentSubjectSankeyColumns(data.nodes);
    const contentWidth = Math.max(0, hostSize.width - CHART_MARGIN.left - CHART_MARGIN.right);
    const map = subjectSankeyAnchorXMap(columns, contentWidth, NODE_WIDTH, CHART_MARGIN.left, {
      anchorSpan: ANCHOR_SPAN,
    });
    // 税费 / 财务费用 / 渠道费 / 净利润：占用原 4 个列位，左→右重排；其它节点 x 不变
    return applySubjectSankeyTailOrder(map);
  }, [data.nodes, hostSize.width]);

  const chart = empty ? (
    <div className={`flex h-full items-center justify-center ${OG_FLUID_TEXT.body} text-zinc-500`}>
      暂无科目驱动数据
    </div>
  ) : (
    <div ref={hostRef} className="h-full w-full min-h-0 min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <Sankey
          data={data}
          nodeWidth={NODE_WIDTH}
          nodePadding={NODE_PADDING}
          linkCurvature={LINK_CURVATURE}
          iterations={32}
          margin={CHART_MARGIN}
          node={(props: SankeyNodeProps) => (
            <SankeyNodeRect {...props} columnX={columnX} layoutBag={layoutBag} pan={pan} />
          )}
          link={(props: SankeyLinkProps) => (
            <SankeyLinkPathMapped
              {...props}
              columnX={columnX}
              incomeDy={incomeDy}
              pan={pan}
            />
          )}
          sort={false}
        >
          <Tooltip content={<SankeyTooltip />} />
        </Sankey>
      </ResponsiveContainer>
    </div>
  );

  if (embedded) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="mb-[var(--og-space-2)] flex min-w-0 shrink-0 items-center justify-between gap-[var(--og-space-2)]">
          <h3 className={`min-w-0 truncate ${BUSINESS_PANEL.title}`}>利润驱动-按科目</h3>
        </div>
        <div className="relative h-full min-h-0 min-w-0 flex-1">
          <div className="absolute inset-0">{chart}</div>
        </div>
      </div>
    );
  }

  return (
    <ModulePanel title="利润驱动-按科目" height="h-[420px]">
      {chart}
    </ModulePanel>
  );
}
