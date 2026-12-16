"use client";

import { BUSINESS_TAB } from "../lib/business_chart_colors";
import { OG_FLUID_SPACE } from "../lib/fluid_type";

export type BusinessTabItem<K extends string = string> = {
  key: K;
  label: string;
};

type Props<K extends string> = {
  title: string;
  tabs: readonly BusinessTabItem<K>[];
  active: K;
  onChange: (key: K) => void;
  ariaLabel: string;
  /** 是否加 header 下边距；默认 true */
  withHeaderMb?: boolean;
  className?: string;
};

/** Tailwind 需静态 class；仅支持 2–5 列 */
const COLS_CLASS: Record<number, string> = {
  2: "grid-cols-2",
  3: BUSINESS_TAB.listGridCols3,
  4: BUSINESS_TAB.listGridCols4,
  5: "grid-cols-5",
};

/**
 * 经营数据页签 chrome：标题与 tabs 同行、全宽灰底轨、选中条贴轨底。
 * 新闻政策 / 汇率等页复用，避免复制 BUSINESS_TAB 结构漂移。
 */
export function BusinessTabHeader<K extends string>({
  title,
  tabs,
  active,
  onChange,
  ariaLabel,
  withHeaderMb = true,
  className = "",
}: Props<K>) {
  const colsClass = COLS_CLASS[tabs.length] ?? BUSINESS_TAB.listGridCols4;

  /* 页签色走 html.dark / html.light 上的 --biz-tab-*（theme.css），勿再内联 DARK 覆盖浅色 */
  return (
    <div
      className={`${withHeaderMb ? OG_FLUID_SPACE.headerMb : ""} ${BUSINESS_TAB.rail} ${className}`.trim()}
    >
      <div className={BUSINESS_TAB.railPad}>
        <h1 className={BUSINESS_TAB.title}>{title}</h1>
        <nav className={BUSINESS_TAB.list} aria-label={ariaLabel}>
          <div className={`${BUSINESS_TAB.listGrid} ${colsClass}`}>
            {tabs.map((m) => {
              const isActive = active === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => onChange(m.key)}
                  aria-current={isActive ? "page" : undefined}
                  className={`${BUSINESS_TAB.itemBase} ${isActive ? BUSINESS_TAB.active : BUSINESS_TAB.idle}`}
                >
                  <span
                    className={`${BUSINESS_TAB.labelShell} ${
                      isActive ? BUSINESS_TAB.labelActive : BUSINESS_TAB.labelIdle
                    }`}
                  >
                    <span className={BUSINESS_TAB.labelSlot}>
                      <span className={BUSINESS_TAB.labelGhost} aria-hidden>
                        {m.label}
                      </span>
                      <span className={BUSINESS_TAB.labelText}>{m.label}</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}
