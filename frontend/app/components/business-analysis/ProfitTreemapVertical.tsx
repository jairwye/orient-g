"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ModulePanel } from "./ModulePanel";
import { formatDecimal1 } from "../../competitor/lib/format";
import type { TreemapNode } from "./types";

const NODE_H = 32;
const LEVEL_H = 130;
const LEAF_GAP = 16;
const PADDING = 28;

// 业务线色系（父级最深、逐级变浅）
const BUSINESS_LINE: Record<string, string> = {
  净利润: "root",
  生产经营: "blue",
  项目核算: "blue",
  端游: "green",
  手游: "cyan",
  老IP: "cyan",
  新项目: "cyan",
  自研项目: "cyan",
  不参与核算项目: "slate",
  中后台序列: "indigo",
  非生产经营: "pink",
};

const LINE_BASE_DEPTH: Record<string, number> = {
  root: 0,
  blue: 1,
  green: 2,
  cyan: 2,
  slate: 2,
  indigo: 2,
  pink: 1,
};

const LINE_PALETTES: Record<string, string[]> = {
  root: ["#1e40af"],
  blue: ["#17406e", "#1e4a8a", "#2c5f9e", "#3d75b3", "#5b8fc4"],
  green: ["#153b30", "#1b4438", "#235848", "#2f6f5b", "#428b73"],
  cyan: ["#11454f", "#155263", "#1d6a7d", "#2a8396", "#3f9aac"],
  slate: ["#2e3a4c", "#3a4a5f", "#4d5e75", "#64768e", "#8292a8"],
  indigo: ["#2d2b5e", "#3b3670", "#4b4689", "#625ca5", "#837dc2"],
  pink: ["#4a3340", "#5a4353", "#6e5468", "#8a6d80", "#a8919e"],
};

function colorFor(line: string, depth: number): string {
  const palette = LINE_PALETTES[line] || LINE_PALETTES.blue;
  const base = LINE_BASE_DEPTH[line] ?? 0;
  const local = Math.max(0, depth - base);
  return palette[Math.min(local, palette.length - 1)];
}

/**
 * 该版本只展示到「分类」层级：
 * - 手游下的 老IP/新项目/自研项目 不再展开项目
 * - 端游 直接挂 4 个端游项目（端游老IP 这一层合并掉）
 * - 非生产经营 放在最左侧
 */
function simplify(root: TreemapNode): TreemapNode {
  const NO_EXPAND = new Set(["老IP", "新项目", "自研项目"]);

  const walk = (n: TreemapNode): TreemapNode => {
    if (NO_EXPAND.has(n.name)) {
      return { name: n.name, size: n.size };
    }
    if (n.name === "端游") {
      const ip = (n.children || []).find((c) => c.name === "端游老IP");
      const kids = ip ? ip.children || [] : [];
      return { name: n.name, size: n.size, children: kids.map(walk) };
    }
    return { ...n, children: (n.children || []).map(walk) };
  };

  const simplified = walk(root);
  // 非生产经营放最左
  const children = [...(simplified.children || [])];
  children.sort((a, b) => (a.name === "非生产经营" ? -1 : b.name === "非生产经营" ? 1 : 0));
  return { ...simplified, children };
}

type PosNode = {
  name: string;
  size?: number;
  depth: number;
  cx: number;
  y: number;
  line: string;
  children: PosNode[];
};

function layout(node: TreemapNode, depth: number, counter: { n: number }, nodeW: number, parentLine: string): PosNode {
  const line = BUSINESS_LINE[node.name] || parentLine;
  const children = (node.children || []).map((c) => layout(c, depth + 1, counter, nodeW, line));
  let cx: number;
  if (children.length === 0) {
    cx = PADDING + counter.n * (nodeW + LEAF_GAP) + nodeW / 2;
    counter.n += 1;
  } else {
    cx = (children[0].cx + children[children.length - 1].cx) / 2;
  }
  return { name: node.name, size: node.size, depth, cx, y: depth * LEVEL_H, line, children };
}

function countLeaves(n: TreemapNode): number {
  const ch = n.children || [];
  if (ch.length === 0) return 1;
  return ch.reduce((s, c) => s + countLeaves(c), 0);
}

/** 正交（直角）连线：父节点中线下探 → 水平横杆 → 各子节点垂直下落 */
function collectEdges(n: PosNode, edges: { x1: number; y1: number; x2: number; y2: number }[]) {
  if (n.children.length === 0) return;
  const midY = n.y + NODE_H + (LEVEL_H - NODE_H) / 2;
  edges.push({ x1: n.cx, y1: n.y + NODE_H, x2: n.cx, y2: midY });
  const first = n.children[0];
  const last = n.children[n.children.length - 1];
  edges.push({ x1: first.cx, y1: midY, x2: last.cx, y2: midY });
  for (const c of n.children) {
    edges.push({ x1: c.cx, y1: midY, x2: c.cx, y2: c.y });
    collectEdges(c, edges);
  }
}

export function ProfitTreemapVertical({ data }: { data: TreemapNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(1200);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setBoxW(el.clientWidth || 1200);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tree = useMemo(() => simplify(data), [data]);
  const leafCount = useMemo(() => countLeaves(tree), [tree]);

  const nodeW = useMemo(() => {
    const w = Math.floor((boxW - PADDING * 2) / Math.max(1, leafCount)) - LEAF_GAP;
    return Math.max(66, Math.min(160, w));
  }, [boxW, leafCount]);

  const { root, width, height } = useMemo(() => {
    const counter = { n: 0 };
    const r = layout(tree, 0, counter, nodeW, "root");
    const w = PADDING * 2 + counter.n * nodeW + (counter.n - 1) * LEAF_GAP;
    const maxDepth = maxDepthOf(r);
    return { root: r, width: w, height: maxDepth * LEVEL_H + NODE_H + PADDING };
  }, [tree, nodeW]);

  const edges = useMemo(() => {
    const es: { x1: number; y1: number; x2: number; y2: number }[] = [];
    collectEdges(root, es);
    return es;
  }, [root]);

  const nodes = useMemo(() => flatten(root), [root]);
  const rootSize = Math.abs(data.size ?? 0);

  return (
    <ModulePanel title="利润驱动-按业务（纵向树）" height="h-[720px]">
      <div ref={containerRef} className="h-full w-full">
        <svg width="100%" height="100%" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
          {edges.map((e, i) => (
            <line key={i} x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} stroke="#4b5563" strokeWidth={1.2} />
          ))}
          {nodes.map((n, i) => {
            const fill = colorFor(n.line, n.depth);
            const x = n.cx - nodeW / 2;
            const pct = rootSize > 0 && n.size != null ? (Math.abs(n.size) / rootSize) * 100 : null;
            const isNeg = (n.size ?? 0) < 0;
            const valueText =
              n.size != null
                ? `${isNeg ? "−" : ""}${formatDecimal1(Math.abs(n.size))}${pct != null ? `（${isNeg ? "−" : ""}${pct.toFixed(1)}%）` : ""}`
                : "";
            return (
              <g key={`${n.name}-${i}`}>
                <rect x={x} y={n.y} width={nodeW} height={NODE_H} rx={6} fill={fill} stroke="#0b0b0d" strokeWidth={1} />
                <text x={n.cx} y={n.y + 13} textAnchor="middle" fill="#fff" fontSize={11.5} fontWeight={600}>
                  {truncate(n.name, Math.max(5, Math.floor(nodeW / 11)))}
                </text>
                {valueText && (
                  <text x={n.cx} y={n.y + 26} textAnchor="middle" fill="#dbeafe" fontSize={9.5}>
                    {valueText}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </ModulePanel>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function maxDepthOf(n: PosNode, depth = 0): number {
  return n.children.reduce((m, c) => Math.max(m, maxDepthOf(c, depth + 1)), depth);
}

function flatten(n: PosNode): PosNode[] {
  const result: PosNode[] = [n];
  for (const c of n.children) result.push(...flatten(c));
  return result;
}
