import { clearAuthToken, getAuthHeaders } from "./auth";

/** 退出登录：清 token + 调后端 logout。调用方负责跳转。 */
export async function logoutSession(): Promise<void> {
  clearAuthToken();
  try {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
  } catch {
    /* 仍继续跳转登录 */
  }
}

export type ChangePasswordInput = {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
};

export type ChangePasswordResult =
  | { ok: true }
  | { ok: false; error: string };

/** 修改密码 API；成功时已清本地会话（需重新登录）。 */
export async function changePasswordRequest(
  input: ChangePasswordInput,
): Promise<ChangePasswordResult> {
  const newP = input.newPassword.trim();
  if (!newP) return { ok: false, error: "新密码不能为空" };
  if (newP === "123456") {
    return { ok: false, error: "新密码不能为默认密码 123456，请设置其他密码" };
  }
  if (newP !== input.confirmPassword.trim()) {
    return { ok: false, error: "两次输入的新密码不一致" };
  }
  try {
    const res = await fetch("/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...getAuthHeaders() },
      credentials: "include",
      body: JSON.stringify({
        current_password: input.currentPassword,
        new_password: newP,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      await logoutSession();
      return { ok: true };
    }
    return {
      ok: false,
      error: typeof data.detail === "string" ? data.detail : "修改失败，请重试",
    };
  } catch {
    return { ok: false, error: "网络错误，请确认后端已启动" };
  }
}
