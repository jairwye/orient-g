"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { BUSINESS_CHART_COLORS } from "../../lib/business_chart_colors";

/** 默认最右端：上层「按业务」全显（100%），可拖到 0% 全露底层「按科目」 */
const DEFAULT_RATIO = 1;
const MIN_RATIO = 0;
const MAX_RATIO = 1;
const KEY_STEP = 0.04;

/** 接外层 pageShell：吃满可用高，勿再自写 100vh clamp 封顶 */
const DEFAULT_HEIGHT = "h-full min-h-0 flex-1";

/**
 * 把手中心距左右边的内缩（约 w-11 一半 + 描边余量）。
 * 裁切比例仍用原始 ratio；仅把手视觉/命中区端点内缩，避免父级 overflow 裁成半截。
 */
const HANDLE_EDGE_INSET_PX = 28;

/**
 * 图层左右安全边距：刚好躲过端点把手（中心 inset 28 + pill 半宽 ~14 ≈ 42，
 * 对齐命中壳 w-11≈44）。此前 clamp(3.5rem…4.5rem)≈56–72 偏多，收紧到 44。
 */
const LAYER_SAFE_X = "pl-11 pr-11";

const BLUE = BUSINESS_CHART_COLORS.current;
/** 把手 active（hover∨drag）描边：与 pill 近白一致 */
const HANDLE_ACTIVE_STROKE = "var(--og-text)";
/** 通高空心轨：静止即可见空心，外宽须 ≥ 描边×2 + 可读内腔 */
const RAIL_WIDTH_IDLE = 10;
const RAIL_WIDTH_ACTIVE = 12;
const RAIL_STROKE_IDLE = 1.75;
const RAIL_STROKE_ACTIVE = 2;

const RAIL_MASK =
  "linear-gradient(to bottom, transparent 0, #000 18px, #000 calc(100% - 18px), transparent 100%)";

type ProfitDriversRevealProps = {
  /** 上层：利润驱动-按业务 */
  top: ReactNode;
  /** 下层：利润驱动-按科目 */
  bottom: ReactNode;
  /** 容器高度 class；默认流体铺满可用视口 */
  heightClassName?: string;
};

/** 通高空心蓝轨（静止即透明填充+站点蓝描边）+ 中部 pill；active 与 pill 同语义近白描边 */
function HandleVisual({ active }: { active: boolean }) {
  return (
    <>
      <div
        className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 box-border rounded-full border-solid bg-transparent transition-[border-color,border-width,box-shadow,width] duration-150"
        style={{
          width: active ? RAIL_WIDTH_ACTIVE : RAIL_WIDTH_IDLE,
          borderWidth: active ? RAIL_STROKE_ACTIVE : RAIL_STROKE_IDLE,
          borderColor: active ? HANDLE_ACTIVE_STROKE : BLUE,
          boxShadow: active
            ? `0 0 0 2px ${BLUE}44, 0 2px 10px rgba(0,0,0,0.35)`
            : "none",
          WebkitMaskImage: RAIL_MASK,
          maskImage: RAIL_MASK,
        }}
        aria-hidden
      />
      <div
        className="pointer-events-none absolute top-1/2 left-1/2 flex h-14 w-7 flex-col items-center justify-center gap-1 rounded-full border-2 transition-[background-color,border-color,box-shadow,transform] duration-150"
        style={{
          borderColor: active ? HANDLE_ACTIVE_STROKE : BLUE,
          background: "var(--og-reveal-handle-bg)",
          boxShadow: active
            ? `0 0 0 2px ${BLUE}44, 0 3px 12px rgba(0,0,0,0.5)`
            : "0 0 0 1px color-mix(in srgb, var(--og-text) 25%, transparent), 0 2px 8px rgba(0,0,0,0.4)",
          transform: active ? "translate(-50%, -50%) scale(1.06)" : "translate(-50%, -50%)",
        }}
        aria-hidden
      >
        <span
          className="h-[2.5px] w-3.5 rounded-full"
          style={{ background: active ? HANDLE_ACTIVE_STROKE : BLUE }}
        />
        <span
          className="h-[2.5px] w-3.5 rounded-full"
          style={{ background: active ? HANDLE_ACTIVE_STROKE : BLUE }}
        />
        <span
          className="h-[2.5px] w-3.5 rounded-full"
          style={{ background: active ? HANDLE_ACTIVE_STROKE : BLUE }}
        />
      </div>
    </>
  );
}

/**
 * SankeyMATIC 式双层揭示：竖向把手左右拖，左移露底层「按科目」，右移盖回「按业务」。
 * 两层均为 absolute 铺满；上层用 clip-path 裁切，避免拖拽时图表 reflow。
 * 把手：left = clamp(inset, ratio%, 100%-inset) + translateX(-50%)；
 * 外壳 overflow:visible，仅图层 overflow:hidden。
 */
export function ProfitDriversReveal({
  top,
  bottom,
  heightClassName = DEFAULT_HEIGHT,
}: ProfitDriversRevealProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(DEFAULT_RATIO);
  const [dragging, setDragging] = useState(false);
  const [hovering, setHovering] = useState(false);

  const clampRatio = useCallback((v: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, v)), []);

  const ratioFromClientX = useCallback(
    (clientX: number) => {
      const el = shellRef.current;
      if (!el) return DEFAULT_RATIO;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return DEFAULT_RATIO;
      return clampRatio((clientX - rect.left) / rect.width);
    },
    [clampRatio],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setRatio(ratioFromClientX(e.clientX));
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    setRatio(ratioFromClientX(e.clientX));
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setRatio((r) => clampRatio(r - KEY_STEP));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setRatio((r) => clampRatio(r + KEY_STEP));
    } else if (e.key === "Home") {
      e.preventDefault();
      setRatio(MIN_RATIO);
    } else if (e.key === "End") {
      e.preventDefault();
      setRatio(MAX_RATIO);
    }
  };

  useEffect(() => {
    if (!dragging) return;
    const prev = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = prev;
    };
  }, [dragging]);

  const pct = Math.round(ratio * 100);
  const clipRight = `${100 - pct}%`;
  const active = dragging || hovering;

  return (
    <div
      ref={shellRef}
      className={`og-card-elev relative min-w-0 overflow-visible rounded-[length:var(--og-radius-panel)] border border-zinc-800 bg-zinc-900/50 ${heightClassName}`}
      data-profit-drivers-reveal
    >
      {/* 底层：按科目 — 左右仅留躲把手的最小安全边 */}
      <div
        className={`absolute inset-0 z-0 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[inherit] og-reveal-layer py-[var(--og-space-2)] ${LAYER_SAFE_X}`}
        style={{ pointerEvents: dragging || ratio >= MAX_RATIO - 0.001 ? "none" : "auto" }}
        aria-hidden={ratio >= 0.999}
      >
        {bottom}
      </div>

      {/* 上层：按业务（树图）— clip-path 裁切，布局始终全宽 */}
      <div
        className={`absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[inherit] og-reveal-layer py-[var(--og-space-2)] ${LAYER_SAFE_X}`}
        style={{
          clipPath: `inset(0 ${clipRight} 0 0)`,
          pointerEvents: dragging || ratio <= MIN_RATIO + 0.001 ? "none" : "auto",
        }}
        aria-hidden={ratio <= 0.001}
      >
        {top}
      </div>

      {/* 竖向把手：通高可拖；无顶底端帽底色块、无左右标签 */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="利润驱动视图分割：左移露出按科目，右移盖回按业务"
        aria-valuemin={Math.round(MIN_RATIO * 100)}
        aria-valuemax={Math.round(MAX_RATIO * 100)}
        aria-valuenow={pct}
        aria-valuetext={`按业务 ${pct}%，按科目 ${100 - pct}%`}
        title="拖动手柄：左移露出按科目，右移盖回按业务"
        className="absolute inset-y-0 z-30 w-11 cursor-col-resize touch-none outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60"
        style={{
          left: `clamp(${HANDLE_EDGE_INSET_PX}px, ${pct}%, calc(100% - ${HANDLE_EDGE_INSET_PX}px))`,
          transform: "translateX(-50%)",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        onPointerEnter={() => setHovering(true)}
        onPointerLeave={() => setHovering(false)}
      >
        <HandleVisual active={active} />
      </div>
    </div>
  );
}
