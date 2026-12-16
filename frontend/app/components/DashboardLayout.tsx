"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  FileText,
  TrendingUp,
  Newspaper,
  Wrench,
  Settings,
  MessageCircle,
  Network,
  Trophy,
} from "lucide-react";
import { useAuth } from "../contexts/AuthContext";
import { BUSINESS_CHART_COLORS } from "../lib/business_chart_colors";
import { BigpdfGlobalShell } from "./bigpdf/BigpdfGlobalShell";
import FloatingSettings from "./FloatingSettings";
import { OG_SCROLL_HOST_CLASS, OgCustomScrollbar } from "./OgCustomScrollbar";

/** 经营数据（/）需 view_business_dashboard：管理层 或 管理员 或 部门=财务部，见规划 2.a */
const businessDashboardNavItem = { href: "/", label: "经营数据", icon: BarChart3 };

const baseNavItems = [
  { href: "/ai-interaction", label: "AI内网", icon: MessageCircle },
  { href: "/policy-news", label: "新闻政策", icon: Newspaper },
  { href: "/exchange", label: "汇率趋势", icon: TrendingUp },
  { href: "/contracts", label: "合同台账", icon: FileText },
  { href: "/utils", label: "实用工具", icon: Wrench },
];

/** 竞品财报（/competitor）需 view_business_dashboard：管理层 / 财务部 / 管理员，见 specs 1.2.3.c */
const competitorNavItem = { href: "/competitor", label: "竞品财报", icon: Trophy };

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(true);
  const mainRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const { is_admin, view_business_dashboard } = useAuth();
  // 有经营数据权限时：经营数据 → 竞品财报 → AI内网 → …
  const navItems = [
    ...(view_business_dashboard ? [businessDashboardNavItem, competitorNavItem] : []),
    ...baseNavItems,
    ...(is_admin ? [{ href: "/equity", label: "股权全景", icon: Network }] : []),
    ...(is_admin ? [{ href: "/admin", label: "管理后台", icon: Settings }] : []),
  ];

  return (
    <div className="flex h-screen min-h-0 overflow-hidden bg-zinc-950">
      <div
        className={
          "relative shrink-0 transition-[width] duration-200 " +
          (collapsed ? "w-16" : "w-40")
        }
      >
        <aside className="group/sidebar sticky top-0 flex h-screen w-full min-w-0 flex-col overflow-hidden border-r border-zinc-800 bg-zinc-900">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? "展开侧边栏" : "收拢侧边栏"}
            aria-label={collapsed ? "展开侧边栏" : "收拢侧边栏"}
            aria-expanded={!collapsed}
            className="absolute left-1/2 top-[calc(var(--og-main-pad)/2)] z-10 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded text-zinc-600 opacity-0 transition-[opacity,color] duration-200 hover:text-zinc-400 group-hover/sidebar:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-600/40"
          >
            <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden>
              {collapsed ? (
                <>
                  <path d="M5 4.5 8 8l-3 3.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M9 4.5 12 8l-3 3.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                </>
              ) : (
                <>
                  <path d="M11 4.5 8 8l3 3.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M7 4.5 4 8l3 3.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                </>
              )}
            </svg>
          </button>

          {/* gap→0：选中/hover 背景纵向无缝衔接；pt 用 --og-main-pad 与主内容区标题顶对齐；图标 size 不变 */}
          <div className="relative min-h-0 flex-1">
            <nav
              ref={navRef}
              className={`${OG_SCROLL_HOST_CLASS} flex h-full flex-col gap-0 overflow-y-auto px-0 py-[var(--og-space-2)] pt-[var(--og-main-pad)]`}
            >
              {navItems.map((item) => {
                const isActive =
                  pathname === item.href || (item.href !== "/" && pathname.startsWith(item.href));
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    title={collapsed ? item.label : undefined}
                    aria-current={isActive ? "page" : undefined}
                    className={
                      "relative flex h-[var(--og-nav-item-h)] w-full min-w-0 items-center gap-[var(--og-space-3)] transition-colors " +
                      (collapsed ? "justify-center px-0" : "px-[var(--og-space-3)]") +
                      (isActive
                        ? " bg-zinc-700 text-zinc-100"
                        : " text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100")
                    }
                  >
                    {isActive ? (
                      <span
                        aria-hidden
                        className="absolute inset-y-0 left-0 w-0.5"
                        style={{ backgroundColor: BUSINESS_CHART_COLORS.current }}
                      />
                    ) : null}
                    <Icon className="h-[length:var(--og-nav-icon-size)] w-[length:var(--og-nav-icon-size)] shrink-0" />
                    {!collapsed && (
                      <span className="min-w-0 truncate text-[length:var(--og-text-body)]">
                        {item.label}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
            <OgCustomScrollbar scrollRef={navRef} />
          </div>

          {!collapsed ? (
            <p className="border-t border-zinc-800/80 px-[var(--og-space-2)] py-[var(--og-space-2)] text-center text-[length:var(--og-text-caption)] text-zinc-600">
              内网
            </p>
          ) : null}
        </aside>
      </div>

      {/* 外层 relative：自绘条叠在右侧 gutter；宿主隐藏原生条 → Chrome/Edge/Firefox 同源 */}
      <div className="relative min-h-0 min-w-0 flex-1">
        <main
          ref={mainRef}
          className={`${OG_SCROLL_HOST_CLASS} og-scroll-host--gutter h-full min-h-0 min-w-0 overflow-auto`}
        >
          {children}
        </main>
        <OgCustomScrollbar scrollRef={mainRef} />
      </div>
      <BigpdfGlobalShell />
      {/* 登录后全站可见：主题 / 改密 / 退出（fixed 叠在布局之上，不受 main overflow 裁切） */}
      <FloatingSettings />
    </div>
  );
}
