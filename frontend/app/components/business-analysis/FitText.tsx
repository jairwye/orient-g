"use client";

import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

/** 数字最小可缩字号（px）：再窄也不再缩，宁可溢出也不截断、不换行 */
export const FIT_TEXT_MIN_PX = 9;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * 单行自适应字号：不换行、不截断；内容比可用宽度宽时按比例缩小字号（下限 minPx）。
 * - 外层 block 填满所在格；真实文字绝对定位（不参与固有宽度），
 *   另放一份不可见「最小字号」占位参与列宽计算 → 列最窄也能容纳 minPx 字号的完整数字，
 *   且多余宽度按内容比例分配给各列；
 * - 以外层 clientWidth 为可用宽度，ResizeObserver 监听窗口/列宽变化重算；
 * - 内容变化请通过 `watch` 传入可序列化签名（如格式化后的文本）触发重算；
 * - 缩放结果写在 `data-fit-px`，便于实测。
 * - 对齐：默认右对齐（数字列）。
 */
export function FitText({
  children,
  watch,
  className = "",
  style,
  minPx = FIT_TEXT_MIN_PX,
  align = "right",
  vAlign = "top",
}: {
  children: ReactNode;
  /** 内容签名；变化时重新测量 */
  watch?: string | number | null;
  className?: string;
  style?: CSSProperties;
  minPx?: number;
  align?: "left" | "right" | "center";
  /** 缩小后的字在外层高度内：top（默认，表格）/ middle（卡片副数据，外层需自带高度） */
  vAlign?: "top" | "middle";
}) {
  const outerRef = useRef<HTMLSpanElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);

  const fit = useRef(() => {});
  fit.current = () => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    inner.style.fontSize = "";
    const avail = outer.clientWidth;
    if (avail <= 0) {
      outer.removeAttribute("data-fit-px");
      return;
    }
    const base = parseFloat(getComputedStyle(inner).fontSize) || 14;
    let need = inner.getBoundingClientRect().width;
    if (need <= avail + 0.01) {
      outer.setAttribute("data-fit-px", String(Math.round(base * 10) / 10));
      return;
    }
    let size = Math.max(minPx, Math.floor(((base * avail) / need) * 10) / 10);
    inner.style.fontSize = `${size}px`;
    // 字体 hinting 非线性：必要时再逐级收紧
    for (let i = 0; i < 6 && size > minPx; i += 1) {
      need = inner.getBoundingClientRect().width;
      if (need <= avail + 0.01) break;
      size = Math.max(minPx, Math.floor((size - 0.3) * 10) / 10);
      inner.style.fontSize = `${size}px`;
    }
    outer.setAttribute("data-fit-px", String(size));
  };

  useIsoLayoutEffect(() => {
    fit.current();
  }, [watch, minPx]);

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
  const innerPosCls =
    (align === "center" ? "left-1/2 -translate-x-1/2" : right ? "right-0" : "left-0") +
    (vAlign === "middle" ? " top-1/2 -translate-y-1/2" : " top-0");
  return (
    <span
      ref={outerRef}
      data-fit-text=""
      className={`relative block min-w-0 whitespace-nowrap ${alignCls} ${className}`}
      style={style}
    >
      {/* 占位：最小字号下的完整内容，只撑列宽与行高，不可见 */}
      <span
        aria-hidden="true"
        className="pointer-events-none invisible block select-none whitespace-nowrap"
        style={{ fontSize: minPx }}
      >
        {children}
      </span>
      <span
        ref={innerRef}
        className={`absolute inline-block whitespace-nowrap ${innerPosCls}`}
      >
        {children}
      </span>
    </span>
  );
}
