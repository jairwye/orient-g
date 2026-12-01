"""
财务汇报编排器（1.2.4.a + 1.2.4.b）：draft → finalized → submitted。

权威写路径；MCP / HTTP / 飞书 bot（c）均应调用本模块，勿另造一套状态机。
finalize：KB 权威定稿；飞书云文档为定稿镜像（未配置 → skipped；失败 → failed 可重试）。
草稿禁止同步飞书。
"""

from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import text

from backend.database import get_db
from backend.services import kb_documents as kb_docs
from backend.services.knowledge_audit import write_event
from backend.services.user_acl_store import get_user, is_management_role, list_users

logger = logging.getLogger(__name__)

REPORT_KINDS = frozenset(
    {
        "personal_daily",
        "personal_weekly",
        "personal_monthly",
        "dept_weekly",
        "dept_monthly",  # 模板预留；状态机与 submit 规则同 dept_weekly；部门汇总后延
    }
)
SUBMIT_REQUIRED_KINDS = frozenset({"dept_weekly", "dept_monthly"})
STATUSES = frozenset({"draft", "finalized", "submitted"})

AUDIT_CHANNEL = "work_report"


class WorkReportError(Exception):
    def __init__(self, code: str, message: str = ""):
        self.code = (code or "error").strip()
        self.message = (message or self.code).strip()
        super().__init__(self.message)


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _iso(dt: Any) -> str | None:
    if dt is None:
        return None
    if hasattr(dt, "isoformat"):
        return dt.isoformat()
    return str(dt)


def _row_to_dict(row: Any) -> dict[str, Any]:
    return {
        "report_id": str(row[0]),
        "tenant_id": str(row[1]),
        "doc_id": str(row[2] or "") or None,
        "owner_username": str(row[3] or ""),
        "report_kind": str(row[4] or ""),
        "period": str(row[5] or ""),
        "department_id": str(row[6] or "") or None,
        "status": str(row[7] or ""),
        "title": str(row[8] or ""),
        "body_md": str(row[9] or ""),
        "submitted_at": _iso(row[10]),
        "submitted_by": str(row[11] or "") or None,
        "feishu_document_id": str(row[12] or "") or None,
        "feishu_url": str(row[13] or "") or None,
        "feishu_sync_status": str(row[14] or "") or None,
        "finalized_at": _iso(row[15]),
        "created_at": _iso(row[16]),
        "updated_at": _iso(row[17]),
    }


_SELECT_COLS = """
    report_id, tenant_id, doc_id, owner_username, report_kind, period, department_id,
    status, title, body_md, submitted_at, submitted_by,
    feishu_document_id, feishu_url, feishu_sync_status, finalized_at, created_at, updated_at
"""


def ensure_work_report_index_table() -> None:
    """幂等建表（init_kb_documents_tables / 测试均可调用）。"""
    with get_db() as db:
        db.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS work_report_index (
                    report_id TEXT PRIMARY KEY,
                    tenant_id TEXT NOT NULL,
                    doc_id TEXT,
                    owner_username TEXT NOT NULL,
                    report_kind TEXT NOT NULL,
                    period TEXT NOT NULL DEFAULT '',
                    department_id TEXT,
                    status TEXT NOT NULL DEFAULT 'draft',
                    title TEXT NOT NULL DEFAULT '',
                    body_md TEXT NOT NULL DEFAULT '',
                    submitted_at TIMESTAMP,
                    submitted_by TEXT,
                    feishu_document_id TEXT,
                    feishu_url TEXT,
                    feishu_sync_status TEXT,
                    finalized_at TIMESTAMP,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
        )
        db.execute(
            text(
                """
                CREATE INDEX IF NOT EXISTS ix_work_report_index_tenant_owner
                ON work_report_index (tenant_id, owner_username, created_at DESC)
                """
            )
        )
        db.execute(
            text(
                """
                CREATE INDEX IF NOT EXISTS ix_work_report_index_tenant_status
                ON work_report_index (tenant_id, status, report_kind)
                """
            )
        )


def _audit(
    tenant_id: str,
    *,
    username: str | None,
    action: str,
    meta: dict[str, Any] | None = None,
) -> None:
    m = dict(meta or {})
    m["channel"] = f"{AUDIT_CHANNEL}.{action}"
    try:
        write_event(
            tenant_id,
            username=username,
            event_type=f"{AUDIT_CHANNEL}.{action}",
            meta=m,
        )
    except Exception:
        logger.debug("work_report audit write failed for %s", action, exc_info=True)


def get_report(tenant_id: str, report_id: str) -> dict[str, Any] | None:
    tid = (tenant_id or "").strip() or "tenant1"
    rid = (report_id or "").strip()
    if not rid:
        return None
    with get_db() as db:
        row = db.execute(
            text(f"SELECT {_SELECT_COLS} FROM work_report_index WHERE tenant_id=:t AND report_id=:r"),
            {"t": tid, "r": rid},
        ).fetchone()
    return _row_to_dict(row) if row else None


def _existing_kb_doc_ids(tenant_id: str, doc_ids: list[str]) -> set[str]:
    """批量查询仍存在于 kb_user_documents 的 doc_id。"""
    tid = (tenant_id or "").strip() or "tenant1"
    want = sorted({str(d).strip() for d in doc_ids if str(d or "").strip()})
    if not want:
        return set()
    found: set[str] = set()
    # SQLite 变量上限保守分批
    chunk = 200
    with get_db() as db:
        for i in range(0, len(want), chunk):
            part = want[i : i + chunk]
            placeholders = ", ".join(f":d{j}" for j in range(len(part)))
            params: dict[str, Any] = {"t": tid}
            for j, did in enumerate(part):
                params[f"d{j}"] = did
            rows = db.execute(
                text(
                    f"""
                    SELECT doc_id FROM kb_user_documents
                    WHERE tenant_id = :t AND doc_id IN ({placeholders})
                    """
                ),
                params,
            ).fetchall()
            for r in rows:
                found.add(str(r[0]))
    return found


def is_orphan_work_report(report: dict[str, Any]) -> bool:
    """index 挂了 doc_id 但 KB 文档已不存在 → 孤儿（不应再出现在「我的汇报」）。"""
    did = str(report.get("doc_id") or "").strip()
    if not did:
        return False
    tid = str(report.get("tenant_id") or "").strip() or "tenant1"
    return did not in _existing_kb_doc_ids(tid, [did])


def delete_index_by_doc_id(tenant_id: str, doc_id: str) -> int:
    """KB 文档删除时同步移除 work_report_index（含 body_md），避免「我的汇报」幽灵条目。"""
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    did = (doc_id or "").strip()
    if not did:
        return 0
    with get_db() as db:
        res = db.execute(
            text("DELETE FROM work_report_index WHERE tenant_id=:t AND doc_id=:d"),
            {"t": tid, "d": did},
        )
        try:
            n = int(res.rowcount or 0)
        except Exception:
            n = 0
    if n:
        _audit(tid, username=None, action="index_delete_by_doc", meta={"doc_id": did, "count": n})
    return n


def delete_report(tenant_id: str, username: str, report_id: str) -> dict[str, Any]:
    """
    删除本人汇报：KB 文档（若有）+ work_report_index + folder 解绑。
    有 doc_id 时按汇报本人权限硬删文档（不依赖 KB owner 是否与本人一致），
    避免「我的汇报已删、夹内同名稿残留」。
    有 feishu_document_id 时 best-effort 删飞书镜像（失败不阻断）。
    """
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    rid = (report_id or "").strip()
    if not un:
        raise WorkReportError("username_required")
    if not rid:
        raise WorkReportError("report_id_required", "缺少 report_id")
    row = get_report(tid, rid)
    if not row:
        raise WorkReportError("not_found", "汇报不存在")
    _require_owner(row, un)
    feishu_did = str(row.get("feishu_document_id") or "").strip() or None
    if feishu_did:
        try:
            from backend.services.feishu_sync import delete_doc_from_feishu

            delete_doc_from_feishu(feishu_did)
        except Exception:
            logger.debug("delete_report feishu mirror cleanup failed", exc_info=True)
    did = str(row.get("doc_id") or "").strip() or None
    if did:
        from backend.services import kb_documents as kb_docs

        # 已校验汇报本人：硬删挂接文档（owner 错配也不留夹内孤儿）
        kb_docs.delete_document_record(tid, did, sync_work_report_index=True)
        # 若文档本就不存在，仍清 index
        if get_report(tid, rid) is not None:
            delete_index_by_doc_id(tid, did)
            with get_db() as db:
                db.execute(
                    text("DELETE FROM work_report_index WHERE tenant_id=:t AND report_id=:r"),
                    {"t": tid, "r": rid},
                )
    else:
        with get_db() as db:
            db.execute(
                text("DELETE FROM work_report_index WHERE tenant_id=:t AND report_id=:r"),
                {"t": tid, "r": rid},
            )
    # 兜底：确保该 report_id 不再残留
    if get_report(tid, rid) is not None:
        with get_db() as db:
            db.execute(
                text("DELETE FROM work_report_index WHERE tenant_id=:t AND report_id=:r"),
                {"t": tid, "r": rid},
            )
    _audit(
        tid,
        username=un,
        action="delete_report",
        meta={"report_id": rid, "doc_id": did},
    )
    return {"ok": True, "report_id": rid, "doc_id": did}


def purge_orphan_work_report_index(tenant_id: str | None = None, *, limit: int = 500) -> int:
    """回填清理：删除 doc_id 指向已不存在 KB 文档的 index 行。"""
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or None
    lim = max(1, min(5000, int(limit or 500)))
    clauses = ["doc_id IS NOT NULL", "doc_id != ''"]
    params: dict[str, Any] = {"lim": lim}
    if tid:
        clauses.append("tenant_id = :t")
        params["t"] = tid
    where = " AND ".join(clauses)
    with get_db() as db:
        rows = db.execute(
            text(
                f"""
                SELECT report_id, tenant_id, doc_id
                FROM work_report_index
                WHERE {where}
                ORDER BY updated_at DESC
                LIMIT :lim
                """
            ),
            params,
        ).fetchall()
    if not rows:
        return 0
    by_tenant: dict[str, list[tuple[str, str]]] = {}
    for r in rows:
        rid, rtid, did = str(r[0]), str(r[1] or "") or "tenant1", str(r[2] or "").strip()
        if not did:
            continue
        by_tenant.setdefault(rtid, []).append((rid, did))
    purge_ids: list[tuple[str, str]] = []
    for rtid, pairs in by_tenant.items():
        alive = _existing_kb_doc_ids(rtid, [d for _, d in pairs])
        for rid, did in pairs:
            if did not in alive:
                purge_ids.append((rtid, rid))
    if not purge_ids:
        return 0
    deleted = 0
    with get_db() as db:
        for rtid, rid in purge_ids:
            res = db.execute(
                text("DELETE FROM work_report_index WHERE tenant_id=:t AND report_id=:r"),
                {"t": rtid, "r": rid},
            )
            try:
                deleted += int(res.rowcount or 0)
            except Exception:
                deleted += 1
    if deleted:
        _audit(
            tid or "tenant1",
            username=None,
            action="index_purge_orphans",
            meta={"count": deleted},
        )
    return deleted


def _is_work_report_folder_id(folder_id: str) -> bool:
    fid = (folder_id or "").strip()
    return fid.startswith("f_wr_daily_") or fid.startswith("f_wr_period_")


def list_unindexed_work_report_folder_docs(
    tenant_id: str | None = None,
    *,
    folder_ids: list[str] | None = None,
    limit: int = 500,
) -> list[dict[str, Any]]:
    """
    反向孤儿：挂在汇报夹（f_wr_daily_* / f_wr_period_*）内、但不被任何
    work_report_index.doc_id 引用的 KB 文档。
    """
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    lim = max(1, min(5000, int(limit or 500)))
    want = sorted(
        {
            str(x).strip()
            for x in (folder_ids or [])
            if str(x or "").strip() and _is_work_report_folder_id(str(x))
        }
    )
    params: dict[str, Any] = {"t": tid, "lim": lim}
    folder_sql = ""
    if want:
        placeholders = ", ".join(f":f{i}" for i in range(len(want)))
        folder_sql = f"AND fr.folder_id IN ({placeholders})"
        for i, fid in enumerate(want):
            params[f"f{i}"] = fid
    else:
        folder_sql = (
            "AND (fr.folder_id LIKE 'f_wr_daily_%' OR fr.folder_id LIKE 'f_wr_period_%')"
        )
    with get_db() as db:
        rows = db.execute(
            text(
                f"""
                SELECT fr.folder_id, d.doc_id, d.title, d.owner_username, d.updated_at
                FROM kb_folder_resources fr
                INNER JOIN kb_user_documents d
                  ON d.tenant_id = fr.tenant_id AND d.doc_id = fr.resource_id
                WHERE fr.tenant_id = :t
                  AND fr.resource_type = 'doc'
                  {folder_sql}
                  AND NOT EXISTS (
                    SELECT 1 FROM work_report_index w
                    WHERE w.tenant_id = fr.tenant_id
                      AND w.doc_id = fr.resource_id
                  )
                ORDER BY d.updated_at DESC NULLS LAST
                LIMIT :lim
                """
            ),
            params,
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        out.append(
            {
                "folder_id": str(r[0] or ""),
                "doc_id": str(r[1] or ""),
                "title": str(r[2] or ""),
                "owner_username": str(r[3] or ""),
                "updated_at": str(r[4] or ""),
            }
        )
    return out


def purge_unindexed_work_report_kb_docs(
    tenant_id: str | None = None,
    *,
    folder_ids: list[str] | None = None,
    keep_doc_ids: list[str] | None = None,
    limit: int = 500,
) -> int:
    """删除汇报夹内未被 index 引用的 KB 文档（可 keep_doc_ids 白名单）。"""
    tid = (tenant_id or "").strip() or "tenant1"
    keep = {str(x).strip() for x in (keep_doc_ids or []) if str(x or "").strip()}
    orphans = list_unindexed_work_report_folder_docs(
        tid, folder_ids=folder_ids, limit=limit
    )
    deleted = 0
    for row in orphans:
        did = str(row.get("doc_id") or "").strip()
        if not did or did in keep:
            continue
        if kb_docs.delete_document_record(tid, did, sync_work_report_index=False):
            deleted += 1
    if deleted:
        _audit(
            tid,
            username=None,
            action="kb_purge_unindexed_work_report_docs",
            meta={"count": deleted, "folder_ids": folder_ids},
        )
    return deleted


def _is_ephemeral_wr_owner(username: str) -> bool:
    """pytest / 合成临时户；合规标准测试账号（admin / fin_pro01_* 等）永不匹配。"""
    from backend.services.ephemeral_test_accounts import is_ephemeral_test_username

    return is_ephemeral_test_username(username)


def purge_ephemeral_docs_in_shared_dept_period_folders(
    tenant_id: str | None = None,
    *,
    department_ids: list[str] | None = None,
    keep_doc_ids: list[str] | None = None,
    limit: int = 500,
) -> int:
    """
    硬删共享部门周月报夹（f_wr_period_dept_*）内 ephemeral 测试户残留文档，
    并同步清 work_report_index。keep_doc_ids 白名单（如真实负责人有效稿）不删。
    """
    from backend.services.kb_folders import list_folder_user_doc_ids
    from backend.services.work_report_folders import stable_dept_period_folder_id

    tid = (tenant_id or "").strip() or "tenant1"
    keep = {str(x).strip() for x in (keep_doc_ids or []) if str(x or "").strip()}
    lim = max(1, min(5000, int(limit or 500)))
    depts = [
        str(d).strip()
        for d in (department_ids or [])
        if str(d or "").strip()
    ]
    if not depts:
        with get_db() as db:
            rows = db.execute(
                text(
                    """
                    SELECT folder_id FROM kb_folders
                    WHERE tenant_id=:t AND folder_id LIKE 'f_wr_period_dept_%'
                    """
                ),
                {"t": tid},
            ).fetchall()
        folder_ids = [str(r[0]) for r in rows if r and r[0]]
    else:
        folder_ids = [stable_dept_period_folder_id(d) for d in depts]

    deleted = 0
    for fid in folder_ids:
        doc_ids = list_folder_user_doc_ids(tid, folder_id=fid)[:lim]
        for did in doc_ids:
            if not did or did in keep:
                continue
            owner = kb_docs.get_document_owner(tid, did) or ""
            if not _is_ephemeral_wr_owner(owner):
                continue
            if kb_docs.delete_document_record(tid, did, sync_work_report_index=True):
                deleted += 1
                delete_index_by_doc_id(tid, did)
    if deleted:
        _audit(
            tid,
            username=None,
            action="kb_purge_ephemeral_dept_period_docs",
            meta={"count": deleted, "folder_ids": folder_ids},
        )
    return deleted


def _require_owner(report: dict[str, Any], username: str) -> None:
    if (report.get("owner_username") or "").strip() != (username or "").strip():
        raise WorkReportError("not_owner", "仅书写人可操作该汇报")


def _can_submit(username: str, report: dict[str, Any]) -> bool:
    un = (username or "").strip()
    if not un:
        return False
    if (report.get("owner_username") or "").strip() == un:
        return True
    user = get_user(un) or {}
    if bool(user.get("is_department_lead")):
        dept = str(user.get("department") or "").strip()
        rdept = str(report.get("department_id") or "").strip()
        if dept and rdept and dept == rdept:
            return True
    return False


def _bind_doc_to_work_report_folder(tenant_id: str, *, doc_id: str, folder_id: str) -> None:
    """将文档绑到汇报子目录，并合并该 folder 的 collection ACL。"""
    from backend.services.kb_acl_store import set_resource_assignments
    from backend.services.kb_folders import bind_resource_to_folder, get_folder

    tid = (tenant_id or "").strip() or "tenant1"
    did = (doc_id or "").strip()
    fid = (folder_id or "").strip()
    if not did or not fid:
        return
    try:
        bind_resource_to_folder(tid, folder_id=fid, resource_type="doc", resource_id=did)
        folder = get_folder(tid, folder_id=fid) or {}
        cids = [str(x).strip() for x in (folder.get("collection_ids") or []) if str(x).strip()]
        if cids:
            set_resource_assignments(
                tid, resource_type="doc", resource_id=did, collection_ids=cids
            )
        # 周月报若已 share→management，补齐特殊 ACL
        scope = folder.get("scope") if isinstance(folder.get("scope"), dict) else {}
        hist = scope.get("share_scopes") if isinstance(scope.get("share_scopes"), list) else []
        entries = [x for x in hist if isinstance(x, dict)]
        legacy = scope.get("share_add")
        if isinstance(legacy, dict):
            entries.append(legacy)
        if any(str(e.get("target") or "").lower() == "management" for e in entries):
            kb_docs.merge_special_doc_acl(
                tid, did, {"allow_management": True, "allow_owner": True}
            )
    except Exception:
        logger.debug("bind work report doc to folder failed", exc_info=True)


def _sync_body_to_kb(
    tenant_id: str,
    username: str,
    *,
    title: str,
    body_md: str,
    doc_id: str | None,
    folder_id: str | None = None,
) -> str:
    """创建或更新 KB 文档正文（.md 同步解析）；可选绑定到汇报 folder。"""
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    safe_title = "".join(c for c in (title or "汇报") if c not in '\\/:*?"<>|')[:80] or "汇报"
    filename = f"{safe_title}.md"
    raw = (body_md or "").encode("utf-8")
    did = (doc_id or "").strip()
    fid = (folder_id or "").strip() or None
    if not did:
        info = kb_docs.upload_user_document(tid, un, filename=filename, raw=raw)
        did = str(info.get("doc_id") or "")
        if did and fid:
            _bind_doc_to_work_report_folder(tid, doc_id=did, folder_id=fid)
        return did
    # 已有 doc：重写 raw 并重新打包（保持同一 doc_id / ACL）
    with get_db() as db:
        row = db.execute(
            text(
                """
                SELECT storage_path, original_filename, owner_username
                FROM kb_user_documents
                WHERE tenant_id=:t AND doc_id=:d
                """
            ),
            {"t": tid, "d": did},
        ).fetchone()
    if not row:
        info = kb_docs.upload_user_document(tid, un, filename=filename, raw=raw)
        did = str(info.get("doc_id") or "")
        if did and fid:
            _bind_doc_to_work_report_folder(tid, doc_id=did, folder_id=fid)
        return did
    from pathlib import Path
    from backend.config import settings

    storage_path = str(row[0] or "").strip()
    owner = str(row[2] or un).strip() or un
    if storage_path:
        raw_path = Path(settings.upload_dir).resolve() / storage_path
        raw_path.parent.mkdir(parents=True, exist_ok=True)
        raw_path.write_bytes(raw)
        # 清旧 chunks 后重解析
        with get_db() as db:
            db.execute(text("DELETE FROM kb_user_document_chunks WHERE doc_id=:d"), {"d": did})
            db.execute(
                text(
                    """
                    UPDATE kb_user_documents
                    SET title=:title, size_bytes=:sz, status='uploaded', updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND doc_id=:d
                    """
                ),
                {"title": safe_title, "sz": len(raw), "t": tid, "d": did},
            )
        kb_docs._parse_and_package_document(  # noqa: SLF001 — 同包内复用解析管线
            tid,
            owner,
            doc_id=did,
            title=safe_title,
            safe_name=str(row[1] or filename),
            raw_path=raw_path,
            source_hash=__import__("hashlib").sha256(raw).hexdigest(),
            private_collection_id=kb_docs.dynamic_private_collection_id(owner),
            status_before_parse="uploaded",
        )
    if fid:
        _bind_doc_to_work_report_folder(tid, doc_id=did, folder_id=fid)
    return did


def save_draft(
    tenant_id: str,
    username: str,
    *,
    report_kind: str,
    period: str,
    title: str,
    body_md: str,
    report_id: str | None = None,
    department_id: str | None = None,
) -> dict[str, Any]:
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        raise WorkReportError("username_required")
    kind = (report_kind or "").strip()
    if kind not in REPORT_KINDS:
        raise WorkReportError("invalid_report_kind", f"不支持的 report_kind: {kind}")
    period_s = (period or "").strip()
    # 安全网：落库前剥过程旁白/定稿 CTA，避免确认稿脏行进入 draft body
    body = polish_work_report_body(body_md if body_md is not None else "")
    dept = (department_id or "").strip() or None
    if kind in SUBMIT_REQUIRED_KINDS and not dept:
        user = get_user(un) or {}
        dept = str(user.get("department") or "").strip() or None
    title_s = sanitize_display_title(
        (title or "").strip(),
        kind,
        period_s,
        department_id=dept,
    )

    from backend.services.work_report_folders import folder_id_for_report_kind

    try:
        target_folder_id = folder_id_for_report_kind(tid, un, kind)
    except Exception:
        logger.debug("resolve work report folder failed", exc_info=True)
        target_folder_id = None

    rid = (report_id or "").strip() or None
    if rid:
        existing = get_report(tid, rid)
        if not existing:
            raise WorkReportError("not_found", "汇报不存在")
        _require_owner(existing, un)
        if existing["status"] == "submitted":
            raise WorkReportError("immutable", "已提交汇报不可再改草稿")
        # finalized 允许改稿回 draft（再定稿）
        did = _sync_body_to_kb(
            tid,
            un,
            title=title_s,
            body_md=body,
            doc_id=existing.get("doc_id"),
            folder_id=target_folder_id,
        )
        with get_db() as db:
            db.execute(
                text(
                    """
                    UPDATE work_report_index
                    SET report_kind=:k, period=:p, department_id=:dept, title=:title,
                        body_md=:body, doc_id=:did, status='draft',
                        finalized_at=NULL, feishu_sync_status=NULL, feishu_url=NULL,
                        updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND report_id=:r
                    """
                ),
                {
                    "k": kind,
                    "p": period_s,
                    "dept": dept,
                    "title": title_s,
                    "body": body,
                    "did": did or existing.get("doc_id"),
                    "t": tid,
                    "r": rid,
                },
            )
        out = get_report(tid, rid)
        _audit(tid, username=un, action="save_draft", meta={"report_id": rid, "doc_id": did})
        assert out
        return out

    rid = f"wr_{uuid.uuid4().hex}"
    did = _sync_body_to_kb(
        tid, un, title=title_s, body_md=body, doc_id=None, folder_id=target_folder_id
    )
    with get_db() as db:
        db.execute(
            text(
                """
                INSERT INTO work_report_index
                    (report_id, tenant_id, doc_id, owner_username, report_kind, period,
                     department_id, status, title, body_md, created_at, updated_at)
                VALUES
                    (:r, :t, :did, :u, :k, :p, :dept, 'draft', :title, :body,
                     CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """
            ),
            {
                "r": rid,
                "t": tid,
                "did": did or None,
                "u": un,
                "k": kind,
                "p": period_s,
                "dept": dept,
                "title": title_s,
                "body": body,
            },
        )
    out = get_report(tid, rid)
    _audit(tid, username=un, action="save_draft", meta={"report_id": rid, "doc_id": did})
    assert out
    return out


def compose_canonical_body_md(
    *,
    progress: str = "",
    risk: str = "",
    cross: str = "",
    notes: str = "",
    asks: str = "",
    include_asks_section: bool = False,
) -> str:
    """将分节映射为标准四节 body_md；可选第五节「需协助」（Agent 组稿；不强迫用户填表）。"""

    def _or_pending(v: str) -> str:
        t = (v or "").strip()
        return t or "（待补录）"

    parts = [
        "## 本期进展",
        _or_pending(progress),
        "",
        "## 问题与风险",
        _or_pending(risk),
        "",
        "## 跨期/待办",
        _or_pending(cross),
        "",
        "## 备注",
        _or_pending(notes),
        "",
    ]
    asks_t = (asks or "").strip()
    if include_asks_section or asks_t:
        parts.extend(
            [
                "## 需协助",
                asks_t or "无",
                "",
            ]
        )
    return "\n".join(parts)


_PERIOD_RE = {
    "personal_daily": r"^\d{4}-\d{2}-\d{2}$",
    "personal_weekly": r"^\d{4}-W\d{2}$",
    "dept_weekly": r"^\d{4}-W\d{2}$",
    "personal_monthly": r"^\d{4}-\d{2}$",
    "dept_monthly": r"^\d{4}-\d{2}$",
}

_EXPLICIT_NONE = frozenset({"无", "无。", "无风险", "无待办", "暂无", "没有", "没有。"})
_EMPTY_SECTION = frozenset({"", "（待补录）", "-", "—", "…", "..."})


def _is_explicit_none(section: str) -> bool:
    s = (section or "").strip()
    if s in _EXPLICIT_NONE:
        return True
    return bool(s) and s.replace("。", "").replace(".", "") in {
        "无",
        "无风险",
        "无待办",
        "暂无",
        "没有",
    }


def _is_empty_section(section: str) -> bool:
    s = (section or "").strip()
    return s in _EMPTY_SECTION


def _period_format_ok(report_kind: str, period: str) -> bool:
    import re

    p = (period or "").strip()
    if not p:
        return False
    pat = _PERIOD_RE.get((report_kind or "").strip())
    if not pat:
        return True
    return bool(re.match(pat, p))


_SOFT_THEME_SECTION_NAMES = frozenset(
    {"本期进展", "问题与风险", "跨期/待办", "备注", "需协助"}
)


def _extract_soft_theme_content(line: str) -> str | None:
    """解析软主题行正文：##/###/#### 主题 / **主题** / 残缺 *主题**·**主题*（节名除外）。"""
    import re

    t = (line or "").strip()
    if not t:
        return None
    # 含误升为 ## 的软主题；四节名由 _is_soft_theme_heading_line 排除
    m = re.match(r"^#{2,4}\s+(.+)$", t)
    if m:
        return (m.group(1) or "").strip() or None
    # 对称或残缺加粗（Hermes/展示层常见 *foo** / **foo*）
    m = re.match(r"^\*{1,2}(.+?)\*{1,2}$", t)
    if m and t.startswith("*") and t.endswith("*"):
        content = (m.group(1) or "").strip()
        # 拒绝整行被 bullet 吃掉的「* 正文」（须无空格紧贴）
        if content and not content.startswith(" ") and "*" not in content:
            return content
    return None


def _is_soft_theme_heading_line(line: str) -> bool:
    """短主题行：##/### 退伙协议… / **财务与资金计划**（非日期·来源、非按人分块）。"""
    import re

    content = _extract_soft_theme_content(line)
    if not content or len(content) > 48:
        return False
    if content in _SOFT_THEME_SECTION_NAMES:
        return False
    if re.search(r"orientg", content, flags=re.I):
        return False
    if re.search(r"\d{4}-\d{2}-\d{2}|\d{4}-W\d{1,2}|\b\d{4}\b", content):
        return False
    if re.search(
        r"个人[日周月]报|部门[周月]报|成员周报|负责人周报|负责人日报|日报|周报|月报",
        content,
    ):
        return False
    if re.match(
        r"^[A-Za-z0-9_\u4e00-\u9fff.-]{2,64}\s*[·•\-–—]\s*(?:\d{4}|\d{1,2}-\d{1,2})",
        content,
        flags=re.I,
    ):
        return False
    return bool(re.search(r"[\u4e00-\u9fffA-Za-z]", content))


def _demote_soft_theme_heading(line: str) -> str:
    t = (line or "").strip()
    if not _is_soft_theme_heading_line(t):
        return t
    content = _extract_soft_theme_content(t) or ""
    return f"**{content}**" if content else t


def _is_source_crumb_content(content: str) -> bool:
    import re

    c = (content or "").strip()
    if not c:
        return True
    if re.fullmatch(r"\d{4}", c):
        return True
    if re.fullmatch(r"\d{1,2}-\d{1,2}", c):
        return True
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", c):
        return True
    if re.fullmatch(r"\d{4}-W\d{1,2}", c, flags=re.I):
        return True
    if re.fullmatch(r"\d{4}-\d{2}", c):
        return True
    if re.fullmatch(
        r"(?:\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}|\d{4}-W\d{1,2})\s*[·•\-–—]\s*.*",
        c,
        flags=re.I,
    ) and re.search(r"个人[日周月]报|部门[周月]报|日报|周报|月报|成员周报|负责人周报", c):
        return True
    if re.fullmatch(
        r"[A-Za-z0-9_\u4e00-\u9fff.-]{2,64}\s*[·•\-–—]\s*"
        r"(?:\d{4}-\d{2}-\d{2}|\d{4}-W\d{1,2}|\d{1,2}-\d{1,2})\s*[·•\-–—]\s*.+",
        c,
        flags=re.I,
    ) and re.search(
        r"个人[日周月]报|部门[周月]报|日报|周报|月报|成员周报|负责人周报|负责人日报",
        c,
    ):
        return True
    if re.fullmatch(r"个人[日周月]报\s*\d{4}(?:-\d{2}(?:-\d{2})?)?", c):
        return True
    if re.fullmatch(
        r"部门[周月]报\s*\d{4}(?:-W?\d{1,2})?(?:\s*草稿)?",
        c,
        flags=re.I,
    ):
        return True
    if re.fullmatch(
        r"(?:个人|部门)?[日周月]报\d{4}-W\d{1,2}\s*草稿",
        c,
        flags=re.I,
    ):
        return True
    if re.fullmatch(r"(?:成员|负责人)周报(?:\s*\d{4}(?:-W?\d{1,2})?)?", c, flags=re.I):
        return True
    return False


def _is_synth_source_noise_line(line: str) -> bool:
    """合成种子/漏洗确认稿中的来源碎屑：日期·来源 ##/###、孤立日期、个人日报标签行。软主题与四节标题保留。"""
    import re

    t = (line or "").strip()
    if not t:
        return False
    # 空 bullet
    if re.match(r"^[-*•]\s*$", t):
        return True
    # ##/### 来源碎屑剥掉；四节与软主题白名单保留（polish 再降级软主题为 **主题**）
    m = re.match(r"^#{2,4}\s+(.+)$", t)
    if m:
        content = (m.group(1) or "").strip()
        if content in _SOFT_THEME_SECTION_NAMES:
            return False
        if _is_soft_theme_heading_line(t):
            return False
        return True
    content = re.sub(r"^[-*•]\s+", "", t).strip()
    if not content:
        return True
    return _is_source_crumb_content(content)


def _is_finalize_cta_line(line: str) -> bool:
    """短定稿 CTA（确认稿气泡末尾、四节之外可展示；不进 body_md 四节）。"""
    import re

    t = (line or "").strip()
    if not t:
        return False
    content = re.sub(r"^[-*•]\s+", "", t).strip()
    content = content.strip("（）()「」\"'").strip()
    if not content:
        return False
    # 夹带重组/过滤等元话语 → 非纯 CTA
    if re.search(
        r"过滤对照|已下沉|基础事项|素材已按|按负责人主线|合并说明|重组说明|"
        r"风格评估|各条均为结果导向|无需改写|确认稿外|不进四节|稿件已齐",
        content,
    ):
        return False
    return bool(
        re.fullmatch(
            r"(?:请确认[；;，,]?[^\n]{0,48}定稿[」\"']?[。.]?"
            r"(?:[，,]?\s*或(?:回复[「\"']?定稿[」\"']?|继续补充(?:修改)?)[。.]?)?|"
            r"请点界面[「\"']?定稿[」\"']?[。.]?|"
            r"可点[「\"']?定稿[」\"']?[。.]?"
            r"(?:[，,]?\s*或继续补充(?:修改)?[。.]?)?|"
            r"请回复[「\"']?定稿[」\"']?[。.]?)",
            content,
        )
    )


def _is_meta_discourse_line(line: str) -> bool:
    """系统/智能体元话语、流程提示、风格评估——不得进入四节正文（含备注）。短定稿 CTA 白名单除外。"""
    import re

    t = (line or "").strip()
    if not t:
        return False
    content = re.sub(r"^[-*•]\s+", "", t).strip()
    content = content.strip("（）()「」\"'").strip()
    if not content:
        return False
    # 纯短定稿 CTA：确认稿气泡可保留，不算元话语
    if _is_finalize_cta_line(t):
        return False
    # 过滤/合成流程说明（不含短定稿 CTA）
    if re.search(
        r"过滤对照|已下沉日常基础事项|基础事项已下沉|已下沉基础事项|"
        r"基础事项[^\n]{0,24}(?:已下沉|详见)|"
        r"素材已按|按负责人主线合并|合并说明|重组说明|"
        r"风格评估|各条均为结果导向|无需改写|"
        r"确认稿外|不进四节|"
        r"同周期已定稿|仍为草稿",
        content,
    ):
        return True
    # 质量自检 / 缺数量化旁白（确认稿四节硬禁；空节占位「（待补录）」除外）
    if re.match(r"^(?:自检[：:]|待补量化|待补充(?:[：:]|$)|待补(?!录))", content) or re.search(
        r"不影响定稿|可后续补充|缺量化[，,]?请补数",
        content,
    ):
        return True
    # 「补充说明：未提供…保持原表述」等缺数过程旁白（确认稿任意节硬禁）
    if re.search(
        r"补充说明[：:]|未提供异常项|保持原表述",
        content,
    ):
        return True
    # 润色操作回执 / 齐备过程旁白（任意节硬禁；勿误伤业务「文档齐备」）
    if re.search(
        # 勿用裸「按建议润色整份」：会误伤「可回复『按建议润色整份』」操作指引
        r"已按建议润色|润色要点|三节齐备|四节齐备|"
        r"无备注节|备注节已删除|已从跨期节删除|已从备注节删除|"
        r"未写入自检|未写入待补|确认稿如下|"
        r"定稿前可补充|不补充也可定稿|补充后稿子更实|"
        r"这是(?:周|月|日)?报确认稿|这是确认稿",
        content,
    ):
        return True
    # 夹带定稿 CTA 的过程自述（纯短 CTA 已白名单；混合旁白进 body 须剥）
    if re.search(
        r"可(?:直接)?点[「\"']?定稿|请确认后点击[「\"']?定稿|"
        r"请点界面[「\"']?定稿|请回复[「\"']?定稿",
        content,
    ):
        return True
    # 其它纯流程旁白（无业务事实）
    if re.fullmatch(
        r"(?:稿件已齐[，,]?[^\n]{0,40}|已按[^\n]{0,20}合并[^\n]{0,40})",
        content,
    ):
        return True
    # 同周期旁白被 list-glue 拆坏后的日期碎屑
    if re.fullmatch(r"(?:\d{1,2}[、,]\d{1,2}|[）)].{0,8}仍为草稿.*)", content):
        return True
    return False


_WEEKLY_INTRA_OPEN_TODO_RE = None
_MONTHLY_INTRA_OPEN_TODO_RE = None


def _weekly_intra_open_todo_re():
    """周报跨期：本报告周内仍待完成口吻（硬拦）。"""
    import re

    global _WEEKLY_INTRA_OPEN_TODO_RE
    if _WEEKLY_INTRA_OPEN_TODO_RE is None:
        _WEEKLY_INTRA_OPEN_TODO_RE = re.compile(
            r"本周(?:[一二三四五六日天]|内|末|底)"
            r"(?:\s*[（(][^）)]{0,24}[）)])?"
            r"\s*前?"
            r"|"
            r"本周内(?:邀约|完成|签署|跟进|推进|关闭|处理|提交|交付)",
        )
    return _WEEKLY_INTRA_OPEN_TODO_RE


def _monthly_intra_open_todo_re():
    import re

    global _MONTHLY_INTRA_OPEN_TODO_RE
    if _MONTHLY_INTRA_OPEN_TODO_RE is None:
        _MONTHLY_INTRA_OPEN_TODO_RE = re.compile(
            r"本月(?:内|底|末|[0-9]{1,2}\s*日)"
            r"(?:\s*[（(][^）)]{0,24}[）)])?"
            r"\s*前?"
            r"|"
            r"本月内(?:完成|跟进|推进|关闭|处理|提交|交付)",
        )
    return _MONTHLY_INTRA_OPEN_TODO_RE


def _cross_has_intra_period_open_todos(cross: str, report_kind: str) -> bool:
    """周/月报跨期是否以「本期内仍待完成」口吻写当期未结。已结表述豁免。"""
    import re

    kind = (report_kind or "").strip()
    text = (cross or "").strip()
    if not text:
        return False
    if kind in {"personal_weekly", "dept_weekly"}:
        pat = _weekly_intra_open_todo_re()
    elif kind in {"personal_monthly", "dept_monthly"}:
        pat = _monthly_intra_open_todo_re()
    else:
        return False
    for ln in text.split("\n"):
        content = re.sub(r"^[-*•]\s+", "", ln.strip()).strip()
        if not content or not pat.search(content):
            continue
        # 已结/已完成说明本期内已处置 → 不拦
        if re.search(r"已结|已完成|已关闭|已解决|本周已|本月已|已落实", content):
            continue
        return True
    return False


def _strip_same_period_bubble_meta(body_md: str) -> str:
    """剥气泡旁白整块「同周期已定稿…仍为草稿/可点定稿」，不得进 body_md。"""
    import re

    text = (body_md or "").replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        return text
    text = re.sub(
        r"\n*同周期已定稿[：:][\s\S]*?(?:仍为草稿[^\n]*|可点[「\"']?定稿[^\n]*)",
        "",
        text,
    )
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def polish_work_report_body(body_md: str, *, max_bullet_chars: int = 120) -> str:
    """定稿前 deterministic 规范化：去 doc_chunk/filler、压缩空白、合并重复 bullet。

    不编造事实；不删除用户实质要点（仅裁剪过长 bullet 的尾部空白与明显噪声行）。
    另剥合成种子来源碎屑（### period·title、孤立日期、个人日报标签行）——安全网而非主作者。
    """
    import re

    text_in = _strip_same_period_bubble_meta(
        (body_md or "").replace("\r\n", "\n").replace("\r", "\n")
    )
    if not text_in.strip():
        return text_in

    # drop evidence / doc_chunk / synth source noise / meta-discourse lines
    lines_out: list[str] = []
    for line in text_in.split("\n"):
        raw = line
        t = raw.strip()
        if re.search(
            r"(?i)(?:doc_chunk|evidence_pack|\bdoc_id\b|citations?|基于证据约束|引用证据)",
            t,
        ):
            continue
        if (
            _is_synth_source_noise_line(t)
            or _is_meta_discourse_line(t)
            or _is_finalize_cta_line(t)
        ):
            continue
        t2 = re.sub(
            r"\s*\[(?:doc_chunk|evidence_pack|doc_id|document|source|chunk_id)[^\]]*\]\s*",
            " ",
            raw,
            flags=re.I,
        )
        t2 = re.sub(r"[ \t]{2,}", " ", t2).rstrip()
        lines_out.append(t2)
    text_in = "\n".join(lines_out)

    # collapse 3+ blank lines
    text_in = re.sub(r"\n{3,}", "\n\n", text_in).strip() + "\n"

    # per-section: dedupe consecutive identical bullets; trim filler; soft-cap bullet length
    filler_re = re.compile(
        r"^(?:简单说一下|大概就是|总之|嗯+|啊+|那个|就是说|补充一下)[：:\s]*",
    )

    def _polish_section_body(sec: str) -> str:
        s = (sec or "").strip()
        if not s:
            return s
        out_lines: list[str] = []
        prev_norm = ""
        for ln in s.split("\n"):
            cur = filler_re.sub("", ln.strip())
            if (
                not cur
                or _is_synth_source_noise_line(cur)
                or _is_meta_discourse_line(cur)
                or _is_finalize_cta_line(cur)
            ):
                continue
            if _is_soft_theme_heading_line(cur):
                theme = _demote_soft_theme_heading(cur)
                if theme == prev_norm:
                    continue
                prev_norm = theme
                out_lines.append(theme)
                continue
            # normalize bullet marker（须空白分隔，避免 **主题** 被吃掉一颗 *）
            m = re.match(r"^[-*•]\s+(.+)$", cur)
            content = m.group(1).strip() if m else cur
            content = re.sub(r"\s+", " ", content).strip()
            if (
                not content
                or _is_synth_source_noise_line(content)
                or _is_meta_discourse_line(content)
                or _is_finalize_cta_line(content)
            ):
                continue
            if len(content) > max_bullet_chars:
                content = content[: max_bullet_chars - 1].rstrip() + "…"
            norm = content
            if norm == prev_norm:
                continue
            prev_norm = norm
            out_lines.append(f"- {content}" if m else content)
        # collapse repeated lone 「无」
        if len(out_lines) > 1 and all(_is_explicit_none(x.lstrip("- ").strip()) for x in out_lines):
            return "无"
        return "\n".join(out_lines).strip()

    # rebuild by known headers (preserve order if present)
    headers = ["本期进展", "问题与风险", "跨期/待办", "备注", "需协助"]
    key_map = {
        "本期进展": "progress",
        "问题与风险": "risk",
        "跨期/待办": "cross",
        "备注": "note",
        "需协助": "asks",
    }
    present = [h for h in headers if re.search(rf"##\s*{re.escape(h)}\s*\n", text_in)]
    if not present:
        return text_in

    parts: list[str] = []
    for h in present:
        raw_sec = _extract_section(text_in, key_map[h])
        polished = _polish_section_body(raw_sec)
        if h == "需协助" and not polished:
            continue
        if h == "备注" and (not polished or polished in {"（待补录）", "待补录"}):
            # 备注可选：剥元话语后空/仅占位 →「无」
            parts.extend([f"## {h}", "无", ""])
            continue
        parts.extend([f"## {h}", polished or "（待补录）", ""])
    return "\n".join(parts).rstrip() + "\n"


def finalize_quality_gaps(
    *,
    period: str,
    body_md: str,
    report_kind: str = "",
) -> list[str]:
    """定稿质量兜底（对齐 feature §1.3）：进展禁裸「无」；跨期禁纯「无」；风险可显式「无」。"""
    gaps: list[str] = []
    kind = (report_kind or "").strip()
    period_s = (period or "").strip()
    if not period_s:
        gaps.append("请填写汇报周期")
    elif not _period_format_ok(kind, period_s):
        gaps.append("汇报周期格式不正确（日 YYYY-MM-DD / 周 YYYY-Www / 月 YYYY-MM）")

    progress = _extract_section(body_md or "", "progress")
    risk = _extract_section(body_md or "", "risk")
    cross = _extract_section(body_md or "", "cross")

    if _is_empty_section(progress):
        gaps.append("「本期进展」为空，不可定稿")
    elif _is_explicit_none(progress):
        gaps.append("「本期进展」不可仅为「无」，请写至少 1 条具体成果")

    if _is_empty_section(risk):
        gaps.append("「问题与风险」须填写或显式「无」")

    if _is_empty_section(cross):
        gaps.append("「跨期/待办」须填写下期重点或未结处置（不可留空）")
    elif _is_explicit_none(cross):
        # 日/周/月个人与部门：锁定禁纯「无」
        gaps.append("「跨期/待办」不可仅为「无」，请写下期重点或未结项处置")
    elif _cross_has_intra_period_open_todos(cross, kind):
        if kind in {"personal_weekly", "dept_weekly"}:
            gaps.append(
                "「跨期/待办」不可写本周内仍待完成（如本周四/五前）；"
                "请改为下期重点/未结跨期（下周一前、下期关闭等），或说明本周已结"
            )
        else:
            gaps.append(
                "「跨期/待办」不可写本期内仍待完成；请改为下期重点/未结跨期，或说明本期已结"
            )

    return gaps


def _apply_feishu_mirror_fields(
    tenant_id: str,
    report_id: str,
    *,
    sync_status: str,
    document_id: str | None,
    url: str | None,
) -> None:
    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE work_report_index
                SET feishu_sync_status=:st,
                    feishu_document_id=:fdid,
                    feishu_url=:furl,
                    updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t AND report_id=:r
                """
            ),
            {
                "st": sync_status,
                "fdid": (document_id or "").strip() or None,
                "furl": (url or "").strip() or None,
                "t": tenant_id,
                "r": report_id,
            },
        )


def _mirror_finalized_report_to_feishu(report: dict[str, Any]) -> dict[str, Any]:
    """仅定稿/已提交可镜像；返回 mirror_work_report_to_feishu 结果。"""
    from backend.services.feishu_sync import mirror_work_report_to_feishu

    return mirror_work_report_to_feishu(
        title=str(report.get("title") or "汇报"),
        body_md=str(report.get("body_md") or ""),
        document_id=str(report.get("feishu_document_id") or "").strip() or None,
    )


def finalize(tenant_id: str, username: str, report_id: str) -> dict[str, Any]:
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    rid = (report_id or "").strip()
    if not un:
        raise WorkReportError("username_required")
    report = get_report(tid, rid)
    if not report:
        raise WorkReportError("not_found", "汇报不存在")
    _require_owner(report, un)
    if report["status"] == "submitted":
        raise WorkReportError("already_submitted", "已提交不可再定稿")
    if report["status"] not in {"draft", "finalized"}:
        raise WorkReportError("invalid_status", f"当前状态不可定稿: {report['status']}")

    raw_body = str(report.get("body_md") or "")
    polished = polish_work_report_body(raw_body)
    if polished != raw_body:
        with get_db() as db:
            db.execute(
                text(
                    """
                    UPDATE work_report_index
                    SET body_md=:body, updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND report_id=:r
                    """
                ),
                {"body": polished, "t": tid, "r": rid},
            )
        report = get_report(tid, rid) or report

    qgaps = finalize_quality_gaps(
        period=str(report.get("period") or ""),
        body_md=str(report.get("body_md") or polished),
        report_kind=str(report.get("report_kind") or ""),
    )
    if qgaps:
        raise WorkReportError("quality_gate", "；".join(qgaps))

    from backend.services.work_report_folders import folder_id_for_report_kind

    try:
        fin_folder = folder_id_for_report_kind(tid, un, str(report.get("report_kind") or ""))
    except Exception:
        fin_folder = None
    body_final = str(report.get("body_md") or polished)
    did = _sync_body_to_kb(
        tid,
        un,
        title=report.get("title") or "汇报",
        body_md=body_final,
        doc_id=report.get("doc_id"),
        folder_id=fin_folder,
    )
    now = _now()
    prev_feishu_did = str(report.get("feishu_document_id") or "").strip() or None
    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE work_report_index
                SET status='finalized', doc_id=:did, finalized_at=:fa,
                    body_md=:body,
                    updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t AND report_id=:r
                """
            ),
            {
                "did": did or report.get("doc_id"),
                "fa": now,
                "body": body_final,
                "t": tid,
                "r": rid,
            },
        )

    # 1.2.4.b：KB 已成功后再镜像；失败不回滚定稿
    report_for_mirror = get_report(tid, rid) or {
        **report,
        "body_md": body_final,
        "title": report.get("title") or "汇报",
        "feishu_document_id": prev_feishu_did,
    }
    mirror = _mirror_finalized_report_to_feishu(report_for_mirror)
    sync_status = str(mirror.get("status") or "skipped")
    feishu_did = str(mirror.get("document_id") or "").strip() or prev_feishu_did
    feishu_url = str(mirror.get("url") or "").strip() or None
    _apply_feishu_mirror_fields(
        tid,
        rid,
        sync_status=sync_status,
        document_id=feishu_did,
        url=feishu_url,
    )

    out = get_report(tid, rid)
    _audit(
        tid,
        username=un,
        action="finalize",
        meta={
            "report_id": rid,
            "doc_id": did,
            "feishu_sync_status": sync_status,
            "feishu_document_id": feishu_did,
            "feishu_error": mirror.get("error"),
        },
    )
    assert out
    return out


def retry_feishu_sync(tenant_id: str, username: str, report_id: str) -> dict[str, Any]:
    """定稿/已提交后重试飞书镜像；草稿拒绝。"""
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    rid = (report_id or "").strip()
    if not un:
        raise WorkReportError("username_required")
    report = get_report(tid, rid)
    if not report:
        raise WorkReportError("not_found", "汇报不存在")
    _require_owner(report, un)
    st = str(report.get("status") or "")
    if st == "draft":
        raise WorkReportError("draft_not_synced", "草稿不同步飞书；请先定稿")
    if st not in {"finalized", "submitted"}:
        raise WorkReportError("invalid_status", f"当前状态不可重试飞书同步: {st}")

    mirror = _mirror_finalized_report_to_feishu(report)
    sync_status = str(mirror.get("status") or "skipped")
    feishu_did = (
        str(mirror.get("document_id") or "").strip()
        or str(report.get("feishu_document_id") or "").strip()
        or None
    )
    feishu_url = str(mirror.get("url") or "").strip() or None
    _apply_feishu_mirror_fields(
        tid,
        rid,
        sync_status=sync_status,
        document_id=feishu_did,
        url=feishu_url,
    )
    out = get_report(tid, rid)
    _audit(
        tid,
        username=un,
        action="feishu_retry",
        meta={
            "report_id": rid,
            "feishu_sync_status": sync_status,
            "feishu_document_id": feishu_did,
            "feishu_error": mirror.get("error"),
        },
    )
    assert out
    return out


def submit(tenant_id: str, username: str, report_id: str) -> dict[str, Any]:
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    rid = (report_id or "").strip()
    if not un:
        raise WorkReportError("username_required")
    report = get_report(tid, rid)
    if not report:
        raise WorkReportError("not_found", "汇报不存在")
    kind = report.get("report_kind") or ""
    if kind not in SUBMIT_REQUIRED_KINDS:
        raise WorkReportError("submit_not_applicable", "个人日/周/月报无需提交管理层")
    if report["status"] != "finalized":
        raise WorkReportError("not_finalized", "仅定稿后的部门周/月报可提交")
    if not _can_submit(un, report):
        raise WorkReportError("forbidden", "无提交权限（需书写人或同部门负责人）")

    did = str(report.get("doc_id") or "").strip()
    if did:
        kb_docs.merge_special_doc_acl(
            tid, did, {"allow_management": True, "allow_owner": True}
        )
        try:
            kb_docs.add_management_doc_share(did, un)
        except Exception:
            logger.debug("add_management_doc_share failed for %s", did, exc_info=True)

    now = _now()
    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE work_report_index
                SET status='submitted', submitted_at=:sa, submitted_by=:sb,
                    updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t AND report_id=:r
                """
            ),
            {"sa": now, "sb": un, "t": tid, "r": rid},
        )

    # 1.2.4.b：飞书镜像扩可见（best-effort；失败不回滚 submit）
    feishu_share: dict[str, Any] = {"skipped": True}
    feishu_did = str(report.get("feishu_document_id") or "").strip()
    if feishu_did:
        try:
            from backend.services.feishu_sync import (
                management_open_ids_from_settings,
                share_doc_with_open_ids,
            )

            open_ids = management_open_ids_from_settings()
            if open_ids:
                feishu_share = share_doc_with_open_ids(feishu_did, open_ids, perm="view")
            else:
                feishu_share = {
                    "ok": True,
                    "shared": 0,
                    "skipped": True,
                    "reason": "feishu_management_open_ids_empty",
                }
        except Exception as e:
            logger.warning("submit 飞书权限调整失败: %s", e, exc_info=True)
            feishu_share = {"ok": False, "error": str(e)[:300]}

    out = get_report(tid, rid)
    _audit(
        tid,
        username=un,
        action="submit",
        meta={
            "report_id": rid,
            "doc_id": did,
            "allow_management": True,
            "feishu_document_id": feishu_did or None,
            "feishu_share": feishu_share,
        },
    )
    assert out
    return out


def list_reports(
    tenant_id: str,
    username: str,
    *,
    report_kind: str | None = None,
    status: str | None = None,
    period: str | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    """书写人看本人；管理层另可读 status=submitted 的部门汇报。可按 period 精确过滤。"""
    ensure_work_report_index_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        return []
    lim = max(1, min(200, int(limit or 50)))
    kind = (report_kind or "").strip() or None
    st = (status or "").strip() or None
    per = (period or "").strip() or None
    user = get_user(un) or {}
    mgmt = is_management_role(user.get("roles") or [])

    clauses = ["tenant_id = :t"]
    params: dict[str, Any] = {"t": tid, "u": un, "lim": lim}
    if mgmt:
        clauses.append("(owner_username = :u OR status = 'submitted')")
    else:
        clauses.append("owner_username = :u")
    if kind:
        clauses.append("report_kind = :k")
        params["k"] = kind
    if st:
        clauses.append("status = :st")
        params["st"] = st
    if per:
        clauses.append("period = :p")
        params["p"] = per
    where = " AND ".join(clauses)
    with get_db() as db:
        rows = db.execute(
            text(
                f"""
                SELECT {_SELECT_COLS}
                FROM work_report_index
                WHERE {where}
                ORDER BY updated_at DESC
                LIMIT :lim
                """
            ),
            params,
        ).fetchall()
    items = [_row_to_dict(r) for r in rows]
    # 安全网：KB 已删但 index 残留时不进入「我的汇报」
    doc_ids = [str(x.get("doc_id") or "").strip() for x in items if str(x.get("doc_id") or "").strip()]
    alive = _existing_kb_doc_ids(tid, doc_ids) if doc_ids else set()
    out: list[dict[str, Any]] = []
    for x in items:
        did = str(x.get("doc_id") or "").strip()
        if did and did not in alive:
            continue
        out.append(x)
    return out


def public_card(report: dict[str, Any]) -> dict[str, Any]:
    """助手气泡结果卡字段（不含全文）。"""
    folder_id = str(report.get("folder_id") or "").strip() or None
    if not folder_id:
        try:
            from backend.services.work_report_folders import resolve_folder_id_for_report_kind
            from backend.services.user_acl_store import get_user

            owner = str(report.get("owner_username") or "").strip()
            kind = str(report.get("report_kind") or "").strip()
            if owner:
                folder_id = resolve_folder_id_for_report_kind(get_user(owner), owner, kind)
        except Exception:
            folder_id = None
    return {
        "report_id": report.get("report_id"),
        "doc_id": report.get("doc_id"),
        "folder_id": folder_id,
        "title": report.get("title"),
        "report_kind": report.get("report_kind"),
        "period": report.get("period"),
        "status": report.get("status"),
        "feishu_sync_status": report.get("feishu_sync_status"),
        "feishu_url": report.get("feishu_url"),
    }


# 标准四/五节 ## 为边界；尾部短定稿 CTA 不进节正文；误升的 ## 软主题不得截断本节
_SECTION_BOUNDARY = (
    r"(?=\n##\s*(?:本期进展|问题与风险|跨期/待办|备注|需协助)\s*(?:\n|$)|"
    r"\n+(?:请确认|确认无误|可点[「\"']?定稿|请回复[「\"']?定稿|请点界面[「\"']?定稿)|$)"
)
_SECTION_RE = {
    "progress": rf"##\s*本期进展\s*\n([\s\S]*?){_SECTION_BOUNDARY}",
    "risk": rf"##\s*问题与风险\s*\n([\s\S]*?){_SECTION_BOUNDARY}",
    "cross": rf"##\s*跨期/待办\s*\n([\s\S]*?){_SECTION_BOUNDARY}",
    "note": rf"##\s*备注\s*\n([\s\S]*?){_SECTION_BOUNDARY}",
    "asks": rf"##\s*需协助\s*\n([\s\S]*?){_SECTION_BOUNDARY}",
}


def _extract_section(body: str, key: str) -> str:
    import re

    pat = _SECTION_RE.get(key)
    if not pat:
        return ""
    m = re.search(pat, body or "")
    return (m.group(1) if m else "").strip()


def _section_is_open_cross(section: str) -> bool:
    s = (section or "").strip()
    if not s or s in {"（待补录）", "无", "无。", "-", "—"}:
        return False
    return True


def _shanghai_wall_clock(now: Optional[datetime] = None) -> datetime:
    """跨期提醒时间判断统一用 Asia/Shanghai 墙钟（naive now 视为上海本地）。"""
    try:
        from zoneinfo import ZoneInfo

        tz = ZoneInfo("Asia/Shanghai")
    except Exception:
        return now or _now()
    if now is None:
        return datetime.now(tz).replace(tzinfo=None)
    if now.tzinfo is None:
        return now
    return now.astimezone(tz).replace(tzinfo=None)


def _parse_iso_week_period(period: str) -> tuple[int, int] | None:
    m = re.match(r"^(\d{4})-W(\d{1,2})$", (period or "").strip(), re.I)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def is_cross_period_hint_eligible(
    report_kind: str,
    period: str,
    *,
    now: Optional[datetime] = None,
) -> bool:
    """仅当「当前时间所属周期」已晚于该稿 period 时，才用其跨期/待办做提醒。

    - personal_daily：period 日期 < 上海今日
    - personal_weekly / dept_weekly：上海当前 ISO 周 > 稿 ISO 周（周尚未结束不提醒）
    - personal_monthly / dept_monthly：当前 YYYY-MM > 稿 period
    """
    kind = (report_kind or "").strip()
    per = (period or "").strip()
    if not per:
        return False
    wall = _shanghai_wall_clock(now)

    if kind in {"personal_weekly", "dept_weekly"} or (
        not kind and _parse_iso_week_period(per)
    ):
        parsed = _parse_iso_week_period(per)
        if not parsed:
            return False
        cur = wall.isocalendar()
        return (int(cur[0]), int(cur[1])) > parsed

    if kind in {"personal_monthly", "dept_monthly"} or (
        not kind and re.match(r"^\d{4}-\d{2}$", per)
    ):
        if not re.match(r"^\d{4}-\d{2}$", per):
            return False
        current_month = f"{wall.year:04d}-{wall.month:02d}"
        return per < current_month

    if kind == "personal_daily" or (not kind and re.match(r"^\d{4}-\d{2}-\d{2}$", per)):
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", per):
            return False
        today = f"{wall.year:04d}-{wall.month:02d}-{wall.day:02d}"
        return per < today

    # 未知 kind：按 period 形态兜底；仍无法识别则不提醒（避免误 nag）
    if _parse_iso_week_period(per):
        return is_cross_period_hint_eligible("personal_weekly", per, now=wall)
    if re.match(r"^\d{4}-\d{2}-\d{2}$", per):
        return is_cross_period_hint_eligible("personal_daily", per, now=wall)
    if re.match(r"^\d{4}-\d{2}$", per):
        return is_cross_period_hint_eligible("personal_monthly", per, now=wall)
    return False


def list_open_cross_period_hints(
    tenant_id: str,
    username: str,
    *,
    limit: int = 5,
    now: Optional[datetime] = None,
) -> list[dict[str, str]]:
    """从本人未提交稿中抽出未结「跨期/待办」线索（供助理 B 追问 / 线索条）。

    仅纳入「周期已结束」的稿：周/月须当前周期晚于稿 period；日报须 period < 今日。
    """
    items = list_reports(tenant_id, username, limit=80)
    hints: list[dict[str, str]] = []
    seen_snippets: set[str] = set()
    for r in items:
        if (r.get("status") or "").strip() == "submitted":
            continue
        kind = str(r.get("report_kind") or "")
        period = str(r.get("period") or "")
        if not is_cross_period_hint_eligible(kind, period, now=now):
            continue
        section = _extract_section(str(r.get("body_md") or ""), "cross")
        if not _section_is_open_cross(section):
            continue
        # 防截断：整节保留给 Hermes 作跨期提醒素材（仅做空白折叠；上限防极端超长）
        snippet = " ".join(section.split())
        if len(snippet) > 2000:
            snippet = snippet[:2000]
        dedupe_key = re.sub(r"\s+", "", snippet)[:48]
        if dedupe_key and dedupe_key in seen_snippets:
            continue
        if dedupe_key:
            seen_snippets.add(dedupe_key)
        label = " · ".join(
            x for x in [period.strip(), (r.get("title") or "").strip()] if x
        ) or "未命名稿"
        hints.append(
            {
                "report_id": str(r.get("report_id") or ""),
                "period": period,
                "title": str(r.get("title") or ""),
                "label": label,
                "snippet": snippet,
            }
        )
        if len(hints) >= max(1, min(20, int(limit or 5))):
            break
    return hints


def _iso_week_period(dt: Optional[datetime] = None) -> str:
    d = dt or _now()
    iso = d.isocalendar()
    return f"{iso[0]}-W{iso[1]:02d}"


def _month_period(dt: Optional[datetime] = None) -> str:
    d = dt or _now()
    return f"{d.year:04d}-{d.month:02d}"


def format_period_zh(period: str) -> str:
    """内部 period → 中文展示：YYYY-Www→年×月第×周；日/月同理。无法解析则原样返回。"""
    import re
    from datetime import date

    raw = (period or "").strip()
    if not raw:
        return ""
    wm = re.match(r"^(\d{4})-W(\d{1,2})$", raw, re.I)
    if wm:
        try:
            monday = date.fromisocalendar(int(wm.group(1)), int(wm.group(2)), 1)
        except Exception:
            return raw
        wom = (monday.day - 1) // 7 + 1
        return f"{monday.year}年{monday.month}月第{wom}周"
    dm = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", raw)
    if dm:
        y, m, d = int(dm.group(1)), int(dm.group(2)), int(dm.group(3))
        return f"{y}年{m}月{d}日"
    mm = re.match(r"^(\d{4})-(\d{2})$", raw)
    if mm:
        y, m = int(mm.group(1)), int(mm.group(2))
        return f"{y}年{m}月"
    return raw


def default_display_title(
    report_kind: str,
    period: str,
    *,
    department_id: str | None = None,
) -> str:
    """汇报草稿默认展示标题（中文周期；内部 period 仍用 ISO）。"""
    kind = (report_kind or "").strip()
    zh = format_period_zh(period)
    if kind == "personal_daily":
        return f"个人日报 · {zh}" if zh else "个人日报"
    if kind == "personal_weekly":
        return f"个人周报 · {zh}" if zh else "个人周报"
    if kind == "personal_monthly":
        return f"个人月报 · {zh}" if zh else "个人月报"
    if kind == "dept_weekly":
        dept = (department_id or "").strip() or "部门"
        return f"{dept}周报 · {zh}" if zh else f"{dept}周报"
    if kind == "dept_monthly":
        dept = (department_id or "").strip() or "部门"
        return f"{dept}月报 · {zh}" if zh else f"{dept}月报"
    return f"{kind} · {zh}".strip(" ·") if zh else (kind or "汇报")


def sanitize_display_title(
    title: str,
    report_kind: str,
    period: str,
    *,
    department_id: str | None = None,
) -> str:
    """洗掉 ISO 周次 / 「部门周报2026-W46草稿」类脏标题，回落中文默认展示名。"""
    import re

    t = (title or "").strip()
    fallback = default_display_title(
        report_kind, period, department_id=department_id
    )
    if not t:
        return fallback
    # 中文邻接时 \b 不可靠（如 W46周报），直接匹配 ISO/脏周次
    if re.search(r"\d{4}-W\d{1,2}|W\d{1,2}", t, flags=re.I):
        return fallback
    if re.search(
        r"(?:个人|部门)?[日周月]报\s*\d{4}(?:-W?\d{1,2})?(?:\s*草稿)?",
        t,
        flags=re.I,
    ) and ("草稿" in t or re.search(r"\d{4}-W\d{1,2}", t, flags=re.I)):
        return fallback
    if re.fullmatch(
        r"(?:个人|部门)?[日周月]报\d{4}(?:-W?\d{1,2})?草稿",
        t,
        flags=re.I,
    ):
        return fallback
    return t


def _date_in_iso_week(period_date: str, week_label: str) -> bool:
    """period_date=YYYY-MM-DD 是否落在 week_label=YYYY-Www。"""
    import re
    from datetime import date

    m = re.match(r"^(\d{4})-W(\d{1,2})$", (week_label or "").strip(), re.I)
    dm = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", (period_date or "").strip())
    if not m or not dm:
        return False
    try:
        y, w = int(m.group(1)), int(m.group(2))
        d = date(int(dm.group(1)), int(dm.group(2)), int(dm.group(3)))
        iso = d.isocalendar()
        return iso[0] == y and iso[1] == w
    except Exception:
        return False


def _week_overlaps_month(week_label: str, month_label: str) -> bool:
    """ISO 周 YYYY-Www 是否与日历月 YYYY-MM 有重叠（任一天落在该月）。"""
    import re
    from datetime import date, timedelta

    wm = re.match(r"^(\d{4})-W(\d{1,2})$", (week_label or "").strip(), re.I)
    mm = re.match(r"^(\d{4})-(\d{2})$", (month_label or "").strip())
    if not wm or not mm:
        return False
    try:
        y, w = int(wm.group(1)), int(wm.group(2))
        my, mo = int(mm.group(1)), int(mm.group(2))
        # ISO week: Monday of week (fromisoformat supports YYYY-Www-D)
        monday = date.fromisocalendar(y, w, 1)
        for i in range(7):
            d = monday + timedelta(days=i)
            if d.year == my and d.month == mo:
                return True
        return False
    except Exception:
        return False


def _compose_sections(blocks: list[tuple[str, str]]) -> str:
    """blocks: (source_label, body_md) → 标准四段聚合。"""
    progress_parts: list[str] = []
    risk_parts: list[str] = []
    cross_parts: list[str] = []
    note_parts: list[str] = []
    for label, body in blocks:
        p = _extract_section(body, "progress")
        r = _extract_section(body, "risk")
        c = _extract_section(body, "cross")
        n = _extract_section(body, "note")
        if p and p not in {"（待补录）"}:
            progress_parts.append(f"### {label}\n{p}")
        if r and r not in {"（待补录）", "无", "无。"}:
            risk_parts.append(f"### {label}\n{r}")
        if c and _section_is_open_cross(c):
            cross_parts.append(f"### {label}\n{c}")
        if n and n not in {"（待补录）", "无", "无。"}:
            note_parts.append(f"### {label}\n{n}")
    return "\n".join(
        [
            "## 本期进展",
            "\n\n".join(progress_parts) if progress_parts else "（待补录）",
            "",
            "## 问题与风险",
            "\n\n".join(risk_parts) if risk_parts else "（待补录）",
            "",
            "## 跨期/待办",
            "\n\n".join(cross_parts) if cross_parts else "（待补录）",
            "",
            "## 备注",
            "\n\n".join(note_parts) if note_parts else "（待补录）",
            "",
        ]
    )


def _owner_from_synth_block_label(label: str) -> tuple[str, str]:
    """合成块标签「username · period · title」→ (username, display)。无独立 display 时用 username。"""
    raw = (label or "").strip()
    if not raw:
        return "", ""
    username = raw.split("·", 1)[0].strip()
    if not username or " " in username and "·" not in raw:
        # 兜底：首段空白切分
        username = raw.split()[0].strip() if raw.split() else ""
    display = username
    return username, display


def collect_open_cross_checklist(
    blocks: list[tuple[str, str]],
    *,
    limit: int = 24,
) -> list[dict[str, str]]:
    """从合成种子块抽出跨期未结要点（lead+成员），带来源 username/display，供 Hermes 硬合并。"""
    import re

    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for label, body in blocks:
        username, display = _owner_from_synth_block_label(label)
        c = _extract_section(body, "cross")
        if not _section_is_open_cross(c):
            continue
        for ln in (c or "").splitlines():
            raw = (ln or "").strip()
            if not raw or raw.startswith("#"):
                continue
            if _is_synth_source_noise_line(raw) or _is_meta_discourse_line(raw):
                continue
            item = re.sub(r"^[-*•]\s+", "", raw).strip()
            item = re.sub(r"^\d+[.)、]\s*", "", item).strip()
            if not item or item in {"（待补录）", "无", "无。", "-", "—"}:
                continue
            if _is_explicit_none(item):
                continue
            key = re.sub(r"\s+", "", item)
            if key in seen:
                continue
            seen.add(key)
            row: dict[str, str] = {"item": item}
            if username:
                row["username"] = username
                row["display"] = display or username
            out.append(row)
            if len(out) >= max(1, min(40, int(limit or 24))):
                return out
    return out


def synthesize_personal_weekly_from_dailies(
    tenant_id: str,
    username: str,
    *,
    period: str | None = None,
) -> dict[str, Any]:
    """聚合本人本周已定稿日报 → 个人周报草稿。"""
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        raise WorkReportError("username_required")
    week = (period or "").strip() or _iso_week_period()
    dailies = list_reports(tid, un, report_kind="personal_daily", status="finalized", limit=100)
    matched = [
        r
        for r in dailies
        if _date_in_iso_week(str(r.get("period") or ""), week)
        or str(r.get("period") or "").strip() == week
    ]
    # 若严格周匹配为空，兜底：取最近若干已定稿日报（仍标明来源）
    fallback = False
    if not matched:
        matched = dailies[:7]
        fallback = bool(matched)

    blocks = [
        (
            f"{(r.get('period') or '').strip() or '日报'} · {(r.get('title') or '').strip() or r.get('report_id')}",
            str(r.get("body_md") or ""),
        )
        for r in matched
    ]
    seed_body = _compose_sections(blocks) if blocks else _compose_sections([])
    # KB/draft 落库前先 polish：禁止 ### 来源小标题 / 个人日报日期堆砌进用户可见草稿
    body = polish_work_report_body(seed_body)
    title = default_display_title("personal_weekly", week)
    draft = save_draft(
        tid,
        un,
        report_kind="personal_weekly",
        period=week,
        title=title,
        body_md=body,
    )
    return {
        "report": draft,
        "card": public_card(draft),
        "seed_body_md": seed_body,
        "source_count": len(matched),
        "source_report_ids": [str(r.get("report_id") or "") for r in matched],
        "empty": len(matched) == 0,
        "fallback": fallback,
        "message": (
            "未找到本周已定稿日报，已生成空骨架周报草稿，请补录。"
            if not matched
            else (
                f"已用最近 {len(matched)} 篇已定稿日报汇总为周报初稿（未严格匹配 {week}）。"
                if fallback
                else f"已从 {len(matched)} 篇本周已定稿日报生成周报初稿。"
            )
        ),
    }


def synthesize_personal_monthly_from_weeklies(
    tenant_id: str,
    username: str,
    *,
    period: str | None = None,
) -> dict[str, Any]:
    """聚合本人本月已定稿个人周报 → 个人月报草稿（种子；Hermes 再润色）。"""
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        raise WorkReportError("username_required")
    month = (period or "").strip() or _month_period()
    if not _period_format_ok("personal_monthly", month):
        raise WorkReportError(
            "invalid_period",
            f"个人月报周期须为 YYYY-MM，收到：{month}",
        )
    weeklies = list_reports(
        tid, un, report_kind="personal_weekly", status="finalized", limit=100
    )
    matched = [
        r
        for r in weeklies
        if _week_overlaps_month(str(r.get("period") or ""), month)
        or str(r.get("period") or "").strip() == month
    ]
    fallback = False
    if not matched:
        matched = weeklies[:5]
        fallback = bool(matched)

    blocks = [
        (
            f"{(r.get('period') or '').strip() or '周报'} · {(r.get('title') or '').strip() or r.get('report_id')}",
            str(r.get("body_md") or ""),
        )
        for r in matched
    ]
    seed_body = _compose_sections(blocks) if blocks else _compose_sections([])
    body = polish_work_report_body(seed_body)
    title = default_display_title("personal_monthly", month)
    draft = save_draft(
        tid,
        un,
        report_kind="personal_monthly",
        period=month,
        title=title,
        body_md=body,
    )
    return {
        "report": draft,
        "card": public_card(draft),
        "seed_body_md": seed_body,
        "source_count": len(matched),
        "source_report_ids": [str(r.get("report_id") or "") for r in matched],
        "empty": len(matched) == 0,
        "fallback": fallback,
        "message": (
            "未找到本月已定稿周报，已生成空骨架月报草稿，请补录。"
            if not matched
            else (
                f"已用最近 {len(matched)} 篇已定稿周报汇总为月报初稿（未严格匹配 {month}）。"
                if fallback
                else f"已从 {len(matched)} 篇本月已定稿周报生成月报初稿。"
            )
        ),
    }


def _department_usernames(department_id: str) -> list[str]:
    dept = (department_id or "").strip()
    if not dept:
        return []
    return [
        str(u.get("username") or "")
        for u in list_users()
        if str(u.get("department") or "").strip() == dept and u.get("is_active", True)
    ]


def _can_aggregate_dept(username: str, department_id: str) -> bool:
    un = (username or "").strip()
    user = get_user(un) or {}
    roles = user.get("roles") or []
    if is_management_role(roles) or any(str(r).strip().lower() == "admin" for r in roles):
        return True
    if bool(user.get("is_department_lead")):
        return str(user.get("department") or "").strip() == (department_id or "").strip()
    return False


def _list_finalized_for_owners(
    tenant_id: str,
    *,
    owners: list[str],
    report_kind: str,
    period: str | None = None,
    limit: int = 80,
) -> list[dict[str, Any]]:
    tid = (tenant_id or "").strip() or "tenant1"
    ensure_work_report_index_table()
    if not owners:
        return []
    lim = max(1, min(200, int(limit or 80)))
    # 逐 owner 查询，避免 SQL IN 绑定差异
    out: list[dict[str, Any]] = []
    for owner in owners:
        ow = (owner or "").strip()
        if not ow:
            continue
        clauses = [
            "tenant_id = :t",
            "owner_username = :u",
            "status = 'finalized'",
            "report_kind = :k",
        ]
        params: dict[str, Any] = {"t": tid, "u": ow, "k": report_kind, "lim": lim}
        if period:
            clauses.append("period = :p")
            params["p"] = period
        where = " AND ".join(clauses)
        with get_db() as db:
            rows = db.execute(
                text(
                    f"""
                    SELECT {_SELECT_COLS}
                    FROM work_report_index
                    WHERE {where}
                    ORDER BY updated_at DESC
                    LIMIT :lim
                    """
                ),
                params,
            ).fetchall()
        out.extend(_row_to_dict(r) for r in rows)
    out.sort(key=lambda x: str(x.get("updated_at") or ""), reverse=True)
    return out[:lim]


def _gather_dept_weekly_source_blocks(
    tenant_id: str,
    username: str,
    *,
    period: str | None = None,
    department_id: str | None = None,
) -> dict[str, Any]:
    """同周期 lead+成员已定稿素材 → blocks/sources（供合成种子或仅重建跨期清单）。"""
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        raise WorkReportError("username_required")
    user = get_user(un) or {}
    dept = (department_id or "").strip() or str(user.get("department") or "").strip()
    if not dept:
        raise WorkReportError("department_required", "无法确定部门，无法汇总部门周报")
    if not _can_aggregate_dept(un, dept):
        raise WorkReportError("forbidden", "仅同部门负责人或管理层可生成部门周报初稿")

    week = (period or "").strip() or _iso_week_period()
    members = _department_usernames(dept)
    weeklies = _list_finalized_for_owners(
        tid, owners=members, report_kind="personal_weekly", period=week, limit=50
    )

    def _week_dailies(owners: list[str], *, limit: int = 100) -> list[dict[str, Any]]:
        dailies_all = _list_finalized_for_owners(
            tid, owners=owners, report_kind="personal_daily", period=None, limit=limit
        )
        return [
            r
            for r in dailies_all
            if _date_in_iso_week(str(r.get("period") or ""), week)
            or str(r.get("period") or "").strip() == week
        ]

    def _owner_of(r: dict[str, Any]) -> str:
        return str(r.get("owner_username") or "").strip()

    # 产品：以负责人周报为主线，再合并成员同主题；负责人本周日报作补充素材
    lead_dailies = _week_dailies([un], limit=40)
    lead_weeklies = [r for r in weeklies if _owner_of(r) == un]
    member_weeklies = [r for r in weeklies if _owner_of(r) != un]
    if weeklies or lead_dailies:
        ordered = [*lead_weeklies, *lead_dailies, *member_weeklies]
        seen: set[str] = set()
        sources: list[dict[str, Any]] = []
        for r in ordered:
            rid = str(r.get("report_id") or "")
            if rid and rid in seen:
                continue
            if rid:
                seen.add(rid)
            sources.append(r)
        if lead_weeklies and member_weeklies and lead_dailies:
            source_kind = "lead_weekly+member_weekly+lead_daily"
        elif lead_weeklies and member_weeklies:
            source_kind = "lead_weekly+member_weekly"
        elif lead_dailies and (lead_weeklies or member_weeklies):
            source_kind = "personal_weekly+lead_daily"
        elif weeklies:
            source_kind = "personal_weekly"
        else:
            source_kind = "lead_daily"
    else:
        # 兜底：成员（含负责人）本周已定稿日报；仍 lead 优先
        member_dailies = _week_dailies(members, limit=100)
        lead_only = [r for r in member_dailies if _owner_of(r) == un]
        others = [r for r in member_dailies if _owner_of(r) != un]
        sources = [*lead_only, *others]
        source_kind = "personal_daily"

    blocks = [
        (
            f"{(r.get('owner_username') or '').strip()} · {(r.get('period') or '').strip()} · "
            f"{(r.get('title') or '').strip() or r.get('report_id')}",
            str(r.get("body_md") or ""),
        )
        for r in sources
    ]
    return {
        "tenant_id": tid,
        "username": un,
        "department_id": dept,
        "period": week,
        "members": members,
        "sources": sources,
        "source_kind": source_kind,
        "blocks": blocks,
    }


def rebuild_dept_weekly_open_cross_checklist(
    tenant_id: str,
    username: str,
    *,
    period: str | None = None,
    department_id: str | None = None,
) -> dict[str, Any]:
    """从同周期 lead+成员已定稿素材重建跨期硬清单（带真实 username/display）；不改写已有草稿。"""
    gathered = _gather_dept_weekly_source_blocks(
        tenant_id,
        username,
        period=period,
        department_id=department_id,
    )
    blocks = list(gathered.get("blocks") or [])
    checklist = collect_open_cross_checklist(blocks)
    return {
        "period": gathered.get("period"),
        "department_id": gathered.get("department_id"),
        "source_count": len(list(gathered.get("sources") or [])),
        "source_kind": gathered.get("source_kind"),
        "member_count": len(list(gathered.get("members") or [])),
        "open_cross_checklist": checklist,
    }


def synthesize_dept_weekly_from_members(
    tenant_id: str,
    username: str,
    *,
    period: str | None = None,
    department_id: str | None = None,
) -> dict[str, Any]:
    """负责人：聚合 lead 周报主线 + 成员已定稿素材 → 部门周报种子；落库稿先 polish/轻量过滤。

    种子（seed_body_md）可保留按人来源标签供 Hermes 重组；落库 draft/KB 终态禁止按人分块与日报碎屑。
    """
    gathered = _gather_dept_weekly_source_blocks(
        tenant_id,
        username,
        period=period,
        department_id=department_id,
    )
    tid = str(gathered["tenant_id"])
    un = str(gathered["username"])
    dept = str(gathered["department_id"])
    week = str(gathered["period"])
    sources = list(gathered.get("sources") or [])
    source_kind = str(gathered.get("source_kind") or "")
    members = list(gathered.get("members") or [])
    blocks = list(gathered.get("blocks") or [])
    seed_body = _compose_sections(blocks) if blocks else _compose_sections([])
    open_cross_checklist = collect_open_cross_checklist(blocks)
    # 落库前 polish：禁止 ### 按人标签 / 日报碎屑进 draft/KB；软主题可降为 **主题**；再轻量下沉基础财务琐事
    polished = polish_work_report_body(seed_body)
    filtered = filter_basic_finance_ops_body(polished)
    body = str(filtered.get("after_body_md") or polished)
    title = default_display_title("dept_weekly", week, department_id=dept)
    draft = save_draft(
        tid,
        un,
        report_kind="dept_weekly",
        period=week,
        title=title,
        body_md=body,
        department_id=dept,
    )
    empty = len(sources) == 0
    kind_label = {
        "personal_weekly": "成员个人周报",
        "lead_weekly+member_weekly": "负责人周报+成员周报",
        "lead_weekly+member_weekly+lead_daily": "负责人周报+成员周报+负责人日报",
        "personal_weekly+lead_daily": "成员个人周报+负责人日报",
        "lead_daily": "负责人日报",
        "personal_daily": "成员日报",
    }.get(source_kind, source_kind)
    return {
        "report": draft,
        "card": public_card(draft),
        "seed_body_md": seed_body,
        "source_count": len(sources),
        "source_kind": source_kind,
        "source_report_ids": [str(r.get("report_id") or "") for r in sources],
        "member_count": len(members),
        "open_cross_checklist": open_cross_checklist,
        "empty": empty,
        "basic_filtered_count": int(filtered.get("removed_count") or 0),
        "message": (
            f"部门「{dept}」暂无成员本周已定稿个人周报/日报，已生成空骨架初稿，请补录后定稿。"
            if empty
            else f"已基于 {len(sources)} 份已定稿（{kind_label}）生成部门周报初稿（负责人主线；待 Hermes 润色）。"
        ),
    }


# 部门周报：财务日常基础事项（可过滤下沉；异常/专项等 KEEP 覆盖）
_BASIC_FINANCE_OPS_RES = [
    re.compile(p)
    for p in (
        r"银行收[付款]",
        r"日常凭证",
        r"(制单|过账|录入凭证)",
        r"日常(银行)?对账",
        r"(打印|装订)凭证",
        r"常规收付款",
        r"日常收[付款]",
        r"凭证打印",
        r"网银.*(支付|付款|回单)",
        r"日常流水",
    )
]
_BASIC_FINANCE_KEEP_RES = [
    re.compile(p)
    for p in (
        r"(异常|风险|审计|内控|整改|差异|重大|专项|制度|流程优化|系统上线|口径|对表|汇报|闭环)",
    )
]


def _line_is_basic_finance_op(line: str) -> bool:
    """单行是否像「过基础、无决策价值」的财务日常操作。"""
    raw = (line or "").rstrip()
    if not raw.strip():
        return False
    # 保留节标题 / 来源小标题
    if raw.lstrip().startswith("#"):
        return False
    t = raw.strip()
    t = re.sub(r"^[-*•]\s+", "", t).strip()
    t = re.sub(r"^\d+[.)、]\s*", "", t).strip()
    if not t or t in {"（待补录）", "无", "无。", "-", "—"}:
        return False
    if any(k.search(t) for k in _BASIC_FINANCE_KEEP_RES):
        return False
    return any(p.search(t) for p in _BASIC_FINANCE_OPS_RES)


def filter_basic_finance_ops_body(body_md: str) -> dict[str, Any]:
    """
    过滤/下沉部门周报中过基础的财务日常事项（银行收付、日常凭证等）。

    返回 before/after 对照 + removed_items，不改库；由 UI/API 决定是否 adopt。
    """
    before = body_md if isinstance(body_md, str) else str(body_md or "")
    removed: list[str] = []
    kept_lines: list[str] = []
    pending_h3: str | None = None

    def _flush_orphan_h3() -> None:
        nonlocal pending_h3
        # 小节下若无可保留行，丢弃 ### 标题
        pending_h3 = None

    for line in before.splitlines():
        stripped = line.strip()
        if stripped.startswith("### "):
            _flush_orphan_h3()
            pending_h3 = line
            continue
        if stripped.startswith("## "):
            _flush_orphan_h3()
            kept_lines.append(line)
            continue
        if _line_is_basic_finance_op(line):
            item = re.sub(r"^[-*•]\s+", "", stripped).strip()
            if item:
                removed.append(item)
            continue
        if pending_h3 is not None:
            kept_lines.append(pending_h3)
            pending_h3 = None
        kept_lines.append(line)
    _flush_orphan_h3()

    after = "\n".join(kept_lines).rstrip() + ("\n" if kept_lines else "")
    # 过滤对照仅走 message / removed_items / before-after modal；禁止写入备注或正文节

    return {
        "before_body_md": before,
        "after_body_md": after,
        "removed_items": removed,
        "removed_count": len(removed),
        "kept_hint": "已下沉过基础财务日常事项；异常/专项/口径类保留。",
        "message": (
            f"已过滤 {len(removed)} 条基础事项（银行收付/日常凭证等）。对照见侧栏，勿写入备注。"
            if removed
            else "未发现可下沉的基础事项，正文保持不变。"
        ),
    }
 
