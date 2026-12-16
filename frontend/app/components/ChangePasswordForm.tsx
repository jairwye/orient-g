"use client";

import { useState, type FormEvent } from "react";
import { changePasswordRequest } from "../lib/session_actions";

type Props = {
  /** 成功后回调（默认由页面跳转登录） */
  onSuccess?: () => void;
  /** 紧凑样式（设置面板内） */
  compact?: boolean;
};

export default function ChangePasswordForm({ onSuccess, compact = false }: Props) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const inputClass = compact
    ? "w-full rounded-md border border-[color:var(--og-border-strong)] bg-[color:var(--og-bg)] px-2.5 py-1.5 text-[length:var(--og-text-body)] text-[color:var(--og-text)] placeholder:text-[color:var(--og-text-faint)]"
    : "w-full rounded-md border border-zinc-600 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 placeholder-zinc-500";

  const labelClass = compact
    ? "mb-1 block text-[length:var(--og-text-caption)] text-[color:var(--og-text-faint)]"
    : "mb-1 block text-xs text-zinc-500";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const result = await changePasswordRequest({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      if (result.ok) {
        onSuccess?.();
        return;
      }
      setError(result.error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={compact ? "space-y-3" : "space-y-4"}>
      <div>
        <label className={labelClass}>当前密码</label>
        <input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          autoComplete="current-password"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>新密码</label>
        <input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          className={inputClass}
        />
      </div>
      <div>
        <label className={labelClass}>确认新密码</label>
        <input
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          className={inputClass}
        />
      </div>
      {error ? <p className="text-sm text-red-400">{error}</p> : null}
      <button
        type="submit"
        disabled={loading}
        className={
          compact
            ? "w-full rounded-md border border-[color:var(--og-border-strong)] bg-[color:var(--og-surface-hover)] py-2 text-[length:var(--og-text-body)] font-medium text-[color:var(--og-text)] hover:bg-[color:var(--og-surface-active)] disabled:opacity-50"
            : "w-full rounded-md border border-zinc-600 bg-zinc-700 py-2 text-sm font-medium text-zinc-100 hover:bg-zinc-600 disabled:opacity-50"
        }
      >
        {loading ? "提交中…" : "确认修改"}
      </button>
    </form>
  );
}
