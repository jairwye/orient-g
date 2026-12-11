"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ModulePanel } from "./ModulePanel";
import { formatDecimal1 } from "../../competitor/lib/format";
import type { TreemapNode } from "./types";

const NODE_H = 28;
const PADDING_Y = 0;
const PADDING_X = 20;
const MIN_GAP = 34;
const MAX_GAP = 90;
const MIN_NODE_W = 120;
const MAX_NODE_W = 190;

// 方案 A：同色相深浅两档 —— 汇总层深蓝、项目层浅蓝
const AGG_COLOR = "#2563eb";   // 汇总层数据条
const LEAF_COLOR = "#60a5fa";  // 项目层数据条
const TRACK_COLOR = "#23303f"; // 底条
const NEG_COLOR = "#b4445c";   // 亏损条
const NEG_TEXT = "#f3aab8";    // 亏损数值文字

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

  // 2) 根据宽度自适应节点宽与列间距
  const availableW = Math.max(320, boxW - PADDING_X * 2);
  let nodeW = Math.floor(Math.min(MAX_NODE_W, Math.max(MIN_NODE_W, availableW / (depthCount * 1.55))));
  let gap = depthCount > 1 ? (availableW - nodeW * depthCount) / (depthCount - 1) : 0;
  if (gap < MIN_GAP) {
    nodeW = Math.max(MIN_NODE_W, Math.floor((availableW - MIN_GAP * (depthCount - 1)) / depthCount));
    gap = depthCount > 1 ? (availableW - nodeW * depthCount) / (depthCount - 1) : 0;
  }
  gap = Math.min(MAX_GAP, Math.max(12, gap));

  const width = PADDING_X * 2 + nodeW * depthCount + gap * (depthCount - 1);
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

export function ProfitTreemap({ data }: { data: TreemapNode }) {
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

  return (
    <ModulePanel title="利润驱动-按业务" height="h-[560px]">
      <div className="relative h-full w-full">
        {/* 图例悬浮在标题行右侧，不占用图表布局，树的坐标保持不变 */}
        <div className="pointer-events-none absolute -top-[28px] right-0 z-10 flex items-center gap-4 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: AGG_COLOR }} />
            盈利
          </span>
          <span className="flex items-center gap-1.5">
            <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: NEG_COLOR }} />
            亏损
          </span>
        </div>
        <div ref={containerRef} className="h-full w-full">
          <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${box.h}`}
          preserveAspectRatio="xMidYMid meet"
        >
          {links.map((d, i) => (
            <path key={i} d={d} fill="none" stroke="#4b5563" strokeWidth={1.1} />
          ))}
          {nodes.map((n, i) => {
            const x = n.x;
            const rootSize = Math.abs(data.size ?? 0);
            const signed = n.size ?? 0;
            const isNeg = signed < 0;
            const ratio = rootSize > 0 ? Math.min(1, Math.abs(signed) / rootSize) : 0;
            const fillW = Math.max(1.5, nodeW * ratio);
            const pct = rootSize > 0 ? (Math.abs(signed) / rootSize) * 100 : null;
            // 非叶子（汇总层级）数据条更高，叶子保持细条
            const barH = n.isLeaf ? 7 : 13;
            const barY = n.cy - (n.isLeaf ? 11 : 14);
            // 负数用「−」号 + 亏损色条，与正值区分
            const valueText = n.size != null
              ? `${isNeg ? "−" : ""}${formatDecimal1(Math.abs(signed))}${pct != null ? `（${isNeg ? "−" : ""}${pct.toFixed(1)}%）` : ""}`
              : "";
            return (
              <g key={`${n.name}-${i}`}>
                {/* 底条 + 按占比填充 */}
                <rect x={x} y={barY} width={nodeW} height={barH} rx={2.5} fill={TRACK_COLOR} />
                <rect
                  x={x}
                  y={barY}
                  width={fillW}
                  height={barH}
                  rx={2.5}
                  fill={isNeg ? NEG_COLOR : n.isLeaf ? LEAF_COLOR : AGG_COLOR}
                />
                {/* 文字与数字统一放在数据条下方；汇总层级下移并放大 */}
                <text
                  x={x}
                  y={n.cy + (n.isLeaf ? 7 : 13)}
                  fill={n.isLeaf ? "#d4d4d8" : "#f3f4f6"}
                  fontSize={n.isLeaf ? 10 : 11.5}
                  fontWeight={n.isLeaf ? 400 : 600}
                >
                  {truncate(n.name, Math.max(5, Math.floor((nodeW - 60) / (n.isLeaf ? 10 : 11.5))))}
                </text>
                <text
                  x={x + nodeW}
                  y={n.cy + (n.isLeaf ? 7 : 13)}
                  textAnchor="end"
                  fill={isNeg ? NEG_TEXT : n.isLeaf ? "#9ca3af" : "#d1d5db"}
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
                      fill="#18181b"
                      stroke="#52525b"
                      strokeWidth={1}
                    />
                    <text
                      x={x + nodeW + 9}
                      y={n.cy}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={11}
                      fill="#d4d4d8"
                      style={{ userSelect: "none" }}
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
    </ModulePanel>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
