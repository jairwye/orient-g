"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  THEME_RESET_EVENT,
  applyThemeClass,
  clearThemeCache,
  isValidThemePreference,
  readStoredThemePreference,
  readThemeCache,
  readThemeCacheOwner,
  resolveTheme,
  saveThemePreferenceToServer,
  writeStoredThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from "../lib/theme";
import { getAuthHeaders, hasAuthToken } from "../lib/auth";
import { setResolvedChartTheme } from "../lib/business_chart_colors";

type ThemeContextValue = {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  /** 用户主动切换：立即生效 + 写本地缓存 + 异步保存到账号 */
  setPreference: (pref: ThemePreference) => void;
  /**
   * 登录后同步服务端偏好（AuthGuard 在 /api/auth/me 成功后调用）。
   * serverTheme 为 null 表示账号尚无偏好：沿用「本人」的本地缓存（并补传服务端），否则默认深色。
   */
  applyServerPreference: (username: string, serverTheme: unknown) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function syncResolved(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  applyThemeClass(resolved);
  setResolvedChartTheme(resolved);
  return resolved;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>("dark");
  const [resolved, setResolved] = useState<ResolvedTheme>("dark");
  const ownerRef = useRef<string | null>(null);
  /** 在途的保存请求数：期间忽略服务端回读，避免旧值覆盖用户刚做的选择 */
  const pendingSavesRef = useRef(0);

  const commit = useCallback((pref: ThemePreference) => {
    setPreferenceState(pref);
    setResolved(syncResolved(pref));
  }, []);

  useEffect(() => {
    commit(readStoredThemePreference());
  }, [commit]);

  /** 登出/会话清除：回到默认深色，丢弃归属 */
  useEffect(() => {
    const onReset = () => {
      ownerRef.current = null;
      commit("dark");
    };
    window.addEventListener(THEME_RESET_EVENT, onReset);
    return () => window.removeEventListener(THEME_RESET_EVENT, onReset);
  }, [commit]);

  /** system：每分钟检查；跨整点立即切换 */
  useEffect(() => {
    if (preference !== "system") return;
    const tick = () => setResolved(syncResolved("system"));
    const id = window.setInterval(tick, 60_000);
    const now = new Date();
    const msToNextMinute =
      (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
    const minuteAlign = window.setTimeout(() => {
      tick();
    }, Math.max(0, msToNextMinute));
    return () => {
      window.clearInterval(id);
      window.clearTimeout(minuteAlign);
    };
  }, [preference]);

  const save = useCallback((pref: ThemePreference) => {
    if (!hasAuthToken()) return;
    pendingSavesRef.current += 1;
    void saveThemePreferenceToServer(pref, getAuthHeaders()).finally(() => {
      pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
    });
  }, []);

  const setPreference = useCallback(
    (pref: ThemePreference) => {
      writeStoredThemePreference(pref, ownerRef.current);
      commit(pref);
      save(pref);
    },
    [commit, save],
  );

  const applyServerPreference = useCallback(
    (username: string, serverTheme: unknown) => {
      const owner = (username || "").trim().toLowerCase();
      ownerRef.current = owner || null;
      if (pendingSavesRef.current > 0) return;
      if (isValidThemePreference(serverTheme)) {
        writeStoredThemePreference(serverTheme, owner);
        commit(serverTheme);
        return;
      }
      // 账号尚无偏好：仅当本地缓存确属本人才沿用（并补传服务端），否则默认深色
      const cached = readThemeCache();
      const cachedOwner = readThemeCacheOwner();
      if (cached && owner && cachedOwner === owner) {
        commit(cached);
        save(cached);
        return;
      }
      clearThemeCache();
      commit("dark");
    },
    [commit, save],
  );

  const value = useMemo(
    () => ({ preference, resolved, setPreference, applyServerPreference }),
    [preference, resolved, setPreference, applyServerPreference],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      preference: "dark",
      resolved: "dark",
      setPreference: () => undefined,
      applyServerPreference: () => undefined,
    };
  }
  return ctx;
}
