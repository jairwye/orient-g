"""汇报 / KB / 飞书镜像 ephemeral 测试产出清理（pytest 共用）。

约定：
- 合成临时户：见 `backend.services.ephemeral_test_accounts`
  （`wr_*` / `finance_seed_*` / `finance_test_*` / `kb_incr_*` / `_e2e_` / `_pytest` / 标准户_后缀）
- 合规保留账号（docs/test-accounts.md）永不删除用户本体；但其名下**冒烟/E2E 标题**稿可清
- 不得污染生产部门公共库（如 `c_finance_public_1`）；**测完必清**（module/`finally`/浏览器 E2E teardown）
- 禁止删除共享部门夹（`f_wr_period_dept_*`）与受保护业务账号资产（非冒烟稿）
- 部门夹测完必须 `purge_ephemeral_docs_in_shared_dept_period_folders` + `strip_ephemeral_from_production_public`
- 飞书：`purge_feishu_mirror_folder_junk` 清 `FEISHU_DOC_FOLDER_TOKEN` 孤儿/fixture；
  pytest 默认禁用真镜像（`backend/tests/conftest.py`）；删汇报 best-effort 删飞书文档
"""

from __future__ import annotations

import os
import re
from typing import Iterable

from sqlalchemy import bindparam, text

from backend.database import get_db
from backend.services.ephemeral_test_accounts import (
    EPHEMERAL_USERNAME_PREFIXES,
    PROTECTED_TEST_USERNAMES,
    is_ephemeral_test_username,
)
from backend.services.kb_folders import delete_folder, get_folder, set_folder_collections
from backend.services.knowledge_acl import load_fixtures
from backend.services.user_acl_store import delete_user
from backend.services.work_report_folders import PRODUCTION_DEPT_PUBLIC_COLLECTIONS

# 标准户上仍可硬删的测试标题（浏览器/HTTP 冒烟残留）
SMOKE_TITLE_RE = re.compile(
    r"(E2E|e2e|冒烟|ephemeral|leftover|测试残留|smoke|fin_pro01_lead_e2e|"
    r"Feishu\s*mirror|mirror\s*finalize|pytest)",
    re.I,
)

# pytest / 矩阵 fixture 短标题：无期次、易堆在飞书镜像夹
_PYTEST_FEISHU_JUNK_TITLES = frozenset(
    {
        "成员周报",
        "负责人周报",
        "负责人日报",
        "含噪声周报",
        "周二日报",
        "周一日报",
        "十月月报",
        "财务部周报",  # 无「· 期次」的 fixture；带期次正式稿另判
        "今日日报",
        "缺节日报",
        "草稿不同步",
        "失败可重试",
        "飞书镜像日报",
    }
)
_FIN_PRO_PERSONAL_WEEKLY_RE = re.compile(
    r"^fin_pro01_(member\d+|lead\d+)个人周报$",
    re.I,
)

# 人工测 seed：每人日/周各留最新一份时的目标账号
SEED_MEMBER_USERNAMES: tuple[str, ...] = (
    "fin_pro01_member01",
    "fin_pro01_member02",
    "fin_pro01_member03",
)

# 兼容旧导入名
PROTECTED_USERNAMES: frozenset[str] = PROTECTED_TEST_USERNAMES
EPHEMERAL_WR_PREFIXES: tuple[str, ...] = EPHEMERAL_USERNAME_PREFIXES


def tenant_id() -> str:
    return (load_fixtures().get("tenant_id") or "tenant1").strip() or "tenant1"


def is_ephemeral_wr_username(username: str) -> bool:
    return is_ephemeral_test_username(username)


def _is_shared_dept_period_folder(folder_id: str) -> bool:
    return str(folder_id or "").startswith("f_wr_period_dept_")


def _is_ephemeral_private_collection(collection_id: str) -> bool:
    c = str(collection_id or "").strip()
    if not c:
        return False
    if c.startswith("c_private_dyn_wr_") or c.startswith("c_private_dyn_finance_test"):
        return True
    if c.startswith("c_private_dyn_"):
        rest = c[len("c_private_dyn_") :]
        if is_ephemeral_wr_username(rest):
            return True
    return False


def is_smoke_work_report_title(title: str) -> bool:
    return bool(SMOKE_TITLE_RE.search(str(title or "")))


def is_feishu_folder_junk_title(title: str) -> bool:
    """飞书镜像夹内可清的测试/fixture 标题（正式带期次标题返回 False）。"""
    t = str(title or "").strip()
    if not t:
        return False
    if is_smoke_work_report_title(t):
        return True
    if t in _PYTEST_FEISHU_JUNK_TITLES:
        return True
    if _FIN_PRO_PERSONAL_WEEKLY_RE.match(t):
        return True
    return False


def select_feishu_folder_purge_targets(
    *,
    folder_files: list[dict],
    keep_document_ids: set[str] | frozenset[str],
) -> tuple[list[dict], list[dict]]:
    """按 keep 集合拆分：不在 keep 内的一律进 purge（含 draft 外链与孤儿）。"""
    keep = {str(x).strip() for x in (keep_document_ids or set()) if str(x).strip()}
    purge: list[dict] = []
    retained: list[dict] = []
    for raw in folder_files or []:
        if not isinstance(raw, dict):
            continue
        tok = str(raw.get("token") or "").strip()
        if not tok:
            continue
        entry = {
            "name": str(raw.get("name") or ""),
            "token": tok,
            "type": str(raw.get("type") or ""),
            "created_time": raw.get("created_time"),
            "modified_time": raw.get("modified_time"),
        }
        if tok in keep:
            retained.append(entry)
        else:
            purge.append(entry)
    return purge, retained


def keep_feishu_document_ids_from_index(*, tid: str | None = None) -> set[str]:
    """index 中仍挂着的 feishu_document_id 应保留（含改稿回 draft，供再定稿 upsert）。

    冒烟 / fixture 短标题除外（连同其飞书文件一并清）。
    """
    from backend.services.work_report_orchestrator import ensure_work_report_index_table

    t = (tid or tenant_id()).strip() or "tenant1"
    ensure_work_report_index_table()
    keep: set[str] = set()
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT feishu_document_id, title
                FROM work_report_index
                WHERE tenant_id=:t
                  AND feishu_document_id IS NOT NULL
                  AND feishu_document_id <> ''
                """
            ),
            {"t": t},
        ).fetchall()
    for fdid, title in rows:
        did = str(fdid or "").strip()
        if not did:
            continue
        ttl = str(title or "")
        if is_smoke_work_report_title(ttl) or is_feishu_folder_junk_title(ttl):
            continue
        keep.add(did)
    return keep


def clear_anomalous_draft_feishu_fields(*, tid: str | None = None) -> int:
    """草稿不得展示飞书外链：仅清 feishu_url / sync；保留 document_id 供再定稿 upsert。"""
    from backend.services.work_report_orchestrator import ensure_work_report_index_table

    t = (tid or tenant_id()).strip() or "tenant1"
    ensure_work_report_index_table()
    with get_db() as db:
        res = db.execute(
            text(
                """
                UPDATE work_report_index
                SET feishu_url=NULL,
                    feishu_sync_status=NULL,
                    updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t
                  AND status='draft'
                  AND (
                    (feishu_url IS NOT NULL AND feishu_url <> '')
                    OR (feishu_sync_status IS NOT NULL AND feishu_sync_status <> '')
                  )
                """
            ),
            {"t": t},
        )
        try:
            return int(res.rowcount or 0)
        except Exception:
            return 0


def purge_feishu_mirror_folder_junk(
    *,
    tid: str | None = None,
    dry_run: bool = False,
) -> dict[str, int | list]:
    """清扫 FEISHU_DOC_FOLDER_TOKEN 夹内非 keep 文档；并修正 draft 异常外链。

    keep = index 中 finalized/submitted 且非冒烟/fixture 标题的 feishu_document_id。
    """
    from backend.services.feishu_sync import (
        delete_doc_from_feishu,
        list_feishu_folder_files,
    )

    t = (tid or tenant_id()).strip() or "tenant1"
    stats: dict[str, int | list] = {
        "listed": 0,
        "kept": 0,
        "deleted": 0,
        "failed": 0,
        "draft_fields_cleared": 0,
        "deleted_names": [],
        "kept_names": [],
        "dry_run": 1 if dry_run else 0,
    }
    keep = keep_feishu_document_ids_from_index(tid=t)
    try:
        files = list_feishu_folder_files()
    except Exception:
        files = []
    stats["listed"] = len(files)
    purge, retained = select_feishu_folder_purge_targets(
        folder_files=files, keep_document_ids=keep
    )
    stats["kept"] = len(retained)
    stats["kept_names"] = [f"{x.get('name')}|{x.get('token')}" for x in retained]
    if not dry_run:
        stats["draft_fields_cleared"] = clear_anomalous_draft_feishu_fields(tid=t)
    deleted_names: list[str] = []
    for item in purge:
        tok = str(item.get("token") or "")
        name = str(item.get("name") or tok)
        if dry_run:
            deleted_names.append(name)
            continue
        out = delete_doc_from_feishu(tok)
        if out.get("status") == "ok":
            stats["deleted"] = int(stats["deleted"]) + 1
            deleted_names.append(name)
        elif out.get("status") == "skipped":
            deleted_names.append(f"{name}:skipped:{out.get('error')}")
        else:
            stats["failed"] = int(stats["failed"]) + 1
            deleted_names.append(f"{name}:failed:{out.get('error')}")
    if dry_run:
        stats["deleted"] = len(purge)
    stats["deleted_names"] = deleted_names
    return stats


def _hard_delete_doc(tid: str, doc_id: str, owner: str | None = None) -> bool:
    from backend.services import kb_documents as kb_docs

    did = str(doc_id or "").strip()
    if not did:
        return False
    ou = (owner or "").strip()
    if ou:
        try:
            if kb_docs.delete_user_document(tid, ou, did):
                return True
        except Exception:
            pass
    try:
        return bool(kb_docs.delete_document_record(tid, did, sync_work_report_index=True))
    except Exception:
        return False


def _looks_ephemeral_folder_id(folder_id: str) -> bool:
    """仅当 folder_id 嵌入 ephemeral 用户名时为真；勿用裸 `wr_` 子串（会误伤 f_wr_daily_fin_*）。"""
    fid = str(folder_id or "")
    if not fid or _is_shared_dept_period_folder(fid):
        return False
    for prefix in ("f_wr_daily_", "f_wr_period_", "f_private_", "f_private_dyn_"):
        if not fid.startswith(prefix):
            continue
        rest = fid[len(prefix) :]
        if rest.startswith("dept_"):
            return False
        if is_ephemeral_wr_username(rest) or rest.startswith("wr_"):
            return True
    return False


def cleanup_owned_docs(owners: Iterable[str], *, tid: str | None = None) -> int:
    """删除 ephemeral owners 名下 KB 文档（顺带清 work_report_index）。

    用户已删时 delete_user_document 可能失败 → 回退硬删 delete_document_record，
    避免部门周月报夹内残留。
    """
    from backend.services import kb_documents as kb_docs

    t = (tid or tenant_id()).strip() or "tenant1"
    owner_list = sorted(
        {
            (o or "").strip()
            for o in owners
            if (o or "").strip() and is_ephemeral_wr_username((o or "").strip())
        }
    )
    if not owner_list:
        return 0
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT doc_id, owner_username FROM kb_user_documents
                WHERE tenant_id=:t AND owner_username IN :owners
                """
            ).bindparams(bindparam("owners", expanding=True)),
            {"t": t, "owners": owner_list},
        ).fetchall()
    n = 0
    for doc_id, owner in rows:
        did = str(doc_id)
        ou = str(owner)
        try:
            if kb_docs.delete_user_document(t, ou, did):
                n += 1
                continue
        except Exception:
            pass
        try:
            if kb_docs.delete_document_record(t, did, sync_work_report_index=True):
                n += 1
        except Exception:
            pass
    return n


def _strip_ephemeral_private_from_folder(tid: str, folder_id: str) -> None:
    """共享部门夹：剥掉 ephemeral 私人 collection，必要时交回非 ephemeral owner。"""
    folder = get_folder(tid, folder_id=folder_id)
    if not folder:
        return
    cols = [str(c) for c in (folder.get("collection_ids") or []) if str(c).strip()]
    kept = [c for c in cols if not _is_ephemeral_private_collection(c)]
    if sorted(set(kept)) != sorted(set(cols)):
        set_folder_collections(tid, folder_id=folder_id, collection_ids=sorted(set(kept)))

    owner = str(folder.get("owner_username") or "").strip()
    if owner and is_ephemeral_wr_username(owner):
        # 交回财务部真实 lead（若有）；否则清空 owner 交给后续 ensure
        # 交回标准财务负责人测试户；生产受保护户经 ORIENTG_PROTECTED_USERNAMES 注入
        replacement = (os.environ.get("ORIENTG_DEPT_FOLDER_OWNER_FALLBACK") or "fin_pro01_lead01").strip()
        with get_db() as db:
            db.execute(
                text(
                    """
                    UPDATE kb_folders
                    SET owner_username=:ou, updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND folder_id=:fid
                    """
                ),
                {"ou": replacement, "t": tid, "fid": folder_id},
            )


def strip_ephemeral_from_production_public(*, tid: str | None = None) -> list[tuple[str, str]]:
    """从生产部门公共库剥掉仍挂着的 ephemeral 夹（不删夹，仅去挂载）。"""
    t = (tid or tenant_id()).strip() or "tenant1"
    dirty: list[tuple[str, str]] = []
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT f.folder_id, f.name, f.owner_username
                FROM kb_folders f
                JOIN kb_folder_collections c
                  ON c.tenant_id=f.tenant_id AND c.folder_id=f.folder_id
                WHERE f.tenant_id=:t
                  AND c.collection_id IN :pubs
                """
            ).bindparams(bindparam("pubs", expanding=True)),
            {"t": t, "pubs": sorted(PRODUCTION_DEPT_PUBLIC_COLLECTIONS)},
        ).fetchall()
    for folder_id, name, owner in rows:
        fid = str(folder_id or "")
        un = str(owner or "").strip()
        nm = str(name or "")
        if _is_shared_dept_period_folder(fid):
            # 部门周月报允许挂公共库；只剥 ephemeral 私人 collection / 错位 owner
            _strip_ephemeral_private_from_folder(t, fid)
            continue
        looks_ephemeral = is_ephemeral_wr_username(un) or _looks_ephemeral_folder_id(fid)
        if not looks_ephemeral:
            continue
        dirty.append((fid, nm or fid))
        folder = get_folder(t, folder_id=fid)
        if not folder:
            continue
        cols = [
            str(c)
            for c in (folder.get("collection_ids") or [])
            if str(c).strip() and str(c) not in PRODUCTION_DEPT_PUBLIC_COLLECTIONS
        ]
        set_folder_collections(t, folder_id=fid, collection_ids=sorted(set(cols)))
    return dirty


def list_ephemeral_on_production_public(*, tid: str | None = None) -> list[tuple[str, str, str]]:
    """扫描生产公共库上仍可见的 ephemeral 夹（用于断言）。"""
    t = (tid or tenant_id()).strip() or "tenant1"
    out: list[tuple[str, str, str]] = []
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT f.folder_id, f.name, f.owner_username
                FROM kb_folders f
                JOIN kb_folder_collections c
                  ON c.tenant_id=f.tenant_id AND c.folder_id=f.folder_id
                WHERE f.tenant_id=:t
                  AND c.collection_id IN :pubs
                """
            ).bindparams(bindparam("pubs", expanding=True)),
            {"t": t, "pubs": sorted(PRODUCTION_DEPT_PUBLIC_COLLECTIONS)},
        ).fetchall()
    for folder_id, name, owner in rows:
        fid = str(folder_id or "")
        if _is_shared_dept_period_folder(fid):
            continue
        un = str(owner or "").strip()
        nm = str(name or "")
        if is_ephemeral_wr_username(un) or _looks_ephemeral_folder_id(fid):
            out.append((fid, nm, un))
    return out


def assert_production_public_clean_of_ephemeral(*, tid: str | None = None) -> None:
    dirty = list_ephemeral_on_production_public(tid=tid)
    assert not dirty, f"production public still has ephemeral folders: {dirty}"


def cleanup_ephemeral_owners(owners: Iterable[str], *, tid: str | None = None) -> None:
    """删除指定 ephemeral 账号的文档/个人夹/用户，并剥离生产公共库挂载。"""
    t = (tid or tenant_id()).strip() or "tenant1"
    owner_list = sorted(
        {
            (o or "").strip()
            for o in owners
            if (o or "").strip() and is_ephemeral_wr_username((o or "").strip())
        }
    )
    cleanup_owned_docs(owner_list, tid=t)
    strip_ephemeral_from_production_public(tid=t)

    for un in owner_list:
        with get_db() as db:
            fids = [
                str(r[0])
                for r in db.execute(
                    text(
                        """
                        SELECT folder_id FROM kb_folders
                        WHERE tenant_id=:t AND owner_username=:u
                        """
                    ),
                    {"t": t, "u": un},
                ).fetchall()
            ]
        for fid in sorted(fids, key=lambda x: (0 if str(x).startswith("f_wr_") else 1, str(x))):
            if _is_shared_dept_period_folder(fid):
                _strip_ephemeral_private_from_folder(t, fid)
                continue
            try:
                delete_folder(t, folder_id=fid)
            except Exception:
                pass
        try:
            delete_user(un)
        except Exception:
            pass
        # work_report_index 残留
        with get_db() as db:
            db.execute(
                text("DELETE FROM work_report_index WHERE tenant_id=:t AND owner_username=:u"),
                {"t": t, "u": un},
            )


def cleanup_ephemeral_bot_identity(username: str, *, tid: str | None = None) -> None:
    """飞书 Bot 用例：清 identity map + 用户/草稿/KB（失败路径也安全）。"""
    t = (tid or tenant_id()).strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        return
    try:
        from backend.services.feishu_identity_map import delete_mapping

        delete_mapping(t, un)
    except Exception:
        pass
    if is_ephemeral_wr_username(un):
        cleanup_ephemeral_owners([un], tid=t)


def _collect_ephemeral_owner_candidates(*, tid: str) -> list[str]:
    """从用户表 / 夹 / 文档扫候选，再用 is_ephemeral 过滤（避免 SQL 前缀漂移）。"""
    with get_db() as db:
        users = [str(r[0]) for r in db.execute(text("SELECT username FROM app_users")).fetchall() if r and r[0]]
        orphan_owners = [
            str(r[0])
            for r in db.execute(
                text(
                    """
                    SELECT DISTINCT owner_username FROM kb_folders
                    WHERE tenant_id=:t AND owner_username IS NOT NULL AND owner_username <> ''
                    """
                ),
                {"t": tid},
            ).fetchall()
            if r and r[0]
        ]
        doc_owners = [
            str(r[0])
            for r in db.execute(
                text(
                    """
                    SELECT DISTINCT owner_username FROM kb_user_documents
                    WHERE tenant_id=:t AND owner_username IS NOT NULL AND owner_username <> ''
                    """
                ),
                {"t": tid},
            ).fetchall()
            if r and r[0]
        ]
        try:
            index_owners = [
                str(r[0])
                for r in db.execute(
                    text(
                        """
                        SELECT DISTINCT owner_username FROM work_report_index
                        WHERE tenant_id=:t AND owner_username IS NOT NULL AND owner_username <> ''
                        """
                    ),
                    {"t": tid},
                ).fetchall()
                if r and r[0]
            ]
        except Exception:
            index_owners = []
    return sorted(
        {
            u.strip()
            for u in (*users, *orphan_owners, *doc_owners, *index_owners)
            if (u or "").strip() and is_ephemeral_wr_username((u or "").strip())
        }
    )


def purge_smoke_titled_docs_on_protected_users(*, tid: str | None = None) -> int:
    """硬删标准户名下标题含冒烟/E2E/mirror 的 KB 稿（同步 index）。不删受保护户正式标题。"""
    t = (tid or tenant_id()).strip() or "tenant1"
    owners = sorted(PROTECTED_TEST_USERNAMES)
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT doc_id, title, owner_username FROM kb_user_documents
                WHERE tenant_id=:t AND owner_username IN :owners
                """
            ).bindparams(bindparam("owners", expanding=True)),
            {"t": t, "owners": owners},
        ).fetchall()
    n = 0
    for doc_id, title, owner in rows:
        if not is_smoke_work_report_title(str(title or "")):
            continue
        if _hard_delete_doc(t, str(doc_id), str(owner or "")):
            n += 1
    return n


def prune_extra_seed_reports_for_members(
    *,
    tid: str | None = None,
    usernames: Iterable[str] | None = None,
) -> int:
    """fin_pro01_member*：每人 personal_daily / personal_weekly 各留最新一份非冒烟稿，其余删掉。

    用于运维/浏览器测后收口；仅处理 SEED_MEMBER 标准成员户。
    """
    t = (tid or tenant_id()).strip() or "tenant1"
    targets = [
        (u or "").strip()
        for u in (usernames or SEED_MEMBER_USERNAMES)
        if (u or "").strip() in PROTECTED_TEST_USERNAMES
    ]
    if not targets:
        return 0
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT w.doc_id, w.owner_username, w.report_kind, w.created_at, w.title
                FROM work_report_index w
                WHERE w.tenant_id=:t
                  AND w.owner_username IN :owners
                  AND w.report_kind IN ('personal_daily', 'personal_weekly')
                  AND w.doc_id IS NOT NULL AND w.doc_id <> ''
                ORDER BY w.owner_username, w.report_kind, w.created_at DESC
                """
            ).bindparams(bindparam("owners", expanding=True)),
            {"t": t, "owners": targets},
        ).fetchall()

    keep: set[str] = set()
    seen: set[tuple[str, str]] = set()
    delete_ids: list[tuple[str, str]] = []
    for doc_id, owner, kind, _created, title in rows:
        did = str(doc_id or "").strip()
        ou = str(owner or "").strip()
        rk = str(kind or "").strip()
        if not did or not ou or not rk:
            continue
        if is_smoke_work_report_title(str(title or "")):
            delete_ids.append((did, ou))
            continue
        key = (ou, rk)
        if key not in seen:
            seen.add(key)
            keep.add(did)
        else:
            delete_ids.append((did, ou))

    # 无 index 但仍挂在成员日报/周月报夹内的冒烟/镜像残留
    with get_db() as db:
        orphan_rows = db.execute(
            text(
                """
                SELECT d.doc_id, d.title, d.owner_username
                FROM kb_user_documents d
                JOIN kb_folder_resources fr
                  ON fr.tenant_id=d.tenant_id
                 AND fr.resource_type='doc'
                 AND fr.resource_id=d.doc_id
                WHERE d.tenant_id=:t
                  AND d.owner_username IN :owners
                  AND (
                    fr.folder_id LIKE 'f_wr_daily_%'
                    OR fr.folder_id LIKE 'f_wr_period_%'
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM work_report_index w
                    WHERE w.tenant_id=d.tenant_id AND w.doc_id=d.doc_id
                  )
                """
            ).bindparams(bindparam("owners", expanding=True)),
            {"t": t, "owners": targets},
        ).fetchall()
    for doc_id, title, owner in orphan_rows:
        did = str(doc_id or "").strip()
        if not did or did in keep:
            continue
        # 无 index 的夹内残留：冒烟标题必删；mirror/测试英文标题也删
        ttl = str(title or "")
        if is_smoke_work_report_title(ttl) or re.search(r"Feishu|mirror|finalize-path", ttl, re.I):
            delete_ids.append((did, str(owner or "")))

    n = 0
    seen_del: set[str] = set()
    for did, ou in delete_ids:
        if did in keep or did in seen_del:
            continue
        seen_del.add(did)
        if _hard_delete_doc(t, did, ou):
            n += 1
    return n


def strip_ephemeral_collections_from_wr_folders(*, tid: str | None = None) -> int:
    """剥掉汇报夹上误挂的 ephemeral 私人 collection（如 c_private_dyn_finance_test）。"""
    t = (tid or tenant_id()).strip() or "tenant1"
    n = 0
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT folder_id FROM kb_folders
                WHERE tenant_id=:t AND (
                    folder_id LIKE 'f_wr_daily_%' OR folder_id LIKE 'f_wr_period_%'
                )
                """
            ),
            {"t": t},
        ).fetchall()
    for (folder_id,) in rows:
        fid = str(folder_id or "")
        folder = get_folder(t, folder_id=fid)
        if not folder:
            continue
        cols = [str(c) for c in (folder.get("collection_ids") or []) if str(c).strip()]
        kept = [c for c in cols if not _is_ephemeral_private_collection(c)]
        if sorted(set(kept)) != sorted(set(cols)):
            set_folder_collections(t, folder_id=fid, collection_ids=sorted(set(kept)))
            n += 1
    return n


def purge_all_ephemeral_wr_junk(
    *,
    tid: str | None = None,
    prune_member_seeds: bool = False,
) -> dict[str, int]:
    """按规则清扫 live 残留（用户已删但夹/文档仍在、或账号仍在）。

    默认：ephemeral 户/夹/部门夹残留 + 标准户冒烟标题。
    prune_member_seeds=True：额外把 fin_pro01_member* 日/周各收成最新一份（运维收口用）。
    """
    from backend.services.work_report_orchestrator import (
        purge_ephemeral_docs_in_shared_dept_period_folders,
    )

    t = (tid or tenant_id()).strip() or "tenant1"
    stats = {
        "users": 0,
        "docs": 0,
        "folders": 0,
        "index": 0,
        "stripped_public": 0,
        "dept_period_docs": 0,
        "mappings": 0,
        "smoke_docs": 0,
        "pruned_seed_docs": 0,
        "stripped_wr_collections": 0,
        "feishu_deleted": 0,
        "feishu_failed": 0,
        "feishu_kept": 0,
        "feishu_draft_cleared": 0,
    }

    all_owners = _collect_ephemeral_owner_candidates(tid=t)
    stats["docs"] = cleanup_owned_docs(all_owners, tid=t)
    # 部门周月报夹内 ephemeral 残留（含用户已删、delete_user_document 失败）
    stats["dept_period_docs"] = purge_ephemeral_docs_in_shared_dept_period_folders(t)
    stripped = strip_ephemeral_from_production_public(tid=t)
    stats["stripped_public"] = len(stripped)
    stats["smoke_docs"] = purge_smoke_titled_docs_on_protected_users(tid=t)
    if prune_member_seeds:
        stats["pruned_seed_docs"] = prune_extra_seed_reports_for_members(tid=t)
    stats["stripped_wr_collections"] = strip_ephemeral_collections_from_wr_folders(tid=t)

    # 再扫一遍仍归属 ephemeral 的夹（含用户已删）
    with get_db() as db:
        folder_rows = db.execute(
            text(
                """
                SELECT folder_id, owner_username FROM kb_folders
                WHERE tenant_id=:t
                """
            ),
            {"t": t},
        ).fetchall()
    for folder_id, owner in folder_rows:
        fid = str(folder_id or "")
        if _is_shared_dept_period_folder(fid):
            _strip_ephemeral_private_from_folder(t, fid)
            continue
        # 仅删明确 ephemeral 的夹；避免误伤业务夹
        un = str(owner or "").strip()
        if not (is_ephemeral_wr_username(un) or _looks_ephemeral_folder_id(fid)):
            continue
        try:
            if delete_folder(t, folder_id=fid):
                stats["folders"] += 1
        except Exception:
            pass

    try:
        from backend.services.feishu_identity_map import delete_mapping
    except Exception:
        delete_mapping = None  # type: ignore[assignment]

    for un in all_owners:
        if not is_ephemeral_wr_username(un):
            continue
        if delete_mapping is not None:
            try:
                if delete_mapping(t, un):
                    stats["mappings"] += 1
            except Exception:
                pass
        with get_db() as db:
            res = db.execute(
                text("DELETE FROM work_report_index WHERE tenant_id=:t AND owner_username=:u"),
                {"t": t, "u": un},
            )
            stats["index"] += int(getattr(res, "rowcount", 0) or 0)
        try:
            delete_user(un)
            stats["users"] += 1
        except Exception:
            pass

    # 飞书镜像夹：清孤儿 / fixture 残留（测完必清；不清会堆 FEISHU_DOC_FOLDER_TOKEN）
    try:
        fs = purge_feishu_mirror_folder_junk(tid=t, dry_run=False)
        stats["feishu_deleted"] = int(fs.get("deleted") or 0)
        stats["feishu_failed"] = int(fs.get("failed") or 0)
        stats["feishu_kept"] = int(fs.get("kept") or 0)
        stats["feishu_draft_cleared"] = int(fs.get("draft_fields_cleared") or 0)
    except Exception:
        pass

    return stats
