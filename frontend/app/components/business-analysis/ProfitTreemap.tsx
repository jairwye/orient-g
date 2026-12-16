"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BUSINESS_CHART_COLORS,
  BUSINESS_PANEL,
  BUSINESS_SERIES_EXTRA,
  CHART_CHROME,
} from "../../lib/business_chart_colors";
import { ModulePanel } from "./ModulePanel";
import { formatDecimal1 } from "./format";
import type { TreemapNode } from "./types";

const PADDING_Y = 0;
/** 内边距仅作节点呼吸；躲把手由 ProfitDriversReveal LAYER_SAFE_X 承担 */
const PADDING_X = 8;
/** 右缘预留：折叠/展开圆钮在最右列柱外 +9px、半径 6.5，避免被 SVG 边缘裁切 */
const PADDING_R = 20;
const MIN_GAP = 28;
/** 不再用小 MAX_GAP 卡住宽度，否则 viewBox 两侧会留大块空 */
const MAX_GAP = 220;
const MIN_NODE_W = 120;
const MAX_NODE_W = 210;

/** 图例双色：盈利=经营蓝，亏损=系列橙（与瀑布/驱动图例一致） */
const POS_COLOR = BUSINESS_CHART_COLORS.current;
const NEG_COLOR = BUSINESS_SERIES_EXTRA.orange;
/** 底轨走主题变量：深色 #3f3f46（不变），浅色 zinc-200（见 theme.css --og-chart-track） */
const TRACK_COLOR = CHART_CHROME.track;
const NEG_TEXT = "var(--og-tree-neg-text)";

type PosNode = {
  name: string;
  size?: number;
  depth: number;
  x: number;
  cy: number;
  isLeaf: boolean;
  hasChildren: boolean;
  expanded: boolean;
  path: string;
  children: PosNode[];
};

type Layout = {
  nodes: PosNode[];
  width: number;
  nodeW: number;
  gap: number;
};

/**
 * 布局规则：每一层的节点按「该层节点数」均分整个画布高度。
 * 每列都自顶到底铺满，视觉上下均衡。
 * 折叠：仅根节点（净利润）始终展开，其余节点是否展示下一级由 expanded 决定。
 */
function buildLayout(root: TreemapNode, boxW: number, boxH: number, expanded: Set<string>): Layout {
  // 1) 收集当前可见的各层节点（DFS 顺序保持父子顺序一致）
  const levels: { node: TreemapNode; path: string }[][] = [];
  const walk = (n: TreemapNode, d: number, path: string) => {
    (levels[d] ||= []).push({ node: n, path });
    const hasChildren = !!(n.children && n.children.length);
    const isExpanded = d === 0 || expanded.has(path);
    if (hasChildren && isExpanded) {
      n.children!.forEach((c) => walk(c, d + 1, `${path}/${c.name}`));
    }
  };
  walk(root, 0, root.name);
  const depthCount = levels.length;

  // 2) 根据宽度自适应节点宽与列间距；优先吃满 availableW，避免两侧空白
  const availableW = Math.max(320, boxW - PADDING_X - PADDING_R);
  let nodeW = Math.floor(Math.min(MAX_NODE_W, Math.max(MIN_NODE_W, availableW / (depthCount * 1.45))));
  let gap = depthCount > 1 ? (availableW - nodeW * depthCount) / (depthCount - 1) : 0;
  if (gap < MIN_GAP) {
    nodeW = Math.max(MIN_NODE_W, Math.floor((availableW - MIN_GAP * (depthCount - 1)) / depthCount));
    gap = depthCount > 1 ? (availableW - nodeW * depthCount) / (depthCount - 1) : 0;
  } else if (gap > MAX_GAP && depthCount > 0) {
    // 空隙过大时加宽节点，仍保证列跨度 = availableW
    const extra = (gap - MAX_GAP) * Math.max(1, depthCount - 1);
    nodeW = Math.min(Math.floor(nodeW + extra / depthCount), Math.floor(availableW / depthCount) - 4);
    gap = depthCount > 1 ? (availableW - nodeW * depthCount) / (depthCount - 1) : 0;
  }
  gap = Math.max(12, gap);

  const width = PADDING_X + PADDING_R + nodeW * depthCount + gap * Math.max(0, depthCount - 1);
  const usableH = Math.max(200, boxH - PADDING_Y * 2);

  // 3) 每层均分高度
  const posMap = new Map<TreemapNode, PosNode>();
  const all: PosNode[] = [];
  levels.forEach((lvl, d) => {
    const n = lvl.length;
    const step = usableH / Math.max(1, n);
    lvl.forEach(({ node, path }, i) => {
      const hasChildren = !!(node.children && node.children.length);
      const p: PosNode = {
        name: node.name,
        size: node.size,
        depth: d,
        x: PADDING_X + d * (nodeW + gap),
        cy: PADDING_Y + step * (i + 0.5),
        isLeaf: !hasChildren,
        hasChildren,
        expanded: d === 0 || expanded.has(path),
        path,
        children: [],
      };
      posMap.set(node, p);
      all.push(p);
    });
  });

  // 4) 建立父子索引（仅连接当前可见的节点）
  const link = (n: TreemapNode) => {
    const p = posMap.get(n);
    if (!p) return;
    (n.children || []).forEach((c) => {
      const cp = posMap.get(c);
      if (!cp) return;
      p.children.push(cp);
      link(c);
    });
  };
  link(root);

  return { nodes: all, width, nodeW, gap };
}

function collectLinks(nodes: PosNode[], nodeW: number, gap: number, links: string[]) {
  for (const n of nodes) {
    const x1 = n.x + nodeW;
    const midX = x1 + gap / 2;
    for (const c of n.children) {
      links.push(`M ${x1} ${n.cy} C ${midX} ${n.cy}, ${midX} ${c.cy}, ${c.x} ${c.cy}`);
    }
  }
}

/** 默认展开「项目核算」整条分支（含其所有祖先与下级） */
function initialExpanded(root: TreemapNode, target = "项目核算"): Set<string> {
  const set = new Set<string>();
  const addSubtree = (n: TreemapNode, path: string) => {
    if (n.name !== root.name && n.children?.length) set.add(path);
    (n.children || []).forEach((c) => addSubtree(c, `${path}/${c.name}`));
  };
  const find = (n: TreemapNode, path: string): boolean => {
    if (n.name === target) {
      addSubtree(n, path);
      return true;
    }
    const hit = (n.children || []).some((c) => find(c, `${path}/${c.name}`));
    if (hit) set.add(path);
    return hit;
  };
  find(root, root.name);
  return set;
}

function TreemapLegend() {
  return (
    <div className="flex items-center gap-4 text-[10px] text-zinc-400">
      <span className="flex items-center gap-1.5">
        <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: POS_COLOR }} />
        盈利
      </span>
      <span className="flex items-center gap-1.5">
        <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: NEG_COLOR }} />
        亏损
      </span>
    </div>
  );
}

/** 按正负统一配色：盈利蓝、亏损橙（叶子与汇总同色，不再分系列） */
function barFill(signed: number): string {
  return signed < 0 ? NEG_COLOR : POS_COLOR;
}

export function ProfitTreemap({
  data,
  embedded = false,
}: {
  data: TreemapNode;
  /** 叠层揭示内嵌：无 ModulePanel 外壳，撑满父级 */
  embedded?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 1200, h: 700 });
  // 默认展开项目核算分支；其余有下一级的节点保持折叠，点击「+」逐级展开
  const [expanded, setExpanded] = useState<Set<string>>(() => initialExpanded(data));
  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setBox({ w: el.clientWidth || 1200, h: el.clientHeight || 700 });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { nodes, width, nodeW, gap } = useMemo(
    () => buildLayout(data, box.w, box.h, expanded),
    [data, box.w, box.h, expanded],
  );

  const links = useMemo(() => {
    const ls: string[] = [];
    collectLinks(nodes, nodeW, gap, ls);
    return ls;
  }, [nodes, nodeW, gap]);

  /** 当前可见的最右一列（随折叠/展开变化）的深度 */
  const maxDepth = useMemo(() => nodes.reduce((m, n) => Math.max(m, n.depth), 0), [nodes]);

  const chart = (
    <div className="relative h-full min-h-0 w-full min-w-0">
      {!embedded && (
        <div className="pointer-events-none absolute -top-[28px] right-0 z-10">
          <TreemapLegend />
        </div>
      )}
      <div ref={containerRef} className="h-full w-full">
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${Math.max(width, box.w)} ${Math.max(1, box.h)}`}
          preserveAspectRatio="xMidYMid meet"
        >
          {links.map((d, i) => (
            <path key={i} d={d} fill="none" style={{ stroke: "var(--og-tree-link)" }} strokeWidth={1.1} />
          ))}
          {nodes.map((n, i) => {
            const x = n.x;
            const rootSize = Math.abs(data.size ?? 0);
            const signed = n.size ?? 0;
            const isNeg = signed < 0;
            const fillRatio = rootSize > 0 ? Math.min(1, Math.abs(signed) / rootSize) : 0;
            const fillW = Math.max(1.5, nodeW * fillRatio);
            const pct = rootSize > 0 ? (Math.abs(signed) / rootSize) * 100 : null;
            // 非叶子（汇总层级）数据条更高，叶子（最右端最细分列）保持细条
            const barH = n.isLeaf ? 7 : 13;
            // 所有节点统一：条居中，名称在条上方、数值+占比在条下方（叶子仅字号/条高更小）
            const barY = n.cy - barH / 2;
            const nameY = barY - (n.isLeaf ? 4 : 5);
            const valueY = barY + barH + (n.isLeaf ? 11 : 12);
            const valueText =
              n.size != null
                ? `${isNeg ? "−" : ""}${formatDecimal1(Math.abs(signed))}${pct != null ? `（${isNeg ? "−" : ""}${pct.toFixed(1)}%）` : ""}`
                : "";
            const isRightmostCol = n.depth === maxDepth;
            const nameMax = Math.max(5, Math.floor((nodeW - 8) / (n.isLeaf ? 10 : 11.5)));
            return (
              <g key={`${n.name}-${i}`}>
                {/* 底条 + 按占比填充（正负仅蓝/橙） */}
                <rect x={x} y={barY} width={nodeW} height={barH} rx={2.5} style={{ fill: TRACK_COLOR }} />
                <rect
                  x={x}
                  y={barY}
                  width={fillW}
                  height={barH}
                  rx={2.5}
                  fill={barFill(signed)}
                />
                {/* 名称在条上方（含最右端叶子列，不再与数值同行挤在条下） */}
                <text
                  x={x}
                  y={nameY}
                  style={{ fill: n.isLeaf ? "var(--og-tree-label)" : "var(--og-tree-label-strong)" }}
                  fontSize={n.isLeaf ? 10 : 11.5}
                  fontWeight={n.isLeaf ? 400 : 600}
                >
                  {truncate(n.name, nameMax)}
                </text>
                {/* 最右列横条：名称（上）贴条左缘左对齐；数值+占比（下）贴条右缘右对齐 */}
                <text
                  x={isRightmostCol ? x + Math.max(0, nodeW - 2) : x}
                  y={valueY}
                  textAnchor={isRightmostCol ? "end" : "start"}
                  data-tree-value={isRightmostCol ? "right" : undefined}
                  style={{
                    fill: isNeg ? NEG_TEXT : n.isLeaf ? "var(--og-tree-value)" : "var(--og-tree-value-strong)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                  fontSize={n.isLeaf ? 9.5 : 10.5}
                >
                  {valueText}
                </text>
                {/* 折叠/展开按钮：除净利润（根节点）外，有下一级的节点显示 */}
                {n.hasChildren && n.depth > 0 && (
                  <g
                    onClick={() => toggle(n.path)}
                    role="button"
                    aria-label={n.expanded ? "收起" : "展开"}
                    style={{ cursor: "pointer" }}
                  >
                    <title>{n.expanded ? "收起下一级" : "展开下一级"}</title>
                    <circle
                      cx={x + nodeW + 9}
                      cy={n.cy}
                      r={6.5}
                      style={{ fill: "var(--og-tree-btn-bg)", stroke: "var(--og-tree-btn-stroke)" }}
                      strokeWidth={1}
                    />
                    <text
                      x={x + nodeW + 9}
                      y={n.cy}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={11}
                      style={{ userSelect: "none", fill: "var(--og-tree-btn-text)" }}
                    >
                      {n.expanded ? "−" : "+"}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="mb-[var(--og-space-2)] flex min-w-0 shrink-0 items-center justify-between gap-[var(--og-space-2)]">
          <h3 className={`min-w-0 truncate ${BUSINESS_PANEL.title}`}>利润驱动-按业务</h3>
          <TreemapLegend />
        </div>
        <div className="h-full min-h-0 min-w-0 flex-1">{chart}</div>
      </div>
    );
  }

  return (
    <ModulePanel title="利润驱动-按业务" height="h-[560px]">
      {chart}
    </ModulePanel>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
