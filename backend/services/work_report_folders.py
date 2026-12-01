"""
汇报助理私有 KB 子目录 + ACL + RAG scope。

产品 ACL（锁定 · 用户更正）：
- 员工：`{name}日报` 仅本人；`{name}周月报` 本人 + 部门负责人
- 负责人：`{name}日报` 仅本人；`{name}周月报` 本人 + 部门负责人（个人周/月）；
  `{department}周月报` 本人 + 部门负责人 + 管理层（部门外发周/月）

写路径：
- personal_daily → `{name}日报`
- personal_weekly / personal_monthly → `{name}周月报`（员工与负责人相同）
- dept_weekly / dept_monthly → `{department}周月报`

Scheme A（无 Alembic）：稳定 folder_id，幂等 ensure；写路径/bootstrap 调用。
历史误建 `f_wr_period_{department}`（与 dept 权威夹同名不同 id）：仍 soft-deprecate。
"""

from __future__ import annotations

import logging
from typing import Any

from backend.services.kb_collections import dynamic_private_collection_id
from backend.services.kb_folders import (
    ensure_private_folder,
    get_folder,
    list_folders,
    set_folder_collections,
    share_folder_add_scope,
    upsert_folder,
)
from backend.services.knowledge_acl import load_fixtures
from backend.services.user_acl_store import get_user, list_users

logger = logging.getLogger(__name__)

KIND_DAILY = "work_report_daily"
KIND_PERIOD = "work_report_period"
PERIOD_SCOPE_PERSONAL = "personal"
PERIOD_SCOPE_DEPARTMENT = "department"
# 显式挂部门公共库后，ensure 不得再剥 c_*_public_*（否则刷新即消失）
SCOPE_DEPT_PUBLIC_MOUNT = "work_report_dept_public_mount"
# 生产部门公共库：pytest ephemeral（wr_fold_* 等）禁止挂上，避免刷屏
PRODUCTION_DEPT_PUBLIC_COLLECTIONS = frozenset({"c_finance_public_1"})

_PERSONAL_PERIOD_KINDS = frozenset({"personal_weekly", "personal_monthly"})
_DEPT_PERIOD_KINDS = frozenset({"dept_weekly", "dept_monthly"})


def _sanitize_user_token(username: str) -> str:
    return "".join(c if c.isalnum() or c in "_-" else "_" for c in (username or "").strip())


def report_folder_display_name(user: dict[str, Any] | None, username: str) -> str:
    """标题用 display_name（若有）否则 username；id 仍用稳定 username。"""
    u = user or {}
    for key in ("display_name", "displayName", "name"):
        raw = str(u.get(key) or "").strip()
        if raw:
            return raw
    return (username or "").strip() or "user"


def stable_daily_folder_id(username: str) -> str:
    return f"f_wr_daily_{_sanitize_user_token(username)}"


def stable_period_folder_id(username: str) -> str:
    """个人周月报稳定 id（员工与负责人均 ensure）。"""
    return f"f_wr_period_{_sanitize_user_token(username)}"


def stable_dept_period_folder_id(department_id: str) -> str:
    """部门周月报稳定 id（负责人外发写路径）。"""
    return f"f_wr_period_dept_{_sanitize_user_token(department_id)}"


def resolve_period_folder_id_for_user(user: dict[str, Any] | None, username: str) -> str:
    """
    解析**个人**周/月写目标 folder_id（不 ensure）。
    部门周/月请用 stable_dept_period_folder_id / folder_id_for_report_kind。
    """
    _ = user  # 角色不再把个人周月报前移到部门夹
    return stable_period_folder_id(username)


def resolve_folder_id_for_report_kind(
    user: dict[str, Any] | None,
    username: str,
    report_kind: str,
) -> str:
    """按 report_kind 解析稳定 folder_id（不 ensure）。"""
    u = user if isinstance(user, dict) else {}
    if not u and username:
        u = get_user(username) or {}
    kind = (report_kind or "").strip()
    if kind == "personal_daily":
        return stable_daily_folder_id(username)
    if kind in _DEPT_PERIOD_KINDS:
        dept = str(u.get("department") or "").strip()
        if dept:
            return stable_dept_period_folder_id(dept)
        return stable_period_folder_id(username)
    # personal_weekly / personal_monthly / 未知 → 个人周月报
    return stable_period_folder_id(username)


def _already_shared(folder: dict[str, Any] | None, *, target: str, access_kind: str | None = None) -> bool:
    if not folder:
        return False
    scope = folder.get("scope") if isinstance(folder.get("scope"), dict) else {}
    hist = scope.get("share_scopes") if isinstance(scope.get("share_scopes"), list) else []
    entries = [x for x in hist if isinstance(x, dict)]
    legacy = scope.get("share_add")
    if isinstance(legacy, dict):
        entries = [*entries, legacy]
    tgt = (target or "").strip().lower()
    ak = (access_kind or "").strip().lower() if access_kind else None
    for e in entries:
        if str(e.get("target") or "").strip().lower() != tgt:
            continue
        if ak is None:
            return True
        if str(e.get("access_kind") or "public").strip().lower() == ak:
            return True
    return False


def _ensure_child_folder(
    tenant_id: str,
    *,
    folder_id: str,
    name: str,
    owner: str,
    parent_folder_id: str,
    work_kind: str,
    extra_scope: dict[str, Any] | None = None,
) -> dict[str, Any]:
    tid = (tenant_id or "").strip() or "tenant1"
    existing = get_folder(tid, folder_id=folder_id)
    pcid = dynamic_private_collection_id(owner)
    scope_base: dict[str, Any] = {"work_report_kind": work_kind}
    if extra_scope:
        scope_base.update(extra_scope)
    if existing:
        # 勿用 upsert 覆盖已有 kind/scope（会冲掉 share）；可补名称/父夹/owner/collection/scope 标记
        from sqlalchemy import text
        from backend.database import get_db
        import json

        cur_name = str(existing.get("name") or "").strip()
        cur_parent = str(existing.get("parent_folder_id") or "")
        cur_owner = str(existing.get("owner_username") or "").strip()
        # 部门周月报：真实负责人可从 ephemeral/非 lead owner 收回；勿让 pytest lead 抢回生产 lead / 挪父夹
        want_owner = owner
        is_dept_period = bool(
            extra_scope and extra_scope.get("work_report_period_scope") == PERIOD_SCOPE_DEPARTMENT
        )
        reassign_owner = False
        if is_dept_period and cur_owner and cur_owner != want_owner:
            cur_user = get_user(cur_owner) or {}
            ephemeral = cur_owner.startswith(
                ("wr_fold_", "wr_owner_", "wr_other_", "wr_mgmt_")
            ) or cur_owner in {"财务部"}
            if ephemeral or not bool(cur_user.get("is_department_lead")):
                reassign_owner = True
        # 仅 owner 本人（或收回 owner 时）可改名/挪父夹，避免共享部门夹被测试账号挪进他人私有根
        can_mutate_placement = (not is_dept_period) or reassign_owner or (cur_owner == want_owner) or (not cur_owner)
        next_name = name if can_mutate_placement else cur_name
        next_parent = parent_folder_id if can_mutate_placement else cur_parent
        next_owner = want_owner if reassign_owner else (cur_owner or want_owner)
        if (
            (can_mutate_placement and (cur_name != next_name or cur_parent != next_parent))
            or reassign_owner
        ):
            with get_db() as db:
                db.execute(
                    text(
                        """
                        UPDATE kb_folders
                        SET name=:n, parent_folder_id=:pf, owner_username=:ou,
                            updated_at=CURRENT_TIMESTAMP
                        WHERE tenant_id=:t AND folder_id=:fid
                        """
                    ),
                    {
                        "n": next_name or name,
                        "pf": next_parent or parent_folder_id,
                        "ou": next_owner,
                        "t": tid,
                        "fid": folder_id,
                    },
                )
        cols = [str(x) for x in (existing.get("collection_ids") or []) if str(x).strip()]
        if is_dept_period:
            # 部门周月报全局一份：只保留公共/管理层 collection + 当前 owner 私有；
            # 禁止 ephemeral lead ensure 时把 c_private_dyn_wr_fold_* 挂上生产部门夹。
            owner_pcid = dynamic_private_collection_id(next_owner)
            kept = [
                c
                for c in cols
                if (not c.startswith("c_private_")) or c == owner_pcid
            ]
            if owner_pcid not in kept:
                kept.append(owner_pcid)
            if sorted(set(kept)) != sorted(set(cols)):
                set_folder_collections(tid, folder_id=folder_id, collection_ids=sorted(set(kept)))
        elif pcid not in cols:
            set_folder_collections(tid, folder_id=folder_id, collection_ids=sorted(set([*cols, pcid])))
        # 补齐 period_scope 标记；若曾 soft-deprecate 个人周月报则清除废弃标记
        cur_scope = existing.get("scope") if isinstance(existing.get("scope"), dict) else {}
        need_scope_patch = False
        merged_scope = dict(cur_scope)
        for k, v in scope_base.items():
            if merged_scope.get(k) != v:
                merged_scope[k] = v
                need_scope_patch = True
        if merged_scope.get("work_report_deprecated") is True:
            merged_scope.pop("work_report_deprecated", None)
            merged_scope.pop("work_report_deprecated_reason", None)
            need_scope_patch = True
        if need_scope_patch:
            with get_db() as db:
                db.execute(
                    text(
                        """
                        UPDATE kb_folders
                        SET scope_json=:sc, updated_at=CURRENT_TIMESTAMP
                        WHERE tenant_id=:t AND folder_id=:fid
                        """
                    ),
                    {"sc": json.dumps(merged_scope, ensure_ascii=False), "t": tid, "fid": folder_id},
                )
        out = get_folder(tid, folder_id=folder_id)
        assert out
        return out

    upsert_folder(
        tid,
        folder_id=folder_id,
        name=name,
        created_by=owner,
        collection_ids=[pcid],
        kind="Private",
        scope=scope_base,
        owner_username=owner,
        parent_folder_id=parent_folder_id,
    )
    out = get_folder(tid, folder_id=folder_id)
    assert out
    return out


def _share_period_targets(
    tenant_id: str,
    *,
    folder_id: str,
    username: str,
    department_id: str | None,
    share_lead: bool,
    share_management: bool,
) -> None:
    tid = (tenant_id or "").strip() or "tenant1"
    fixtures = load_fixtures()
    folder = get_folder(tid, folder_id=folder_id)
    if not folder:
        return

    if share_lead and department_id:
        if not _already_shared(folder, target="department", access_kind="lead"):
            try:
                cids = share_folder_add_scope(
                    tid,
                    fixtures,
                    folder_id=folder_id,
                    target="department",
                    access_kind="lead",
                    department_ids=[department_id],
                    project_ids=[],
                )
                from backend.services.kb_folders import merge_collections_into_subtree_docs

                merge_collections_into_subtree_docs(tid, folder_id=folder_id, collection_ids=cids)
                folder = get_folder(tid, folder_id=folder_id) or folder
            except Exception:
                logger.exception("share 周月报→部门负责人 failed for %s", username)

    if share_management:
        folder = get_folder(tid, folder_id=folder_id) or folder
        if not _already_shared(folder, target="management"):
            try:
                cids = share_folder_add_scope(
                    tid,
                    fixtures,
                    folder_id=folder_id,
                    target="management",
                    access_kind="public",
                    department_ids=[],
                    project_ids=[],
                )
                from backend.services.kb_folders import merge_collections_into_subtree_docs

                merge_collections_into_subtree_docs(tid, folder_id=folder_id, collection_ids=cids)
            except Exception:
                logger.exception("share 周月报→管理层 failed for %s", username)


def _strip_management_share_from_personal_period(
    tenant_id: str,
    *,
    folder_id: str,
) -> None:
    """
    个人周月报不得对管理层可见。
    若历史误 share→management（旧 lead-only-dept 口径残留），剥离 scope/collection/doc ACL，保留 lead share。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    fid = (folder_id or "").strip()
    folder = get_folder(tid, folder_id=fid)
    if not folder:
        return
    if not _already_shared(folder, target="management"):
        return
    try:
        import json
        from sqlalchemy import text
        from backend.database import get_db
        from backend.services.kb_folders import revoke_management_share_acl_for_folder

        scope = folder.get("scope") if isinstance(folder.get("scope"), dict) else {}
        hist = scope.get("share_scopes") if isinstance(scope.get("share_scopes"), list) else []
        kept = [
            x
            for x in hist
            if isinstance(x, dict) and str(x.get("target") or "").strip().lower() != "management"
        ]
        legacy = scope.get("share_add")
        if isinstance(legacy, dict) and str(legacy.get("target") or "").strip().lower() == "management":
            legacy = kept[-1] if kept else None
        merged = dict(scope)
        merged["share_scopes"] = kept
        if legacy is None:
            merged.pop("share_add", None)
        else:
            merged["share_add"] = legacy

        # 去掉 ManagementPublic collection，保留私有 + 部门 lead 等
        cols = [str(x) for x in (folder.get("collection_ids") or []) if str(x).strip()]
        cols = [c for c in cols if c != "c_management_public_1"]
        set_folder_collections(tid, folder_id=fid, collection_ids=sorted(set(cols)))

        # 个人周月报 IA：私人知识库树；lead 授权留在 share_scopes，不靠 kind=DeptLead
        with get_db() as db:
            db.execute(
                text(
                    """
                    UPDATE kb_folders
                    SET kind=:k, scope_json=:sc, updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND folder_id=:fid
                    """
                ),
                {
                    "k": "Private",
                    "sc": json.dumps(merged, ensure_ascii=False),
                    "t": tid,
                    "fid": fid,
                },
            )
        revoke_management_share_acl_for_folder(tid, folder_id=fid)
        logger.info("stripped management share from personal period folder %s", fid)
    except Exception:
        logger.exception("strip management from personal period failed for %s", fid)


def _personal_period_keeps_dept_public_mount(folder: dict[str, Any] | None) -> bool:
    """scope 显式挂载标志：个人周月报可同时挂私有 + 部门公共，且 ensure 不剥。"""
    if not folder:
        return False
    scope = folder.get("scope") if isinstance(folder.get("scope"), dict) else {}
    return scope.get(SCOPE_DEPT_PUBLIC_MOUNT) is True


def _force_personal_period_private_kind(
    tenant_id: str,
    *,
    folder_id: str,
) -> None:
    """
    个人周月报 UI IA：挂在私人知识库树（与日报同级）。

    `share_folder_add_scope(DeptLead)` 会把 kind 改成 DeptLead；卸挂公共 collection 后若仍保留
    DeptLead，夹会从「部门公共库」消失且也不出现在「私人知识库」，用户误以为丢失。
    lead 授权保留在 share_scopes；负责人发现靠 bootstrap / folder_id，不依赖 kind。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    fid = (folder_id or "").strip()
    folder = get_folder(tid, folder_id=fid)
    if not folder:
        return
    if str(folder.get("kind") or "").strip() == "Private":
        return
    try:
        from sqlalchemy import text
        from backend.database import get_db

        with get_db() as db:
            db.execute(
                text(
                    """
                    UPDATE kb_folders
                    SET kind='Private', updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND folder_id=:fid
                    """
                ),
                {"t": tid, "fid": fid},
            )
        logger.info("forced personal period folder %s kind=Private", fid)
    except Exception:
        logger.exception("force personal period Private kind failed for %s", fid)


def _strip_dept_public_collections_from_personal_period(
    tenant_id: str,
    *,
    folder_id: str,
) -> None:
    """
    个人周月报 share→DeptLead 时，`share_folder_add_scope` 经 fixtures 解析到**部门公共**
    collection（财务=`c_finance_public_1`），与 DeptPublic 合流，导致「部门公共库」树被个人周月报刷屏。

    剥离非私有 collection 挂载；**保留** share_scopes 中的 department/lead 记录
    （负责人发现靠 bootstrap 扫已有夹 / folder_id RAG，不依赖公共树挂载）。
    kind 由 `_force_personal_period_private_kind` 收回 Private。
    独立 DeptLead collection 落地前的最小止血；幂等。

    例外：scope.`work_report_dept_public_mount`=True 时保留部门公共挂载（UI 确认/显式挂载路径）。
    无论是否保留公共挂载：私有 collection **只保留 owner 本人**，剥离他人
    `c_private_dyn_*`（历史污染，如 finance_test）。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    fid = (folder_id or "").strip()
    folder = get_folder(tid, folder_id=fid)
    if not folder:
        return
    cols = [str(x) for x in (folder.get("collection_ids") or []) if str(x).strip()]
    owner = str(folder.get("owner_username") or "").strip()
    owner_pcid = dynamic_private_collection_id(owner) if owner else None
    keep_public_mount = _personal_period_keeps_dept_public_mount(folder)
    private_keep: list[str] = [owner_pcid] if owner_pcid else []
    public_keep = (
        [c for c in cols if c and not c.startswith("c_private_")] if keep_public_mount else []
    )
    # 双保险：ephemeral 即使带了 mount 标志，也不得保留生产部门公共 collection
    if public_keep and owner and _is_ephemeral_work_report_username(owner):
        stripped_prod = [c for c in public_keep if c in PRODUCTION_DEPT_PUBLIC_COLLECTIONS]
        public_keep = [c for c in public_keep if c not in PRODUCTION_DEPT_PUBLIC_COLLECTIONS]
        if stripped_prod:
            logger.warning(
                "stripped production dept public %s from ephemeral personal period %s (%s)",
                stripped_prod,
                fid,
                owner,
            )
    desired = sorted(set([*private_keep, *public_keep]))
    foreign_private = [
        c for c in cols if c.startswith("c_private_") and (not owner_pcid or c != owner_pcid)
    ]
    publicish = [c for c in cols if c and not c.startswith("c_private_")]
    try:
        if sorted(set(cols)) != desired:
            set_folder_collections(tid, folder_id=fid, collection_ids=desired)
            if keep_public_mount and foreign_private:
                logger.info(
                    "stripped foreign private collections %s from mounted personal period %s",
                    foreign_private,
                    fid,
                )
            elif keep_public_mount:
                logger.info(
                    "keep dept public mount on personal period folder %s (scope.%s)",
                    fid,
                    SCOPE_DEPT_PUBLIC_MOUNT,
                )
            elif publicish or foreign_private:
                logger.info(
                    "stripped dept public %s / foreign private %s from personal period folder %s",
                    publicish,
                    foreign_private,
                    fid,
                )
        elif keep_public_mount:
            logger.info(
                "keep dept public mount on personal period folder %s (scope.%s)",
                fid,
                SCOPE_DEPT_PUBLIC_MOUNT,
            )
        # 历史：share→DeptLead 曾 merge 公共 collection 到子文档；夹已剥离后文档 assignment 仍可能残留
        # 有公共挂载时保留公共 assignment；始终剥离他人私有 collection。
        from backend.services.kb_acl_store import get_doc_collection_ids, set_resource_assignments
        from backend.services.kb_folders import collect_subtree_doc_ids

        for did in collect_subtree_doc_ids(tid, fid):
            doc_cols = [str(c) for c in get_doc_collection_ids(tid, did) if str(c).strip()]
            kept_priv = [c for c in doc_cols if c.startswith("c_private_")]
            if owner_pcid:
                kept_priv = [c for c in kept_priv if c == owner_pcid]
                if owner_pcid not in kept_priv:
                    kept_priv.append(owner_pcid)
            kept_pub = (
                [c for c in doc_cols if c and not c.startswith("c_private_")]
                if keep_public_mount
                else []
            )
            kept = sorted(set([*kept_priv, *kept_pub]))
            if kept != sorted(set(doc_cols)):
                set_resource_assignments(
                    tid, resource_type="doc", resource_id=did, collection_ids=kept
                )
    except Exception:
        logger.exception("strip dept public from personal period failed for %s", fid)


def _apply_personal_period_folder_acl(
    tenant_id: str,
    *,
    folder_id: str,
    username: str,
    user: dict[str, Any],
) -> None:
    """个人周月报（员工与负责人）：self + department lead（不含管理层）。"""
    _strip_management_share_from_personal_period(tenant_id, folder_id=folder_id)
    dept = str(user.get("department") or "").strip()
    if not dept:
        _strip_dept_public_collections_from_personal_period(tenant_id, folder_id=folder_id)
        _force_personal_period_private_kind(tenant_id, folder_id=folder_id)
        return
    _share_period_targets(
        tenant_id,
        folder_id=folder_id,
        username=username,
        department_id=dept,
        share_lead=True,
        share_management=False,
    )
    # share_folder_add_scope 会强制挂部门公共 collection + kind=DeptLead；随后剥离挂载并收回 Private
    _strip_dept_public_collections_from_personal_period(tenant_id, folder_id=folder_id)
    _force_personal_period_private_kind(tenant_id, folder_id=folder_id)


def mount_personal_period_to_dept_public(
    tenant_id: str,
    username: str,
    *,
    department_id: str | None = None,
    public_collection_ids: list[str] | None = None,
) -> dict[str, Any]:
    """
    显式把个人 `{名}周月报` 挂到部门公共 collection，供知识库「部门公共库」树确认。

    - 保留 kind=Private（私人树仍可见）
    - collection = 私有 + 部门公共（如财务 `c_finance_public_1`）
    - 写 scope.`work_report_dept_public_mount`=True，ensure 不再剥离
    - 不改 share_scopes（lead 授权仍在）；不创建文档

    pytest ephemeral（`wr_fold_*` 等）**禁止**挂生产 `PRODUCTION_DEPT_PUBLIC_COLLECTIONS`；
    测试请传隔离 `public_collection_ids`（如 `c_wr_test_dept_public_isolated`）。
    """
    import json

    from sqlalchemy import text

    from backend.database import get_db
    from backend.services.kb_collections import resolve_share_collection_ids

    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        raise ValueError("username required")
    user = get_user(un) or {"username": un}
    dept = (department_id or str(user.get("department") or "")).strip()
    if not dept:
        raise ValueError(f"department required for {un}")

    # 先 ensure 本人夹 + lead share_scopes，再挂公共（随后 strip 会因 flag 跳过）
    info = ensure_work_report_folders(tid, un)
    fid = str(info["period_folder_id"])
    folder = get_folder(tid, folder_id=fid)
    if not folder:
        raise RuntimeError(f"period folder missing for {un}")

    if public_collection_ids is not None:
        public_cols = [str(c).strip() for c in public_collection_ids if str(c).strip()]
    else:
        fixtures = load_fixtures()
        public_cols = resolve_share_collection_ids(
            fixtures,
            tid,
            kb_kind="DeptPublic",
            department_ids=[dept],
            project_ids=[],
            company_public=False,
        )
        public_cols = [str(c).strip() for c in public_cols if str(c).strip()]
    if not public_cols:
        raise RuntimeError(f"no DeptPublic collection for department={dept}")

    # 硬拦截：ephemeral 不得污染生产财务公共库（历史上 pytest 缺 teardown 曾刷屏）
    if _is_ephemeral_work_report_username(un):
        forbidden = [c for c in public_cols if c in PRODUCTION_DEPT_PUBLIC_COLLECTIONS]
        if forbidden:
            raise ValueError(
                f"ephemeral user {un} cannot mount production dept public collections {forbidden}; "
                "pass isolated public_collection_ids for tests"
            )

    owner = str(folder.get("owner_username") or un).strip() or un
    pcid = dynamic_private_collection_id(owner)
    # 仅保留本人私有 + 部门公共；勿把他人 c_private_dyn_* 一并挂上
    merged = sorted(set([pcid, *public_cols]))
    set_folder_collections(tid, folder_id=fid, collection_ids=merged)
    # 与 share_folder 一致：夹挂载后同步子文档 assignment，避免「夹可见、打开文档 403」
    try:
        from backend.services.kb_folders import merge_collections_into_subtree_docs

        merge_collections_into_subtree_docs(tid, folder_id=fid, collection_ids=merged)
    except Exception:
        logger.exception("mount personal period: sync doc collections failed for %s", fid)

    scope = folder.get("scope") if isinstance(folder.get("scope"), dict) else {}
    merged_scope = dict(scope)
    merged_scope[SCOPE_DEPT_PUBLIC_MOUNT] = True
    merged_scope["work_report_kind"] = merged_scope.get("work_report_kind") or KIND_PERIOD
    merged_scope["work_report_period_scope"] = PERIOD_SCOPE_PERSONAL

    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE kb_folders
                SET kind='Private', scope_json=:sc, updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t AND folder_id=:fid
                """
            ),
            {"sc": json.dumps(merged_scope, ensure_ascii=False), "t": tid, "fid": fid},
        )

    # 再 ensure 一次：验证 strip 尊重 flag，且 kind 保持 Private
    ensure_work_report_folders(tid, un)
    out = get_folder(tid, folder_id=fid)
    assert out
    return {
        "ok": True,
        "username": un,
        "folder_id": fid,
        "name": out.get("name"),
        "kind": out.get("kind"),
        "collection_ids": list(out.get("collection_ids") or []),
        "dept_public_collection_ids": public_cols,
        "scope_mount_flag": True,
    }


def _apply_dept_period_folder_acl(
    tenant_id: str,
    *,
    folder_id: str,
    username: str,
    user: dict[str, Any],
) -> None:
    """部门周月报（负责人外发）：self + department lead + management。"""
    dept = str(user.get("department") or "").strip()
    _share_period_targets(
        tenant_id,
        folder_id=folder_id,
        username=username,
        department_id=dept or None,
        share_lead=bool(dept),
        share_management=True,
    )


def _soft_deprecate_alias_dept_period_folder(
    tenant_id: str,
    *,
    department_id: str,
    canonical_id: str,
) -> None:
    """
    软弃用历史误建的 `f_wr_period_{department}`（与 dept 权威夹同名不同 id）。

    不删夹/不删文档；标记 deprecated，并改展示名避免与权威「{department}周月报」撞题；
    若仍挂在部门/管理层等公共 collection，则剥离到仅私有（避免浏览树双份同名）。
    幂等：已 deprecated 时仍补齐改名/剥离。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    dept = (department_id or "").strip()
    alias_id = stable_period_folder_id(dept)
    if not alias_id or alias_id == canonical_id:
        return
    alias = get_folder(tid, folder_id=alias_id)
    if not alias:
        return
    scope = alias.get("scope") if isinstance(alias.get("scope"), dict) else {}
    already = scope.get("work_report_deprecated") is True
    deprecated_name = f"{dept}周月报（已弃用）" if dept else "周月报（已弃用）"
    try:
        import json
        from sqlalchemy import text
        from backend.database import get_db

        merged = dict(scope)
        merged["work_report_kind"] = merged.get("work_report_kind") or KIND_PERIOD
        merged["work_report_deprecated"] = True
        merged["work_report_deprecated_reason"] = "alias_dept_period_superseded_by_f_wr_period_dept"
        merged["work_report_canonical_folder_id"] = canonical_id

        cur_name = str(alias.get("name") or "").strip()
        next_name = deprecated_name if cur_name in {f"{dept}周月报", deprecated_name, ""} else cur_name

        # 仅保留私有 collection，避免弃用夹继续出现在财务公共/管理层树
        owner = str(alias.get("owner_username") or "").strip()
        private_cols = [
            c
            for c in (alias.get("collection_ids") or [])
            if str(c).startswith("c_private_")
        ]
        if owner:
            pcid = dynamic_private_collection_id(owner)
            if pcid not in private_cols:
                private_cols.append(pcid)
        publicish = [
            c
            for c in (alias.get("collection_ids") or [])
            if c and not str(c).startswith("c_private_")
        ]
        if publicish:
            set_folder_collections(tid, folder_id=alias_id, collection_ids=sorted(set(private_cols)))
            # kind 回到 Private（弃用夹不再充当 DeptLead 入口）
            next_kind = "Private"
        else:
            next_kind = str(alias.get("kind") or "").strip() or "Private"

        with get_db() as db:
            db.execute(
                text(
                    """
                    UPDATE kb_folders
                    SET name=:n, kind=:k, scope_json=:sc, updated_at=CURRENT_TIMESTAMP
                    WHERE tenant_id=:t AND folder_id=:fid
                    """
                ),
                {
                    "n": next_name,
                    "k": next_kind,
                    "sc": json.dumps(merged, ensure_ascii=False),
                    "t": tid,
                    "fid": alias_id,
                },
            )
        if already:
            logger.debug(
                "refreshed soft-deprecated alias dept period folder %s → canonical %s",
                alias_id,
                canonical_id,
            )
        else:
            logger.info(
                "soft-deprecated alias dept period folder %s → canonical %s",
                alias_id,
                canonical_id,
            )
    except Exception:
        logger.debug("soft-deprecate alias dept period failed", exc_info=True)


def ensure_work_report_folders(tenant_id: str, username: str) -> dict[str, Any]:
    """
    在用户私有 KB 根下确保汇报目录并按角色补齐 ACL。

    - 员工：`{name}日报` + `{name}周月报`
    - 负责人：`{name}日报` + `{name}周月报` + `{department}周月报`

    Returns:
      daily_folder_id, period_folder_id（个人）, dept_period_folder_id（负责人）, …
    """
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        raise ValueError("username required")
    user = get_user(un) or {"username": un}
    name = report_folder_display_name(user, un)
    private_root = ensure_private_folder(tid, username=un)
    daily_id = stable_daily_folder_id(un)
    is_lead = bool(user.get("is_department_lead"))
    dept = str(user.get("department") or "").strip()

    _ensure_child_folder(
        tid,
        folder_id=daily_id,
        name=f"{name}日报",
        owner=un,
        parent_folder_id=private_root,
        work_kind=KIND_DAILY,
    )

    # 个人周月报：员工与负责人均 ensure（本人 + 部门负责人）
    period_id = stable_period_folder_id(un)
    _ensure_child_folder(
        tid,
        folder_id=period_id,
        name=f"{name}周月报",
        owner=un,
        parent_folder_id=private_root,
        work_kind=KIND_PERIOD,
        extra_scope={"work_report_period_scope": PERIOD_SCOPE_PERSONAL},
    )
    _apply_personal_period_folder_acl(tid, folder_id=period_id, username=un, user=user)

    dept_period_id: str | None = None
    if is_lead and dept:
        dept_period_id = stable_dept_period_folder_id(dept)
        _ensure_child_folder(
            tid,
            folder_id=dept_period_id,
            name=f"{dept}周月报",
            owner=un,
            parent_folder_id=private_root,
            work_kind=KIND_PERIOD,
            extra_scope={"work_report_period_scope": PERIOD_SCOPE_DEPARTMENT},
        )
        _apply_dept_period_folder_acl(tid, folder_id=dept_period_id, username=un, user=user)
        # 历史误建：`f_wr_period_{department}`（owner=部门名）— 不删，仅标记；权威夹为 f_wr_period_dept_*
        _soft_deprecate_alias_dept_period_folder(tid, department_id=dept, canonical_id=dept_period_id)

    return {
        "daily_folder_id": daily_id,
        "period_folder_id": period_id,
        "period_folder_scope": PERIOD_SCOPE_PERSONAL,
        "dept_period_folder_id": dept_period_id,
        "dept_period_folder_scope": PERIOD_SCOPE_DEPARTMENT if dept_period_id else None,
        "legacy_personal_period_folder_id": None,
        "display_name": name,
        "is_department_lead": is_lead,
        "department_id": dept or None,
        "private_root_id": private_root,
        "username": un,
    }


def folder_id_for_report_kind(tenant_id: str, username: str, report_kind: str) -> str:
    """personal_daily→日报；personal_*→个人周月报；dept_*→部门周月报。"""
    info = ensure_work_report_folders(tenant_id, username)
    kind = (report_kind or "").strip()
    if kind == "personal_daily":
        return str(info["daily_folder_id"])
    if kind in _DEPT_PERIOD_KINDS:
        dept_fid = info.get("dept_period_folder_id")
        if dept_fid:
            return str(dept_fid)
        # 非负责人误写 dept_*：回落到个人周月报夹
        return str(info["period_folder_id"])
    # personal_weekly / personal_monthly / 默认
    return str(info["period_folder_id"])


def _is_ephemeral_work_report_username(username: str) -> bool:
    """pytest / 临时账号：不得参与负责人 bootstrap 全员 ensure，否则会刷爆部门公共库。"""
    from backend.services.ephemeral_test_accounts import is_ephemeral_test_username

    un = (username or "").strip()
    if not un:
        return True
    if un in {"财务部"}:
        return True
    if "pytest" in un.lower():
        return True
    return is_ephemeral_test_username(un)


def _department_member_usernames(department_id: str, *, include_ephemeral: bool = False) -> list[str]:
    dept = (department_id or "").strip()
    if not dept:
        return []
    out: list[str] = []
    for u in list_users():
        if not u.get("is_active", True):
            continue
        if str(u.get("department") or "").strip() != dept:
            continue
        un = str(u.get("username") or "").strip()
        if not un:
            continue
        if not include_ephemeral and _is_ephemeral_work_report_username(un):
            continue
        out.append(un)
    return out


def discover_dept_member_period_folder_ids(
    tenant_id: str,
    *,
    lead_username: str,
    department_id: str,
) -> tuple[list[str], list[str]]:
    """
    Best-effort：列出部门**非负责人成员**已有个人周月报 folder_id。

    **不再**对全员 ensure+share：pytest 残留账号 + DeptLead/DeptPublic 合流到
    `c_finance_public_1` 时，负责人每次打开助理会把空 `*周月报` 刷回部门公共库。
    成员夹由本人进入助理 / 定稿路径 ensure；此处只扫描已存在夹供 RAG。
    返回 (folder_ids, gaps)。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    gaps: list[str] = []
    folder_ids: list[str] = []
    # include_ephemeral=True：扫描已有夹时仍可见测试成员；防刷靠「不 ensure」而非藏夹
    members = _department_member_usernames(department_id, include_ephemeral=True)
    if not members:
        gaps.append("department_has_no_members")
        return [], gaps
    member_set = set(members)
    # 仅扫描已有个人周月报；跳过其他负责人 / 部门夹
    want_suffix = "周月报"
    dept_suffix = f"{(department_id or '').strip()}周月报"
    lead_usernames = {
        str(u.get("username") or "").strip()
        for u in list_users()
        if bool(u.get("is_department_lead")) and str(u.get("username") or "").strip()
    }
    lead_usernames.add((lead_username or "").strip())
    known: set[str] = set()
    for f in list_folders(tid):
        fid = str(f.get("folder_id") or "").strip()
        if not fid or fid in known:
            continue
        if fid.startswith("f_wr_period_dept_"):
            continue
        owner = str(f.get("owner_username") or "").strip()
        if owner not in member_set or owner in lead_usernames:
            continue
        name = str(f.get("name") or "")
        if name == dept_suffix:
            continue
        scope = f.get("scope") if isinstance(f.get("scope"), dict) else {}
        if scope.get("work_report_period_scope") == PERIOD_SCOPE_DEPARTMENT:
            continue
        if scope.get("work_report_deprecated") is True:
            continue
        if name.endswith(want_suffix) or (
            fid.startswith("f_wr_period_") and not fid.startswith("f_wr_period_dept_")
        ):
            folder_ids.append(fid)
            known.add(fid)
    return folder_ids, gaps


def bootstrap_work_report_assistant(tenant_id: str, username: str) -> dict[str, Any]:
    """
    进入汇报助理：ensure 本人目录；拼 RAG folder scope。
    - 员工：本人日报 + 个人周月报
    - 负责人：本人日报 + 个人周月报 + 部门周月报 + 部门成员个人周月报（best-effort）
    """
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    info = ensure_work_report_folders(tid, un)
    rag: list[str] = [
        str(info["daily_folder_id"]),
        str(info["period_folder_id"]),
    ]
    if info.get("dept_period_folder_id"):
        rag.append(str(info["dept_period_folder_id"]))
    gaps: list[str] = []
    member_period: list[str] = []
    if info.get("is_department_lead") and info.get("department_id"):
        member_period, gaps = discover_dept_member_period_folder_ids(
            tid,
            lead_username=un,
            department_id=str(info["department_id"]),
        )
        for fid in member_period:
            if fid not in rag:
                rag.append(fid)

    # 去重保序
    seen: set[str] = set()
    rag_unique: list[str] = []
    for fid in rag:
        if fid and fid not in seen:
            seen.add(fid)
            rag_unique.append(fid)

    lead_notes = (
        "负责人：日报夹 + 个人周月报夹（本人+部门负责人）+ 部门周月报夹（本人+部门负责人+管理层）；"
        "成员个人周月报 best-effort 仅扫描已有夹（不在 bootstrap 全员 ensure，避免刷部门公共库）。"
        "写回合默认 skip_kb_prefetch；用户显式问历史/往期时由 agent scope 打开 folder RAG。"
    )
    member_notes = (
        "写回合默认 skip_kb_prefetch；用户显式问历史/往期时由 agent scope 打开 folder RAG。"
    )

    return {
        "ok": True,
        "username": un,
        "display_name": info.get("display_name"),
        "is_department_lead": bool(info.get("is_department_lead")),
        "department_id": info.get("department_id"),
        "private_root_id": info.get("private_root_id"),
        "folders": {
            "daily_folder_id": info["daily_folder_id"],
            "period_folder_id": info["period_folder_id"],
            "period_folder_scope": info.get("period_folder_scope"),
            "dept_period_folder_id": info.get("dept_period_folder_id"),
            "dept_period_folder_scope": info.get("dept_period_folder_scope"),
            "member_period_folder_ids": member_period,
        },
        "kb_scope": {
            "selected_folder_ids": rag_unique,
            "selected_collection_ids": [],
            "selected_table_ids": [],
        },
        # 写回合默认跳过 prefetch，避免历史空模板污染草稿；folder_ids 仍返回供显式历史问询
        "skip_kb_prefetch": True,
        "gaps": gaps,
        "notes": lead_notes if info.get("is_department_lead") else member_notes,
    }
