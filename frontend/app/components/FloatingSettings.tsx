"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LogOut, Monitor, Moon, Settings, Sun } from "lucide-react";
import { useTheme } from "../contexts/ThemeContext";
import { logoutSession } from "../lib/session_actions";
import type { ThemePreference } from "../lib/theme";
import {
  THEME_DAY_END_HOUR,
  THEME_DAY_START_HOUR,
} from "../lib/theme";
import ChangePasswordForm from "./ChangePasswordForm";

const THEME_OPTIONS: {
  id: ThemePreference;
  label: string;
  icon: typeof Sun;
  hint: string;
}[] = [
  { id: "light", label: "浅色", icon: Sun, hint: "浅色外观" },
  { id: "dark", label: "深色", icon: Moon, hint: "深色外观" },
  {
    id: "system",
    label: "随系统",
    icon: Monitor,
    hint: `按本地时间 ${String(THEME_DAY_START_HOUR).padStart(2, "0")}:00–${String(THEME_DAY_END_HOUR).padStart(2, "0")}:00 浅色，其余深色`,
  },
];

export default function FloatingSettings() {
  const router = useRouter();
  const { preference, setPreference } = useTheme();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "password">("menu");
  const [loggingOut, setLoggingOut] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setView("menu");
      }
    };
    const onPointer = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
        setView("menu");
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointer);
    };
  }, [open]);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logoutSession();
      router.replace("/login");
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div
      ref={panelRef}
      /* 右缘 = AI 内网圆角主框右缘（--og-align-inset-r = gutter + main-pad-r）；仅图标可点 */
      className="pointer-events-none fixed right-[var(--og-align-inset-r)] top-[max(0.5rem,calc(var(--og-main-pad)/3))] z-[80]"
    >
      <button
        type="button"
        title="设置"
        aria-label="打开设置"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((v) => !v);
          setView("menu");
        }}
        className="og-settings-fab pointer-events-auto flex h-8 w-8 items-center justify-center rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40"
      >
        <Settings className="h-4 w-4" strokeWidth={1.25} aria-hidden />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="设置"
          className="og-panel pointer-events-auto absolute right-0 top-[calc(100%+0.4rem)] w-[min(18.5rem,calc(100vw-1.5rem))] overflow-hidden rounded-[length:var(--og-radius-panel)] border border-[color:var(--og-border)]"
        >
          {view === "menu" ? (
            <div className="p-3">
              <p className="mb-2 text-[length:var(--og-text-caption)] text-[color:var(--og-text-faint)]">
                外观
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                {THEME_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = preference === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.hint}
                      aria-pressed={active}
                      onClick={() => setPreference(opt.id)}
                      className={
                        "flex flex-col items-center gap-1 rounded-[length:var(--og-radius-control)] border px-2 py-2.5 text-[length:var(--og-text-caption)] transition-colors " +
                        (active
                          ? "border-blue-600/50 bg-blue-600/10 text-blue-600"
                          : "border-[color:var(--og-border)] text-[color:var(--og-text-muted)] hover:bg-[color:var(--og-surface-hover)] hover:text-[color:var(--og-text)]")
                      }
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {preference === "system" ? (
                <p className="mt-2 text-[length:var(--og-text-caption)] leading-snug text-[color:var(--og-text-faint)]">
                  按本地时钟：{String(THEME_DAY_START_HOUR).padStart(2, "0")}
                  :00–
                  {String(THEME_DAY_END_HOUR).padStart(2, "0")}
                  :00 浅色，其余深色
                </p>
              ) : null}

              <div className="mt-3 flex items-center justify-between gap-2 border-t border-[color:var(--og-border)] pt-3">
                <button
                  type="button"
                  onClick={() => setView("password")}
                  className="inline-flex items-center gap-1.5 rounded-[length:var(--og-radius-control)] px-1.5 py-1.5 text-[length:var(--og-text-body)] text-[color:var(--og-text-secondary)] hover:bg-[color:var(--og-surface-hover)] hover:text-[color:var(--og-text)]"
                >
                  <KeyRound className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                  修改密码
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={loggingOut}
                  className="inline-flex items-center gap-1.5 rounded-[length:var(--og-radius-control)] px-1.5 py-1.5 text-[length:var(--og-text-body)] text-[color:var(--og-text-secondary)] hover:bg-[color:var(--og-surface-hover)] hover:text-[color:var(--og-text)] disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                  {loggingOut ? "退出中…" : "退出登录"}
                </button>
              </div>
            </div>
          ) : (
            <div className="p-3">
              <button
                type="button"
                onClick={() => setView("menu")}
                className="mb-2 text-[length:var(--og-text-caption)] text-[color:var(--og-text-faint)] hover:text-[color:var(--og-text-muted)]"
              >
                ← 返回
              </button>
              <p className="mb-3 text-[length:var(--og-text-caption)] text-[color:var(--og-text-faint)]">
                修改成功后需重新登录
              </p>
              <ChangePasswordForm
                compact
                onSuccess={() => {
                  router.replace("/login?changed=1");
                }}
              />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
