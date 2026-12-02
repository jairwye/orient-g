/**
 * 1.2.4.a 汇报结果卡：与 backend public_card() 字段对齐。
 * 飞书链接本期不展示（见 1.2.4.b）。
 */

export type WorkReportPublicCard = {
  report_id?: string | null;
  doc_id?: string | null;
  /** 汇报落库目标夹（日报 / 周月报）；深链优先带上。 */
  folder_id?: string | null;
  title?: string | null;
  report_kind?: string | null;
  period?: string | null;
  status?: string | null;
  feishu_sync_status?: string | null;
  feishu_url?: string | null;
};

const REPORT_KIND_LABEL: Record<string, string> = {
  personal_daily: "个人日报",
  personal_weekly: "个人周报",
  personal_monthly: "个人月报",
  dept_weekly: "部门周报",
  dept_monthly: "部门月报",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  finalized: "已定稿",
  submitted: "已提交",
};

export function workReportKindLabel(kind?: string | null): string {
  const k = (kind || "").trim();
  return REPORT_KIND_LABEL[k] || k || "汇报";
}

export function workReportStatusLabel(status?: string | null): string {
  const s = (status || "").trim();
  return STATUS_LABEL[s] || s || "未知";
}

export function workReportKnowledgeHref(
  card: Pick<WorkReportPublicCard, "doc_id" | "folder_id">,
): string {
  const docId = String(card.doc_id || "").trim();
  const folderId = String(card.folder_id || "").trim();
  const q = new URLSearchParams();
  if (folderId) q.set("folder_id", folderId);
  if (docId) q.set("doc_id", docId);
  const qs = q.toString();
  return qs ? `/knowledge?${qs}` : "/knowledge";
}

/** draft / finalized 可预览内改稿；submitted 只读。 */
export function workReportPreviewBodyEditable(status?: string | null): boolean {
  const s = (status || "").trim();
  return s === "draft" || s === "finalized" || s === "";
}

/** 预览弹层「定稿」：仅草稿（含空状态）可点；已定稿/已提交不可再定稿。 */
export function workReportPreviewCanFinalize(status?: string | null): boolean {
  const s = (status || "").trim();
  return s === "draft" || s === "";
}

/**
 * 「提交管理层」可见性（会话 chip + 预览弹层共用）。
 * 仅部门周/月报 + 已定稿 + 有效 reportId；个人稿与草稿/已提交均不露。
 * 产品已支持 dept_monthly；主路径仍以 dept_weekly 为主。
 */
export function shouldShowWorkReportSubmit(opts: {
  reportId?: string | null;
  reportKind?: string | null;
  status?: string | null;
}): boolean {
  const rid = String(opts.reportId || "").trim();
  if (!rid || rid === "session-draft") return false;
  const kind = String(opts.reportKind || "").trim();
  if (kind !== "dept_weekly" && kind !== "dept_monthly") return false;
  return String(opts.status || "").trim() === "finalized";
}

/** submitted 时给出不可定稿说明；draft/finalized 返回 null（finalized 直接隐藏按钮）。 */
export function workReportPreviewFinalizeDisabledHint(
  status?: string | null,
): string | null {
  const s = (status || "").trim();
  if (s === "submitted") return "已提交，不可再定稿";
  return null;
}

/** 预览 / 结果卡深链：card.folder_id 优先，否则按 kind + bootstrap 夹推导。 */
export function workReportPreviewKnowledgeHref(
  row: { doc_id?: string | null; report_kind?: string | null },
  folders?: { daily_folder_id?: string; period_folder_id?: string } | null,
  card?: WorkReportPublicCard | null,
): string {
  const docId = String(row.doc_id || card?.doc_id || "").trim();
  let folderId = String(card?.folder_id || "").trim();
  if (!folderId && folders) {
    const kind = String(row.report_kind || "").trim();
    folderId =
      kind === "personal_daily"
        ? String(folders.daily_folder_id || "").trim()
        : String(folders.period_folder_id || "").trim();
  }
  return workReportKnowledgeHref({ doc_id: docId || null, folder_id: folderId || null });
}

/** 结果卡 → 预览弹层用的最小行（与 WorkReportRow 字段对齐，避免循环依赖）。 */
export type WorkReportPreviewRow = {
  report_id: string;
  doc_id?: string | null;
  report_kind: string;
  period: string;
  status: string;
  title: string;
  body_md?: string;
  feishu_sync_status?: string | null;
  feishu_url?: string | null;
};

/**
 * 从结果卡解析预览行：优先「我的汇报」列表命中；否则用当前会话正文兜底。
 * 无 report_id 且会话也无标题/正文时返回 null。
 */
export function workReportRowForPreview(
  card: WorkReportPublicCard,
  opts?: {
    history?: Array<{
      report_id: string;
      doc_id?: string | null;
      report_kind: string;
      period: string;
      status: string;
      title: string;
      body_md?: string;
      feishu_sync_status?: string | null;
      feishu_url?: string | null;
    }>;
    session?: {
      reportId?: string | null;
      bodyMd?: string;
      title?: string;
      kind?: string;
      period?: string;
    };
  },
): WorkReportPreviewRow | null {
  const rid = String(card.report_id || "").trim();
  const session = opts?.session;
  const history = opts?.history || [];

  if (rid) {
    const hit = history.find((r) => r.report_id === rid);
    if (hit) {
      const sessionBody =
        session?.reportId === rid ? String(session.bodyMd || "").trim() : "";
      const histBody = String(hit.body_md || "").trim();
      return {
        ...hit,
        body_md: histBody || sessionBody || hit.body_md || "",
        feishu_sync_status: hit.feishu_sync_status ?? card.feishu_sync_status,
        feishu_url: hit.feishu_url ?? card.feishu_url,
      };
    }
  }

  const sessionBody =
    !rid || session?.reportId === rid ? String(session?.bodyMd || "") : "";
  const title = String(card.title || session?.title || "").trim();
  if (!rid && !title && !sessionBody.trim()) return null;

  return {
    report_id: rid || "session-draft",
    doc_id: card.doc_id || null,
    report_kind: String(card.report_kind || session?.kind || "personal_daily"),
    period: String(card.period || session?.period || ""),
    status: String(card.status || "draft"),
    title: title || "汇报",
    body_md: sessionBody,
    feishu_sync_status: card.feishu_sync_status,
    feishu_url: card.feishu_url,
  };
}

function asCard(raw: unknown): WorkReportPublicCard | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const title = typeof o.title === "string" ? o.title : null;
  const report_kind = typeof o.report_kind === "string" ? o.report_kind : null;
  const period = typeof o.period === "string" ? o.period : null;
  const status = typeof o.status === "string" ? o.status : null;
  const report_id = typeof o.report_id === "string" ? o.report_id : null;
  const doc_id = typeof o.doc_id === "string" ? o.doc_id : null;
  const folder_id = typeof o.folder_id === "string" ? o.folder_id : null;
  if (!title && !report_kind && !status && !report_id && !doc_id && !folder_id) return null;
  return {
    report_id,
    doc_id,
    folder_id,
    title,
    report_kind,
    period,
    status,
    feishu_sync_status: typeof o.feishu_sync_status === "string" ? o.feishu_sync_status : null,
    feishu_url: typeof o.feishu_url === "string" ? o.feishu_url : null,
  };
}

/** 从 SSE done / HTTP / tool_calls 结果中解析 public_card。 */
export function extractWorkReportPublicCard(payload: unknown): WorkReportPublicCard | null {
  if (!payload || typeof payload !== "object") return null;
  const o = payload as Record<string, unknown>;
  const direct = asCard(o.public_card) || asCard(o.card);
  if (direct) return direct;

  const toolCalls = o.tool_calls;
  if (!Array.isArray(toolCalls)) return null;
  let last: WorkReportPublicCard | null = null;
  for (const tc of toolCalls) {
    if (!tc || typeof tc !== "object") continue;
    const t = tc as Record<string, unknown>;
    const name = String(t.name || "");
    if (!name.includes("work_report")) continue;
    const result = t.result && typeof t.result === "object" ? (t.result as Record<string, unknown>) : t;
    const card = asCard(result.card) || asCard(result.public_card) || asCard(result);
    if (card) last = card;
  }
  return last;
}
