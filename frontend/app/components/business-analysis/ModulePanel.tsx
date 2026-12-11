import type { ReactNode } from "react";

/**
 * 统一的图表卡片外壳：与模块 3 的卡片风格一致
 * （深蓝渐变底 + 天蓝描边 + 青色加粗标题）
 */
export function ModulePanel({
  title,
  height = "h-[220px]",
  right,
  children,
}: {
  title: string;
  height?: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={
        "flex flex-col rounded-xl border border-sky-900/40 bg-gradient-to-br from-[#0a1421] to-[#0d1b2c] p-4 " +
        height
      }
    >
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-cyan-300">{title}</h3>
        {right}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
