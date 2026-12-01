/**
 * 知识库文件夹 ACL 可见范围文案（只读）。
 * 数据来自 GET /api/knowledge/folders 的 scope.share_scopes / share_kinds，
 * 以及对汇报夹稳定 id（f_wr_daily_* / f_wr_period_*）的已知规则。
 *
 * 多 scope 时枚举全部可读标签（顿号连接），不做「最高优先级单 pill」截断。
 */

export type FolderShareScopeEntry = {
  target?: string | null;
  access_kind?: string | null;
};

export type FolderAclInput = {
  folder_id?: string | null;
  scope?: {
    share_scopes?: FolderShareScopeEntry[] | null;
    share_add?: FolderShareScopeEntry | null;
    work_report_kind?: string | null;
  } | null;
  share_kinds?: string[] | null;
  kind?: string | null;
};

function collectShareEntries(folder: FolderAclInput): FolderShareScopeEntry[] {
  const scope = folder.scope && typeof folder.scope === "object" ? folder.scope : {};
  const hist = Array.isArray(scope.share_scopes) ? scope.share_scopes : [];
  const out: FolderShareScopeEntry[] = hist.filter((x) => x && typeof x === "object");
  if (scope.share_add && typeof scope.share_add === "object") {
    out.push(scope.share_add);
  }
  return out;
}

function hasShare(
  entries: FolderShareScopeEntry[],
  target: string,
  accessKind?: string,
): boolean {
  const t = target.toLowerCase();
  const ak = accessKind?.toLowerCase();
  return entries.some((e) => {
    if (String(e.target || "").trim().toLowerCase() !== t) return false;
    if (!ak) return true;
    return String(e.access_kind || "public").trim().toLowerCase() === ak;
  });
}

/**
 * 按稳定顺序返回全部可见范围标签（不含截断）。
 * 空数组 = 普通私有夹、无摘要。
 */
export function folderAclScopeLabels(folder: FolderAclInput): string[] {
  const fid = String(folder.folder_id || "").trim();
  const entries = collectShareEntries(folder);
  const shareKinds = (folder.share_kinds || []).map((k) => String(k || "").trim()).filter(Boolean);
  const workKind = String(folder.scope?.work_report_kind || "").trim();
  const isDaily = fid.startsWith("f_wr_daily_") || workKind === "work_report_daily";
  const isPeriod = fid.startsWith("f_wr_period_") || workKind === "work_report_period";

  const hasLead = hasShare(entries, "department", "lead") || shareKinds.includes("DeptLead");
  const hasMgmt = hasShare(entries, "management") || shareKinds.includes("ManagementPublic");
  // DeptPublic 常与 DeptLead 并存于 share_kinds；有 lead 时不重复标「部门」
  const hasDeptPublic =
    hasShare(entries, "department", "public") || (shareKinds.includes("DeptPublic") && !hasLead);
  const hasProject = shareKinds.includes("ProjectPublic") || hasShare(entries, "project");
  const hasCompany = shareKinds.includes("CompanyPublic") || hasShare(entries, "company");

  if (isDaily) return ["仅本人"];

  if (isPeriod) {
    const labels: string[] = ["仅本人"];
    if (hasLead) labels.push("部门负责人");
    if (hasMgmt) labels.push("管理层");
    return labels;
  }

  const shared: string[] = [];
  if (hasLead) shared.push("部门负责人");
  if (hasMgmt) shared.push("管理层");
  if (hasDeptPublic) shared.push("部门");
  if (hasProject) shared.push("项目");
  if (hasCompany) shared.push("公司");

  if (shared.length > 0) {
    return ["仅本人", ...shared];
  }

  if (
    entries.length > 0 ||
    shareKinds.some((k) => k && k !== "Private") ||
    (folder.kind && folder.kind !== "Private")
  ) {
    return ["仅本人", "已共享"];
  }

  return [];
}

/**
 * 可见范围全文：`仅本人、部门负责人、管理层`；无摘要时返回 null。
 */
export function folderAclSummaryLabel(folder: FolderAclInput): string | null {
  const labels = folderAclScopeLabels(folder);
  if (!labels.length) return null;
  return labels.join("、");
}
