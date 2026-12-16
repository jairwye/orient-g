"use client";

import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

/** 数字最小可缩字号（px）：再窄也不再缩，宁可溢出也不截断、不换行 */
export const FIT_TEXT_MIN_PX = 9;

/** 经营总览 KPI 主数 fill 模式默认上限（px≈5rem）；实际还会被容器高度进一步夹紧 */
export const FIT_TEXT_HERO_MAX_PX = 80;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function fitsInBox(inner: HTMLElement, availW: number, availH: number): boolean {
  const r = inner.getBoundingClientRect();
  if (r.width > availW + 0.5) return false;
  if (availH > 0 && r.height > availH + 0.5) return false;
  return true;
}

/**
 * 单行自适应字号：不换行、不截断。
 *
 * mode="shrink"（默认，表格列）：
 * - 外层 block 填满所在格；真实文字绝对定位（不参与固有宽度），
 *   另放一份不可见「最小字号」占位参与列宽计算 → 列最窄也能容纳 minPx 字号的完整数字；
 * - 内容比可用宽度宽时按比例缩小（下限 minPx）。
 *
 * mode="fill"（KPI 主数等）：
 * - 外层需有明确宽高（如 h-full）；在 [minPx, maxPx] 内二分取能完整装下的最大字号，
 *   同时受可用宽、高约束，优先吃满空间；到 minPx 仍放不下则不再缩小（外层可略裁，不换行）；
 * - 不使用 minPx 占位撑高（高度由父级 flex/grid 分配）。
 *
 * 共用：ResizeObserver + fonts.ready 重算；watch 触发内容变更；结果写 data-fit-px。
 */
export function FitText({
  children,
  watch,
  className = "",
  style,
  minPx = FIT_TEXT_MIN_PX,
  maxPx,
  mode = "shrink",
  align = "right",
  vAlign = "top",
}: {
  children: ReactNode;
  /** 内容签名；变化时重新测量 */
  watch?: string | number | null;
  className?: string;
  style?: CSSProperties;
  minPx?: number;
  /** fill 模式字号上限（px）；未传则取 CSS 字号与 FIT_TEXT_HERO_MAX_PX 的较大合理值 */
  maxPx?: number;
  /** shrink：仅超宽缩小；fill：在上下限内取最大可完整显示的字号 */
  mode?: "shrink" | "fill";
  align?: "left" | "right" | "center";
  /** 缩小后的字在外层高度内：top（默认，表格）/ middle / bottom（主数+单位底对齐） */
  vAlign?: "top" | "middle" | "bottom";
}) {
  const outerRef = useRef<HTMLSpanElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);

  const fit = useRef(() => {});
  fit.current = () => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const availW = outer.clientWidth;
    const availH = outer.clientHeight;
    if (availW <= 0) {
      outer.removeAttribute("data-fit-px");
      return;
    }

    if (mode === "fill") {
      inner.style.fontSize = "";
      const cssBase = parseFloat(getComputedStyle(inner).fontSize) || 14;
      let hi = maxPx != null && Number.isFinite(maxPx) ? maxPx : Math.max(cssBase, FIT_TEXT_HERO_MAX_PX);
      if (availH > 0) hi = Math.min(hi, availH * 0.98);
      hi = Math.max(minPx, Math.floor(hi * 10) / 10);
      const cap = hi;

      let lo = minPx;
      let best = minPx;
      for (let i = 0; i < 18; i += 1) {
        const mid = Math.floor(((lo + hi) / 2) * 10) / 10;
        inner.style.fontSize = `${mid}px`;
        if (fitsInBox(inner, availW, availH)) {
          best = mid;
          lo = mid;
        } else {
          hi = mid;
        }
        if (hi - lo < 0.15) break;
      }
      inner.style.fontSize = `${best}px`;
      for (let i = 0; i < 8 && best > minPx; i += 1) {
        if (fitsInBox(inner, availW, availH)) break;
        best = Math.max(minPx, Math.floor((best - 0.3) * 10) / 10);
        inner.style.fontSize = `${best}px`;
      }
      // 若仍略有余量，向 cap 再顶一档（二分可能停在偏小）
      let probe = Math.min(cap, Math.floor((best + 0.5) * 10) / 10);
      while (probe > best + 0.05) {
        inner.style.fontSize = `${probe}px`;
        if (!fitsInBox(inner, availW, availH)) break;
        best = probe;
        probe = Math.min(cap, Math.floor((best + 0.5) * 10) / 10);
      }
      inner.style.fontSize = `${best}px`;
      outer.setAttribute("data-fit-px", String(best));
      return;
    }

    // shrink：仅宽向缩小
    inner.style.fontSize = "";
    const base = parseFloat(getComputedStyle(inner).fontSize) || 14;
    let need = inner.getBoundingClientRect().width;
    if (need <= availW + 0.01) {
      outer.setAttribute("data-fit-px", String(Math.round(base * 10) / 10));
      return;
    }
    let size = Math.max(minPx, Math.floor(((base * availW) / need) * 10) / 10);
    inner.style.fontSize = `${size}px`;
    // 字体 hinting 非线性：必要时再逐级收紧
    for (let i = 0; i < 6 && size > minPx; i += 1) {
      need = inner.getBoundingClientRect().width;
      if (need <= availW + 0.01) break;
      size = Math.max(minPx, Math.floor((size - 0.3) * 10) / 10);
      inner.style.fontSize = `${size}px`;
    }
    outer.setAttribute("data-fit-px", String(size));
  };

  useIsoLayoutEffect(() => {
    fit.current();
  }, [watch, minPx, maxPx, mode]);

  useEffect(() => {
    const outer = outerRef.current;
    if (!outer) return;
    // 缩放只改内层绝对定位文字，不影响外层宽度，故无需防回环
    const ro = new ResizeObserver(() => fit.current());
    ro.observe(outer);
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) fit.current();
    });
    return () => {
      cancelled = true;
      ro.disconnect();
    };
  }, []);

  const right = align === "right";
  const alignCls = align === "center" ? "text-center" : right ? "text-right" : "text-left";
  const vPosCls =
    vAlign === "middle"
      ? " top-1/2 -translate-y-1/2"
      : vAlign === "bottom"
        ? " bottom-0"
        : " top-0";
  const innerPosCls =
    (align === "center" ? "left-1/2 -translate-x-1/2" : right ? "right-0" : "left-0") + vPosCls;
  const fill = mode === "fill";
  return (
    <span
      ref={outerRef}
      data-fit-text=""
      data-fit-mode={mode}
      className={`relative block min-w-0 whitespace-nowrap ${fill ? "h-full w-full overflow-hidden" : ""} ${alignCls} ${className}`}
      style={style}
    >
      {/* shrink：占位撑列宽；fill：高度由父级分配，不放 minPx 占位以免干扰 */}
      {!fill ? (
        <span
          aria-hidden="true"
          className="pointer-events-none invisible block select-none whitespace-nowrap"
          style={{ fontSize: minPx }}
        >
          {children}
        </span>
      ) : null}
      <span
        ref={innerRef}
        className={`absolute whitespace-nowrap ${fill ? "inline-flex items-baseline" : "inline-block"} ${innerPosCls}`}
      >
        {children}
      </span>
    </span>
  );
}
