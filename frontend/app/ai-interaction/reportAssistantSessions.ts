/**
 * 汇报助理本地会话持久化（权威在 REPORT_ASSISTANT_SESSIONS_LS_KEY）。
 * 侧栏「历史对话」通过 stub（session_mode=report）合并展示，完整消息仍由此处恢复。
 */
import { REPORT_ASSISTANT_SESSIONS_LS_KEY } from "./constants";
import type { WorkReportPublicCard } from "./workReportPublicCard";
import type { WorkReportKind } from "./workReportStructure";

export type ReportChatRole = "system" | "user" | "assistant";

export type ReportChatMsgPersisted = {
  id: string;
  role: ReportChatRole;
  text: string;
  card?: WorkReportPublicCard | null;
};

export type ReportAssistantSession = {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  messages: ReportChatMsgPersisted[];
  kind: WorkReportKind;
  period: string;
  title_field: string;
  body_md: string;
  report_id: string | null;
  card: WorkReportPublicCard | null;
  hermes_session_id: string | null;
  cross_nag_shown: boolean;
  draft_ready: boolean;
};

export type ReportAssistantStore = {
  active_id: string | null;
  sessions: ReportAssistantSession[];
};

/** 侧栏历史对话标题前缀，便于与智能体会话区分。 */
export const REPORT_SESSION_TITLE_PREFIX = "汇报：";

export type ReportSidebarStub = {
  id: string;
  title: string;
  session_mode: "report";
  created_at: number;
  updated_at: number;
  messages: [];
};

const MAX_SESSIONS = 40;

function safeParse(raw: string | null): ReportAssistantStore | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ReportAssistantStore;
    if (!parsed || !Array.isArray(parsed.sessions)) return null;
    return {
      active_id: typeof parsed.active_id === "string" ? parsed.active_id : null,
      sessions: parsed.sessions.filter(
        (s) => s && typeof s.id === "string" && Array.isArray(s.messages),
      ),
    };
  } catch {
    return null;
  }
}

export function loadReportAssistantStore(): ReportAssistantStore {
  if (typeof window === "undefined") return { active_id: null, sessions: [] };
  try {
    const raw =
      safeParse(localStorage.getItem(REPORT_ASSISTANT_SESSIONS_LS_KEY)) || {
        active_id: null,
        sessions: [],
      };
    const sessions = raw.sessions.filter((s) => !isBlankReportSession(s));
    const active_id =
      raw.active_id && sessions.some((s) => s.id === raw.active_id)
        ? raw.active_id
        : sessions[0]?.id ?? null;
    return { active_id, sessions };
  } catch {
    return { active_id: null, sessions: [] };
  }
}

export function saveReportAssistantStore(store: ReportAssistantStore): void {
  if (typeof window === "undefined") return;
  try {
    const sessions = [...store.sessions]
      .filter((s) => !isBlankReportSession(s))
      .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
      .slice(0, MAX_SESSIONS);
    const active_id =
      store.active_id && sessions.some((s) => s.id === store.active_id)
        ? store.active_id
        : sessions[0]?.id ?? null;
    localStorage.setItem(
      REPORT_ASSISTANT_SESSIONS_LS_KEY,
      JSON.stringify({ active_id, sessions }),
    );
  } catch {
    /* quota / private mode */
  }
}

export function sessionTitleFromMessages(
  messages: ReportChatMsgPersisted[],
  fallback: string,
): string {
  const user = messages.find((m) => m.role === "user" && (m.text || "").trim());
  if (user?.text) {
    const t = user.text.trim().replace(/\s+/g, " ");
    return t.length > 28 ? `${t.slice(0, 28)}…` : t;
  }
  return fallback;
}

/** 仅系统欢迎/助手开场不算历史；须有用户发言或已落稿（body / report_id）才进侧栏。 */
export function isBlankReportSession(s: ReportAssistantSession): boolean {
  const hasUser = (s.messages || []).some(
    (m) => m.role === "user" && (m.text || "").trim(),
  );
  return !hasUser && !(s.body_md || "").trim() && !s.report_id;
}

export function reportSidebarTitle(s: Pick<ReportAssistantSession, "title">): string {
  const raw = (s.title || "").replace(/^汇报[：:]\s*/, "").trim() || "汇报对话";
  return `${REPORT_SESSION_TITLE_PREFIX}${raw}`;
}

export function toReportSidebarStub(s: ReportAssistantSession): ReportSidebarStub {
  return {
    id: s.id,
    title: reportSidebarTitle(s),
    session_mode: "report",
    created_at: s.created_at || s.updated_at || Date.now(),
    updated_at: s.updated_at || Date.now(),
    messages: [],
  };
}

/** 非空汇报会话 → 侧栏 stub 列表（按创建时间，与智能体列表同序规则由页面 sort）。 */
export function listReportSidebarStubs(): ReportSidebarStub[] {
  return loadReportAssistantStore()
    .sessions.filter((s) => !isBlankReportSession(s))
    .map(toReportSidebarStub);
}

export function deleteReportAssistantSession(id: string): void {
  const store = loadReportAssistantStore();
  const next = store.sessions.filter((s) => s.id !== id);
  saveReportAssistantStore({
    active_id: store.active_id === id ? next[0]?.id ?? null : store.active_id,
    sessions: next,
  });
}

export function findReportAssistantSession(id: string): ReportAssistantSession | null {
  return loadReportAssistantStore().sessions.find((s) => s.id === id) || null;
}
