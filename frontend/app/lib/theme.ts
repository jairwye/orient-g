/**
 * 全站外观模式：dark | light | system（按本地时钟日夜，非 OS prefers-color-scheme）。
 * 白天默认 06:00–17:59 → light；其余 → dark。
 *
 * 取值优先级：已登录用户服务端偏好（/api/auth/me.preferences.theme）> localStorage 缓存（仅防首屏闪烁、
 * 且仅在登录态下使用）> 默认 dark。未登录/登出一律深色。
 */

export type ThemePreference = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

export const THEME_STORAGE_KEY = "orient_g_theme";

/** 含此小时起（含）至 DAY_END_HOUR（不含）为浅色 */
export const THEME_DAY_START_HOUR = 6;
export const THEME_DAY_END_HOUR = 18;

export function isValidThemePreference(v: unknown): v is ThemePreference {
  return v === "dark" || v === "light" || v === "system";
}

/** localStorage 仅作「当前登录用户」的首屏缓存；记录归属用户名，防止换号泄漏。 */
export const THEME_OWNER_STORAGE_KEY = "orient_g_theme_owner";
/** 登出 / 会话清除时派发，ThemeProvider 据此重置为默认深色 */
export const THEME_RESET_EVENT = "orient-g:theme-reset";
/** 与 auth.ts 的 AUTH_TOKEN_KEY 保持一致（此处不 import，避免循环依赖） */
const AUTH_TOKEN_STORAGE_KEY = "orient_g_token";

/** 读取 localStorage 缓存；无缓存/非法值返回 null（不含默认值）。 */
export function readThemeCache(): ThemePreference | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidThemePreference(raw)) return raw;
  } catch {
    /* ignore */
  }
  return null;
}

export function readThemeCacheOwner(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(THEME_OWNER_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * 首屏/挂载时的有效偏好：未登录（sessionStorage 无 token）一律深色；
 * 已登录读本地缓存；无缓存默认深色。随后以服务端偏好为准。
 */
export function readStoredThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "dark";
  try {
    if (!window.sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY)) return "dark";
  } catch {
    return "dark";
  }
  return readThemeCache() ?? "dark";
}

/** 写缓存；owner 为当前登录用户名（未知时传 null，则清除归属）。 */
export function writeStoredThemePreference(pref: ThemePreference, owner?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
    if (owner) window.localStorage.setItem(THEME_OWNER_STORAGE_KEY, owner);
    else window.localStorage.removeItem(THEME_OWNER_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function clearThemeCache(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    window.localStorage.removeItem(THEME_OWNER_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** 登出/清 token 时调用：清缓存并通知 ThemeProvider 回到默认深色。 */
export function resetThemeToDefault(): void {
  if (typeof window === "undefined") return;
  clearThemeCache();
  window.dispatchEvent(new Event(THEME_RESET_EVENT));
}

/** 将偏好异步保存到当前用户账号（失败静默，仅 console.warn）。 */
export async function saveThemePreferenceToServer(
  pref: ThemePreference,
  headers: Record<string, string>,
): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      credentials: "include",
      body: JSON.stringify({ theme: pref }),
    });
    if (!res.ok) {
      console.warn("[theme] 保存外观偏好失败 HTTP", res.status);
      return false;
    }
    return true;
  } catch (e) {
    console.warn("[theme] 保存外观偏好失败", e);
    return false;
  }
}

/** 按本地时钟判定日夜（system 模式） */
export function resolveThemeFromClock(date = new Date()): ResolvedTheme {
  const h = date.getHours();
  return h >= THEME_DAY_START_HOUR && h < THEME_DAY_END_HOUR ? "light" : "dark";
}

export function resolveTheme(preference: ThemePreference, date = new Date()): ResolvedTheme {
  if (preference === "system") return resolveThemeFromClock(date);
  return preference;
}

export function applyThemeClass(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  root.classList.add(resolved);
  root.style.colorScheme = resolved;
  root.dataset.theme = resolved;
}

/**
 * 内联到 layout 的防闪脚本（与上面常量保持一致）。
 * 在 React hydrate 前根据 localStorage + 时钟写入 html class。
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var p=sessionStorage.getItem(${JSON.stringify(AUTH_TOKEN_STORAGE_KEY)})?localStorage.getItem(k):null;if(p!=="dark"&&p!=="light"&&p!=="system")p="dark";var r=p;if(p==="system"){var h=(new Date()).getHours();r=(h>=${THEME_DAY_START_HOUR}&&h<${THEME_DAY_END_HOUR})?"light":"dark";}var e=document.documentElement;e.classList.remove("dark","light");e.classList.add(r);e.style.colorScheme=r;e.dataset.theme=r;}catch(e){document.documentElement.classList.add("dark");}})();`;
