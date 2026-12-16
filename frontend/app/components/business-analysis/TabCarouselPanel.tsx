"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Pause, Play } from "lucide-react";
import { OG_FLUID_TEXT } from "../../lib/fluid_type";
import { OgScrollArea } from "../OgCustomScrollbar";

export type TabCarouselItem = {
  key: string;
  label: string;
  content: ReactNode;
};

/**
 * 「文件夹签 + 轮播」右栏（项目核算表 / 项目核算 共用）：
 * - 标签行：选中签贴内容框顶，无顶衔接横线；首签左缘 = 内容框左缘
 * - 轮播点 dots + 播放/暂停挺在标签行右侧；默认 10s 自动轮播，悬停暂停，手动操作后停止
 * - 子面板请自带 embedded 版式（无外框），避免双边
 * - scroll=false：视口适配型面板，内容框不挂滚动条
 */
export function TabCarouselPanel({
  tabs,
  ariaLabel,
  scroll = true,
  intervalMs = 10000,
}: {
  tabs: TabCarouselItem[];
  ariaLabel: string;
  scroll?: boolean;
  intervalMs?: number;
}) {
  const [activeKey, setActiveKey] = useState(tabs[0]?.key ?? "");
  const [autoPlay, setAutoPlay] = useState(true);
  const [hovering, setHovering] = useState(false);

  const keys = tabs.map((t) => t.key).join("|");

  useEffect(() => {
    if (!autoPlay || hovering || tabs.length < 2) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setActiveKey((cur) => {
        const i = tabs.findIndex((t) => t.key === cur);
        return tabs[(i + 1) % tabs.length].key;
      });
    }, intervalMs);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay, hovering, intervalMs, keys]);

  const select = (key: string) => {
    setActiveKey(key);
    setAutoPlay(false);
  };

  const activeIndex = Math.max(
    0,
    tabs.findIndex((t) => t.key === activeKey),
  );
  const active = tabs[activeIndex];
  if (!active) return null;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col og-clip-shadow"
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
    >
      <nav className="relative z-10 flex shrink-0 items-end gap-0.5" aria-label={ariaLabel}>
        {tabs.map((t) => {
          const isActive = t.key === active.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => select(t.key)}
              aria-current={isActive ? "true" : undefined}
              className={
                "relative min-w-0 max-w-[11rem] truncate px-3 py-2.5 font-medium leading-none transition-colors " +
                `${OG_FLUID_TEXT.body} ` +
                (isActive
                  ? "rounded-t-[length:var(--og-radius-panel)] border border-b-0 " +
                    "og-card-elev-tab border-zinc-800 bg-zinc-900/50 font-semibold text-zinc-100"
                  : "rounded-t-md text-zinc-500 hover:bg-zinc-900/30 hover:text-zinc-300")
              }
            >
              {t.label}
            </button>
          );
        })}
        <div className="mb-1.5 ml-auto flex shrink-0 items-center gap-2">
          <div className="flex items-center gap-1.5">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => select(t.key)}
                title={t.label}
                aria-label={t.label}
                className={
                  "h-1.5 rounded-full transition-all " +
                  (t.key === active.key ? "w-5 bg-blue-600" : "w-1.5 bg-zinc-600 hover:bg-zinc-500")
                }
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() => setAutoPlay((v) => !v)}
            title={autoPlay ? "暂停自动轮播" : "开始自动轮播"}
            aria-label={autoPlay ? "暂停自动轮播" : "开始自动轮播"}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors hover:text-zinc-300"
          >
            {autoPlay ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
        </div>
      </nav>

      {/* 内容框：无顶边（取消 tab↔面板衔接横线）；左缘与首签对齐 */}
      <div
        className={
          "og-card-elev min-h-0 min-w-0 flex-1 overflow-hidden border-x border-b border-zinc-800 bg-zinc-900/50 " +
          "rounded-b-[length:var(--og-radius-panel)] " +
          (activeIndex === 0
            ? "rounded-tr-[length:var(--og-radius-panel)]"
            : "rounded-t-[length:var(--og-radius-panel)]")
        }
      >
        {scroll ? (
          <OgScrollArea className="h-full min-h-0 min-w-0" contentClassName="h-full min-h-0" overflow="y">
            {active.content}
          </OgScrollArea>
        ) : (
          <div className="h-full min-h-0 min-w-0 overflow-hidden">{active.content}</div>
        )}
      </div>
    </div>
  );
}
