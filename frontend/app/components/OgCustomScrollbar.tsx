"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  computeOgScrollbarMetrics,
  type OgScrollbarMetrics,
} from "../lib/ogScrollbarMetrics";

export { computeOgScrollbarMetrics, type OgScrollbarMetrics };

/** 隐藏原生条；仍可滚轮 / 触控 / 键盘滚动。勿加在 .competitor-scroll 等故意无条区域。 */
export const OG_SCROLL_HOST_CLASS = "og-scroll-host";

const BAR_CROSS_PX = 10;
const MIN_THUMB_PX = 28;

export type OgScrollbarOrientation = "vertical" | "horizontal";

export type OgCustomScrollbarProps = {
  scrollRef: RefObject<HTMLElement | null>;
  className?: string;
  orientation?: OgScrollbarOrientation;
};

/**
 * 自绘滚动条（Chrome / Edge / Firefox 同源 DOM）：
 * 细轨道 + 胶囊 thumb + hover 高亮，无箭头。
 * 需挂在 `position: relative` 祖先内；目标元素加 `og-scroll-host` 以隐藏原生条。
 */
export function OgCustomScrollbar({
  scrollRef,
  className = "",
  orientation = "vertical",
}: OgCustomScrollbarProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState<OgScrollbarMetrics>({
    visible: false,
    thumbH: MIN_THUMB_PX,
    thumbTop: 0,
    maxScroll: 0,
    travel: 0,
  });
  const [thumbHover, setThumbHover] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    startPos: number;
    startScroll: number;
    travel: number;
    maxScroll: number;
  } | null>(null);
  const vertical = orientation === "vertical";

  const refresh = useCallback(() => {
    const el = scrollRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const trackInner = vertical
      ? Math.max(0, track.clientHeight)
      : Math.max(0, track.clientWidth);
    const next = vertical
      ? computeOgScrollbarMetrics(el.scrollHeight, el.clientHeight, el.scrollTop, trackInner)
      : computeOgScrollbarMetrics(el.scrollWidth, el.clientWidth, el.scrollLeft, trackInner);
    setMetrics((prev) => {
      if (
        prev.visible === next.visible &&
        prev.thumbH === next.thumbH &&
        prev.thumbTop === next.thumbTop &&
        prev.maxScroll === next.maxScroll &&
        prev.travel === next.travel
      ) {
        return prev;
      }
      return next;
    });
  }, [scrollRef, vertical]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    refresh();
    const onScroll = () => refresh();
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", refresh);

    const ro = new ResizeObserver(() => refresh());
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    if (trackRef.current) ro.observe(trackRef.current);

    const mo = new MutationObserver(() => refresh());
    mo.observe(el, { childList: true, subtree: true, characterData: true });

    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", refresh);
      ro.disconnect();
      mo.disconnect();
    };
  }, [scrollRef, refresh]);

  const onThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || !metrics.visible) return;
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current = {
      startPos: vertical ? e.clientY : e.clientX,
      startScroll: vertical ? el.scrollTop : el.scrollLeft,
      travel: metrics.travel,
      maxScroll: metrics.maxScroll,
    };
    setDragging(true);
  };

  const onThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const el = scrollRef.current;
    if (!drag || !el || drag.travel <= 0) return;
    const delta = (vertical ? e.clientY : e.clientX) - drag.startPos;
    const next = drag.startScroll + (delta / drag.travel) * drag.maxScroll;
    if (vertical) el.scrollTop = next;
    else el.scrollLeft = next;
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      try {
        (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    dragRef.current = null;
    setDragging(false);
    setThumbHover(false);
  };

  const onTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const el = scrollRef.current;
    const track = trackRef.current;
    if (!el || !track || metrics.maxScroll <= 0) return;
    const rect = track.getBoundingClientRect();
    const pos = vertical ? e.clientY - rect.top : e.clientX - rect.left;
    const thumbCenter = metrics.thumbTop + metrics.thumbH / 2;
    const page = (vertical ? el.clientHeight : el.clientWidth) * 0.9;
    if (vertical) {
      el.scrollBy({ top: pos < thumbCenter ? -page : page, behavior: "smooth" });
    } else {
      el.scrollBy({ left: pos < thumbCenter ? -page : page, behavior: "smooth" });
    }
  };

  const show = metrics.visible || dragging;

  return (
    <div
      className={
        (vertical
          ? `og-csb og-csb--vertical absolute inset-y-0 right-0 z-20 flex w-[var(--og-csb-cross)] flex-col items-stretch py-0.5 `
          : `og-csb og-csb--horizontal absolute inset-x-0 bottom-0 z-20 flex h-[var(--og-csb-cross)] flex-row items-stretch px-0.5 `) +
        "pointer-events-none" +
        (show ? "" : " opacity-0") +
        (className ? ` ${className}` : "")
      }
      style={{ "--og-csb-cross": `${BAR_CROSS_PX}px` } as CSSProperties}
      data-testid={vertical ? "og-custom-scrollbar" : "og-custom-scrollbar-x"}
      data-orientation={orientation}
      data-visible={show ? "true" : "false"}
      // 仅指针拖动的视觉轴；读屏/键盘仍走宿主元素的原生滚动
      aria-hidden
      role="presentation"
    >
      <div
        ref={trackRef}
        className={
          (vertical ? "og-csb__track relative min-h-0 flex-1 " : "og-csb__track relative min-w-0 flex-1 ") +
          (show ? "pointer-events-auto" : "pointer-events-none")
        }
        onPointerDown={show ? onTrackPointerDown : undefined}
      >
        {show ? (
          <div
            className={
              "og-csb__thumb absolute " +
              (vertical ? "left-1/2 -translate-x-1/2 " : "top-1/2 -translate-y-1/2 ") +
              (thumbHover || dragging ? "og-csb__thumb--active" : "")
            }
            style={
              vertical
                ? {
                    width: 6,
                    height: metrics.thumbH,
                    top: metrics.thumbTop,
                  }
                : {
                    height: 6,
                    width: metrics.thumbH,
                    left: metrics.thumbTop,
                  }
            }
            onPointerDown={onThumbPointerDown}
            onPointerMove={onThumbPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onPointerEnter={() => setThumbHover(true)}
            onPointerLeave={() => {
              if (!dragging) setThumbHover(false);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

export type OgScrollOverflow = "auto" | "y" | "x" | "hidden";

export type OgScrollAreaProps = {
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  contentRef?: RefObject<HTMLDivElement | null>;
  /** 映射到滚动宿主标签；主壳可用 main */
  as?: "div" | "main" | "nav" | "section";
  /** 主壳等需要防布局横跳时开启（padding 等价 scrollbar-gutter:stable） */
  reserveGutter?: boolean;
  /**
   * 滚动轴：
   * - auto：双向 overflow + 纵/横自绘条
   * - y / x：单轴
   * - hidden：裁切且不挂自绘条（用于「查看全部」折叠态等）
   */
  overflow?: OgScrollOverflow;
  /**
   * 宿主是否 `h-full`（默认 true，适配 flex 撑满）。
   * `max-h-*` 短列表请设 false，并把 max-h 写在 contentClassName。
   */
  fill?: boolean;
  /**
   * 是否挂自绘滚动条（默认 true）。
   * false：仍可滚轮/触控滚动，仅隐藏拖动轴 UI（原生条本就由 og-scroll-host 隐藏）。
   */
  showScrollbar?: boolean;
  "data-testid"?: string;
};

const OVERFLOW_CLASS: Record<OgScrollOverflow, string> = {
  auto: "overflow-auto",
  y: "overflow-y-auto overflow-x-hidden",
  x: "overflow-x-auto overflow-y-hidden",
  hidden: "overflow-hidden",
};

/**
 * 相对定位外壳 + 隐藏原生条的滚动宿主 + 自绘条。全站优先用此包装 overflow 区域。
 */
export function OgScrollArea({
  children,
  className = "",
  contentClassName = "",
  contentRef,
  as = "div",
  reserveGutter = false,
  overflow = "auto",
  fill = true,
  showScrollbar = true,
  "data-testid": testId,
}: OgScrollAreaProps) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      localRef.current = node;
      if (contentRef) {
        // RefObject.current 在类型上只读；运行时可写
        (contentRef as { current: HTMLDivElement | null }).current = node;
      }
    },
    [contentRef],
  );

  const Tag = as;
  const hostClass =
    `${OG_SCROLL_HOST_CLASS} min-h-0 min-w-0 ${OVERFLOW_CLASS[overflow]}` +
    (fill ? " h-full" : "") +
    (reserveGutter ? " og-scroll-host--gutter" : "") +
    (contentClassName ? ` ${contentClassName}` : "");

  const showVertical = showScrollbar && (overflow === "auto" || overflow === "y");
  const showHorizontal = showScrollbar && (overflow === "auto" || overflow === "x");

  return (
    <div className={`relative min-h-0 min-w-0 ${className}`}>
      <Tag ref={setRefs as never} className={hostClass} data-testid={testId}>
        {children}
      </Tag>
      {showVertical ? <OgCustomScrollbar scrollRef={localRef} orientation="vertical" /> : null}
      {showHorizontal ? <OgCustomScrollbar scrollRef={localRef} orientation="horizontal" /> : null}
    </div>
  );
}
