/**
 * 汇报 HTTP 客户端（/api/work-reports），对接 work_report_orchestrator。
 */

import { getAuthHeaders } from "../lib/auth";
import type { WorkReportPublicCard } from "./workReportPublicCard";
import type { WorkReportKind } from "./workReportStructure";

export type WorkReportRow = {
  report_id: string;
  doc_id?: string | null;
  owner_username?: string;
  report_kind: string;
  period: string;
  department_id?: string | null;
  status: string;
  title: string;
  body_md?: string;
  submitted_at?: string | null;
  finalized_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  feishu_sync_status?: string | null;
  feishu_document_id?: string | null;
  feishu_url?: string | null;
};

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

function errorMessage(data: Record<string, unknown>, fallback: string): string {
  const detail = data.detail;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const d = detail as { message?: string; code?: string };
    if (d.message) return String(d.message);
    if (d.code) return String(d.code);
  }
  if (typeof detail === "string") return detail;
  return fallback;
}

/** 按 id 取完整汇报（含 body_md）；飞书镜像/list 残缺时用于「继续改」。 */
export async function fetchWorkReport(
  report_id: string,
): Promise<WorkReportRow | null> {
  const rid = (report_id || "").trim();
  if (!rid || rid === "session-draft") return null;
  const res = await fetch(`/api/work-reports/${encodeURIComponent(rid)}`, {
    credentials: "include",
    headers: getAuthHeaders(),
  });
  const data = await parseJson(res);
  if (!res.ok) return null;
  const report = data.report;
  return report && typeof report === "object" ? (report as WorkReportRow) : null;
}

export async function listWorkReports(opts?: {
  report_kind?: string;
  status?: string;
  period?: string;
  limit?: number;
}): Promise<WorkReportRow[]> {
  const q = new URLSearchParams();
  if (opts?.report_kind) q.set("report_kind", opts.report_kind);
  if (opts?.status) q.set("status", opts.status);
  if (opts?.period) q.set("period", opts.period);
  if (opts?.limit) q.set("limit", String(opts.limit));
  const qs = q.toString();
  const res = await fetch(`/api/work-reports/list${qs ? `?${qs}` : ""}`, {
    credentials: "include",
    headers: getAuthHeaders(),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "加载汇报列表失败"));
  const items = data.items;
  return Array.isArray(items) ? (items as WorkReportRow[]) : [];
}

export async function saveWorkReportDraft(body: {
  report_kind: WorkReportKind | string;
  period: string;
  title: string;
  body_md: string;
  report_id?: string | null;
  department_id?: string | null;
}): Promise<{ report: WorkReportRow; card: WorkReportPublicCard }> {
  const res = await fetch("/api/work-reports/draft", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "保存草稿失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
  };
}

export async function deleteWorkReport(
  report_id: string,
): Promise<{ ok: boolean; report_id: string; doc_id?: string | null }> {
  const res = await fetch(`/api/work-reports/${encodeURIComponent(report_id)}`, {
    method: "DELETE",
    credentials: "include",
    headers: getAuthHeaders(),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "删除汇报失败"));
  return {
    ok: Boolean(data.ok),
    report_id: String(data.report_id || report_id),
    doc_id: data.doc_id != null ? String(data.doc_id) : null,
  };
}

export async function finalizeWorkReport(
  report_id: string,
): Promise<{ report: WorkReportRow; card: WorkReportPublicCard }> {
  const res = await fetch("/api/work-reports/finalize", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ report_id }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "定稿失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
  };
}

export async function submitWorkReport(
  report_id: string,
): Promise<{ report: WorkReportRow; card: WorkReportPublicCard }> {
  const res = await fetch("/api/work-reports/submit", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ report_id }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "提交失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
  };
}

export async function retryWorkReportFeishuSync(
  report_id: string,
): Promise<{ report: WorkReportRow; card: WorkReportPublicCard }> {
  const res = await fetch("/api/work-reports/feishu-retry", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ report_id }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "飞书同步重试失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
  };
}

export type WorkReportMeHints = {
  username: string;
  department: string;
  is_department_lead: boolean;
  is_admin: boolean;
  view_business_dashboard: boolean;
  roles: string[];
};

export async function fetchWorkReportMeHints(): Promise<WorkReportMeHints> {
  const res = await fetch("/api/auth/me", {
    credentials: "include",
    headers: getAuthHeaders(),
  });
  const data = await parseJson(res);
  if (!res.ok) {
    return {
      username: "",
      department: "",
      is_department_lead: false,
      is_admin: false,
      view_business_dashboard: false,
      roles: [],
    };
  }
  return {
    username: String(data.username || ""),
    department: String(data.department || ""),
    is_department_lead: Boolean(data.is_department_lead),
    is_admin: Boolean(data.is_admin),
    view_business_dashboard: Boolean(data.view_business_dashboard),
    roles: Array.isArray(data.roles) ? (data.roles as string[]) : [],
  };
}

export type CrossPeriodHintRow = {
  report_id: string;
  period: string;
  title: string;
  label: string;
  snippet: string;
};

export async function fetchCrossPeriodHints(limit = 5): Promise<CrossPeriodHintRow[]> {
  const res = await fetch(`/api/work-reports/hints/cross-period?limit=${limit}`, {
    credentials: "include",
    headers: getAuthHeaders(),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "加载跨期线索失败"));
  const items = data.items;
  return Array.isArray(items) ? (items as CrossPeriodHintRow[]) : [];
}

export type OpenCrossChecklistRow =
  | string
  | { item: string; username?: string; display?: string };

/** 部门周报润色/继续改前：从同周期素材重建跨期硬清单（不改写草稿）。 */
export async function fetchDeptWeeklyOpenCrossChecklist(opts?: {
  period?: string;
  department_id?: string | null;
}): Promise<{
  open_cross_checklist: OpenCrossChecklistRow[];
  source_count: number;
  period?: string;
}> {
  const res = await fetch("/api/work-reports/hints/dept-weekly-open-cross", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      period: opts?.period || "",
      department_id: opts?.department_id || null,
    }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "重建跨期清单失败"));
  const raw = Array.isArray(data.open_cross_checklist)
    ? (data.open_cross_checklist as unknown[])
    : [];
  const open_cross_checklist = raw
    .map((x) => {
      if (x && typeof x === "object") {
        const row = x as Record<string, unknown>;
        const item = String(row.item || "").trim();
        if (!item) return null;
        const username = String(row.username || "").trim();
        const display = String(row.display || username || "").trim();
        return {
          item,
          ...(username ? { username } : {}),
          ...(display ? { display } : {}),
        };
      }
      const s = String(x || "").trim();
      return s || null;
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  return {
    open_cross_checklist,
    source_count: Number(data.source_count || 0),
    period: data.period != null ? String(data.period) : undefined,
  };
}

export type WorkReportKbScope = {
  selected_folder_ids: string[];
  selected_collection_ids: string[];
  selected_table_ids: string[];
};

export type WorkReportAssistantBootstrap = {
  ok: boolean;
  username: string;
  display_name?: string;
  is_department_lead: boolean;
  department_id?: string | null;
  folders: {
    daily_folder_id: string;
    period_folder_id: string;
    dept_period_folder_id?: string | null;
    member_period_folder_ids?: string[];
  };
  kb_scope: WorkReportKbScope;
  skip_kb_prefetch: boolean;
  gaps?: string[];
  notes?: string | null;
};

export async function fetchWorkReportAssistantBootstrap(): Promise<WorkReportAssistantBootstrap | null> {
  const res = await fetch("/api/work-reports/assistant/bootstrap", {
    credentials: "include",
    headers: getAuthHeaders(),
  });
  const data = await parseJson(res);
  if (!res.ok) return null;
  const kb = (data.kb_scope || {}) as Record<string, unknown>;
  const folders = (data.folders || {}) as Record<string, unknown>;
  return {
    ok: Boolean(data.ok),
    username: String(data.username || ""),
    display_name: data.display_name ? String(data.display_name) : undefined,
    is_department_lead: Boolean(data.is_department_lead),
    department_id: data.department_id != null ? String(data.department_id) : null,
    folders: {
      daily_folder_id: String(folders.daily_folder_id || ""),
      period_folder_id: String(folders.period_folder_id || ""),
      dept_period_folder_id: folders.dept_period_folder_id
        ? String(folders.dept_period_folder_id)
        : null,
      member_period_folder_ids: Array.isArray(folders.member_period_folder_ids)
        ? (folders.member_period_folder_ids as string[])
        : [],
    },
    kb_scope: {
      selected_folder_ids: Array.isArray(kb.selected_folder_ids)
        ? (kb.selected_folder_ids as string[])
        : [],
      selected_collection_ids: Array.isArray(kb.selected_collection_ids)
        ? (kb.selected_collection_ids as string[])
        : [],
      selected_table_ids: Array.isArray(kb.selected_table_ids)
        ? (kb.selected_table_ids as string[])
        : [],
    },
    skip_kb_prefetch: Boolean(data.skip_kb_prefetch),
    gaps: Array.isArray(data.gaps) ? (data.gaps as string[]) : [],
    notes: data.notes != null ? String(data.notes) : null,
  };
}

export type SynthesizeResult = {
  report: WorkReportRow;
  card: WorkReportPublicCard;
  /** 未 polish 的聚合种子（仅给 Hermes 润色上下文；KB/draft 用 report.body_md）。 */
  seed_body_md?: string;
  source_count: number;
  source_report_ids?: string[];
  empty: boolean;
  message: string;
  fallback?: boolean;
  source_kind?: string;
  member_count?: number;
  /** 部门周报：lead+成员未结跨期清单（Hermes 硬合并；可带 username/display）。 */
  open_cross_checklist?: Array<
    string | { item: string; username?: string; display?: string }
  >;
};

export async function synthesizePersonalWeeklyFromDailies(period?: string): Promise<SynthesizeResult> {
  const res = await fetch("/api/work-reports/synthesize/personal-weekly", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ period: period || "" }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "生成周报初稿失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
    seed_body_md:
      data.seed_body_md != null ? String(data.seed_body_md) : undefined,
    source_count: Number(data.source_count || 0),
    source_report_ids: Array.isArray(data.source_report_ids)
      ? (data.source_report_ids as string[])
      : [],
    empty: Boolean(data.empty),
    fallback: Boolean(data.fallback),
    message: String(data.message || ""),
  };
}

export async function synthesizePersonalMonthlyFromWeeklies(
  period?: string,
): Promise<SynthesizeResult> {
  const res = await fetch("/api/work-reports/synthesize/personal-monthly", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ period: period || "" }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "生成月报初稿失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
    seed_body_md:
      data.seed_body_md != null ? String(data.seed_body_md) : undefined,
    source_count: Number(data.source_count || 0),
    source_report_ids: Array.isArray(data.source_report_ids)
      ? (data.source_report_ids as string[])
      : [],
    empty: Boolean(data.empty),
    fallback: Boolean(data.fallback),
    message: String(data.message || ""),
  };
}

export async function synthesizeDeptWeeklyFromMembers(opts?: {
  period?: string;
  department_id?: string | null;
}): Promise<SynthesizeResult> {
  const res = await fetch("/api/work-reports/synthesize/dept-weekly", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      period: opts?.period || "",
      department_id: opts?.department_id || null,
    }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "生成部门周报初稿失败"));
  return {
    report: data.report as WorkReportRow,
    card: (data.card || {}) as WorkReportPublicCard,
    seed_body_md:
      data.seed_body_md != null ? String(data.seed_body_md) : undefined,
    source_count: Number(data.source_count || 0),
    source_report_ids: Array.isArray(data.source_report_ids)
      ? (data.source_report_ids as string[])
      : [],
    empty: Boolean(data.empty),
    source_kind: data.source_kind ? String(data.source_kind) : undefined,
    member_count: data.member_count != null ? Number(data.member_count) : undefined,
    open_cross_checklist: Array.isArray(data.open_cross_checklist)
      ? (data.open_cross_checklist as unknown[])
          .map((x) => {
            if (x && typeof x === "object") {
              const row = x as Record<string, unknown>;
              const item = String(row.item || "").trim();
              if (!item) return null;
              const username = String(row.username || "").trim();
              const display = String(row.display || username || "").trim();
              return {
                item,
                ...(username ? { username } : {}),
                ...(display ? { display } : {}),
              };
            }
            const s = String(x || "").trim();
            return s || null;
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
      : undefined,
    message: String(data.message || ""),
  };
}

export type FilterBasicFinanceResult = {
  before_body_md: string;
  after_body_md: string;
  removed_items: string[];
  removed_count: number;
  message: string;
  kept_hint?: string;
  applied: boolean;
  report?: WorkReportRow | null;
  card?: WorkReportPublicCard | null;
};

export async function filterBasicFinanceOps(opts: {
  body_md?: string;
  report_id?: string | null;
  apply?: boolean;
}): Promise<FilterBasicFinanceResult> {
  const res = await fetch("/api/work-reports/filter/basic-finance-ops", {
    method: "POST",
    credentials: "include",
    headers: { ...getAuthHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({
      body_md: opts.body_md || "",
      report_id: opts.report_id || null,
      apply: Boolean(opts.apply),
    }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(errorMessage(data, "过滤基础事项失败"));
  return {
    before_body_md: String(data.before_body_md || ""),
    after_body_md: String(data.after_body_md || ""),
    removed_items: Array.isArray(data.removed_items)
      ? (data.removed_items as string[])
      : [],
    removed_count: Number(data.removed_count || 0),
    message: String(data.message || ""),
    kept_hint: data.kept_hint != null ? String(data.kept_hint) : undefined,
    applied: Boolean(data.applied),
    report: data.report ? (data.report as WorkReportRow) : null,
    card: data.card ? (data.card as WorkReportPublicCard) : null,
  };
}
