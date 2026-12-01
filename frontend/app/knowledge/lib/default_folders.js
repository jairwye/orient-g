/**
 * Decide dept default folder name for a user.
 * 受保护业务户名单仅来自本地 env（勿在公开仓写实名）：
 * NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES=user_a,user_b
 * @param {{username: string | undefined | null, existingNames: string[], candidates: string[]}} args
 * @returns {string | null}
 */
export function isDeptDefaultFolderUser(username) {
  const un = String(username || "").trim();
  if (!un) return false;
  const raw = String(process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES || "").trim();
  if (!raw) return false;
  const allow = new Set(
    raw
      .split(",")
      .map((x) => String(x || "").trim())
      .filter(Boolean),
  );
  return allow.has(un);
}

export function pickDeptDefaultFolderName(args) {
  const username = String(args?.username || "").trim();
  if (!isDeptDefaultFolderUser(username)) return null;
  const existing = new Set((args?.existingNames || []).map((x) => String(x || "").trim()).filter(Boolean));
  const candidates = (args?.candidates || []).map((x) => String(x || "").trim()).filter(Boolean);
  for (const c of candidates) {
    if (!existing.has(c)) return c;
  }
  return null;
}
