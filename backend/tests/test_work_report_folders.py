"""汇报助理 KB 子目录 ensure + ACL + 写路径 folder 路由。

产品 ACL（锁定）：
- 员工：{name}日报=本人；{name}周月报=本人+部门负责人
- 负责人：{name}日报=本人；{name}周月报=本人+部门负责人；
  {department}周月报=本人+部门负责人+管理层
写路径：personal_daily→日报；personal_weekly/monthly→个人周月报；dept_*→部门周月报

约定：汇报/KB 测试不得污染生产公共库；临时户 `wr_fold_*` 必须 module teardown。
"""

from __future__ import annotations

import uuid

import pytest

from backend.services.dev_users import ensure_department_test_user
from backend.services.kb_collections import dynamic_private_collection_id
from backend.services.kb_folders import get_folder, list_folder_user_doc_ids, upsert_folder
from backend.services.work_report_folders import (
    PRODUCTION_DEPT_PUBLIC_COLLECTIONS,
    SCOPE_DEPT_PUBLIC_MOUNT,
    bootstrap_work_report_assistant,
    ensure_work_report_folders,
    folder_id_for_report_kind,
    mount_personal_period_to_dept_public,
    stable_daily_folder_id,
    stable_dept_period_folder_id,
    stable_period_folder_id,
)
from backend.services.work_report_orchestrator import (
    compose_canonical_body_md,
    ensure_work_report_index_table,
    save_draft,
)
from backend.tests.work_report_ephemeral_cleanup import (
    assert_production_public_clean_of_ephemeral,
    cleanup_ephemeral_owners,
    tenant_id,
)

LEAD = f"wr_fold_lead_{uuid.uuid4().hex[:8]}"
MEMBER = f"wr_fold_mem_{uuid.uuid4().hex[:8]}"
LEAD_PWD = "WrFoldLead!2026"
MEM_PWD = "WrFoldMem!2026"
DEPT = "财务部"
# 隔离假公共库：禁止测试 mount 碰生产 c_finance_public_1
ISOLATED_DEPT_PUBLIC = "c_wr_test_dept_public_isolated"
_EPHEMERAL_OWNERS: list[str] = []


@pytest.fixture(scope="module", autouse=True)
def _setup():
    ensure_work_report_index_table()
    ensure_department_test_user(
        LEAD, password=LEAD_PWD, department=DEPT, roles=[], is_department_lead=True
    )
    ensure_department_test_user(
        MEMBER, password=MEM_PWD, department=DEPT, roles=[], is_department_lead=False
    )
    yield
    # 本模块 DEPT=财务部 → stable_dept_period_folder_id 与生产「财务部周月报」同 id；
    # 必须清掉本模块 lead/member 写入的文档，避免污染 live 部门夹 / 公共库。
    cleanup_ephemeral_owners([LEAD, MEMBER, *_EPHEMERAL_OWNERS])
    assert_production_public_clean_of_ephemeral()


def _track_ephemeral(username: str) -> str:
    un = (username or "").strip()
    if un and un not in _EPHEMERAL_OWNERS:
        _EPHEMERAL_OWNERS.append(un)
    return un


def _tid() -> str:
    return tenant_id()


def _share_entries(folder: dict) -> list[dict]:
    scope = folder.get("scope") or {}
    hist = scope.get("share_scopes") if isinstance(scope.get("share_scopes"), list) else []
    legacy = scope.get("share_add")
    entries = [*(x for x in hist if isinstance(x, dict))]
    if isinstance(legacy, dict):
        entries.append(legacy)
    return entries


def test_ensure_member_creates_personal_daily_and_period():
    tid = _tid()
    info = ensure_work_report_folders(tid, MEMBER)
    assert info["daily_folder_id"] == stable_daily_folder_id(MEMBER)
    assert info["period_folder_id"] == stable_period_folder_id(MEMBER)
    assert info.get("period_folder_scope") == "personal"
    assert info.get("dept_period_folder_id") is None
    daily = get_folder(tid, folder_id=info["daily_folder_id"])
    period = get_folder(tid, folder_id=info["period_folder_id"])
    assert daily is not None
    assert period is not None
    assert daily["name"].endswith("日报")
    assert period["name"].endswith("周月报")
    assert not period["name"].startswith(DEPT)
    assert daily["parent_folder_id"] == info["private_root_id"]
    assert period["parent_folder_id"] == info["private_root_id"]
    assert daily["owner_username"] == MEMBER


def test_member_period_folder_shares_to_dept_lead_only():
    tid = _tid()
    info = ensure_work_report_folders(tid, MEMBER)
    period = get_folder(tid, folder_id=info["period_folder_id"])
    assert period is not None
    entries = _share_entries(period)
    assert any(
        str(e.get("target") or "").lower() == "department"
        and str(e.get("access_kind") or "").lower() == "lead"
        for e in entries
    ), entries
    assert not any(str(e.get("target") or "").lower() == "management" for e in entries), entries
    # UI IA：私人知识库树；lead 仅留 share_scopes（不靠 kind=DeptLead）
    assert str(period.get("kind") or "") == "Private"


def test_personal_period_lead_share_does_not_mount_dept_public_collection():
    """DeptLead share 解析到同部门公共 collection；个人周月报不得因此挂上 c_finance_public_1。"""
    tid = _tid()
    info = ensure_work_report_folders(tid, MEMBER)
    period = get_folder(tid, folder_id=info["period_folder_id"])
    assert period is not None
    cols = {str(c) for c in (period.get("collection_ids") or []) if str(c).strip()}
    assert "c_finance_public_1" not in cols
    assert dynamic_private_collection_id(MEMBER) in cols
    assert str(period.get("kind") or "") == "Private"
    entries = _share_entries(period)
    assert any(
        str(e.get("target") or "").lower() == "department"
        and str(e.get("access_kind") or "").lower() == "lead"
        for e in entries
    ), entries
    # 幂等：再 ensure 不得把公共 collection 刷回来，且 kind 保持 Private
    ensure_work_report_folders(tid, MEMBER)
    period2 = get_folder(tid, folder_id=info["period_folder_id"])
    cols2 = {str(c) for c in (period2.get("collection_ids") or []) if str(c).strip()}
    assert "c_finance_public_1" not in cols2
    assert str(period2.get("kind") or "") == "Private"


def test_explicit_dept_public_mount_survives_ensure_and_keeps_private_kind():
    """显式挂部门公共库：kind 仍 Private，ensure 不剥，私人+公共双挂。

    使用隔离 collection，禁止 ephemeral 碰生产 c_finance_public_1。
    """
    tid = _tid()
    # 独立账号，避免污染同 module 的 MEMBER（默认路径不得挂公共库）
    mount_user = _track_ephemeral(f"wr_fold_mount_{uuid.uuid4().hex[:8]}")
    ensure_department_test_user(
        mount_user, password="WrFoldMount!2026", department=DEPT, roles=[], is_department_lead=False
    )
    result = mount_personal_period_to_dept_public(
        tid,
        mount_user,
        department_id=DEPT,
        public_collection_ids=[ISOLATED_DEPT_PUBLIC],
    )
    assert result.get("ok") is True
    assert ISOLATED_DEPT_PUBLIC in set(result.get("collection_ids") or [])
    assert "c_finance_public_1" not in set(result.get("collection_ids") or [])
    assert dynamic_private_collection_id(mount_user) in set(result.get("collection_ids") or [])
    assert str(result.get("kind") or "") == "Private"

    period = get_folder(tid, folder_id=result["folder_id"])
    assert period is not None
    scope = period.get("scope") if isinstance(period.get("scope"), dict) else {}
    assert scope.get(SCOPE_DEPT_PUBLIC_MOUNT) is True
    assert str(period.get("kind") or "") == "Private"
    cols = {str(c) for c in (period.get("collection_ids") or []) if str(c).strip()}
    assert ISOLATED_DEPT_PUBLIC in cols
    assert "c_finance_public_1" not in cols
    assert dynamic_private_collection_id(mount_user) in cols

    ensure_work_report_folders(tid, mount_user)
    period2 = get_folder(tid, folder_id=result["folder_id"])
    cols2 = {str(c) for c in (period2.get("collection_ids") or []) if str(c).strip()}
    assert ISOLATED_DEPT_PUBLIC in cols2
    assert "c_finance_public_1" not in cols2
    assert str(period2.get("kind") or "") == "Private"
    scope2 = period2.get("scope") if isinstance(period2.get("scope"), dict) else {}
    assert scope2.get(SCOPE_DEPT_PUBLIC_MOUNT) is True


def test_mounted_personal_period_strips_foreign_private_collections():
    """有公共挂载时 ensure 仍应剥他人 c_private_dyn_*，只留本人私有+公共。"""
    from backend.services.kb_folders import set_folder_collections

    tid = _tid()
    mount_user = _track_ephemeral(f"wr_fold_mount_{uuid.uuid4().hex[:8]}")
    ensure_department_test_user(
        mount_user, password="WrFoldMount!2026", department=DEPT, roles=[], is_department_lead=False
    )
    result = mount_personal_period_to_dept_public(
        tid,
        mount_user,
        department_id=DEPT,
        public_collection_ids=[ISOLATED_DEPT_PUBLIC],
    )
    fid = str(result["folder_id"])
    owner_pc = dynamic_private_collection_id(mount_user)
    set_folder_collections(
        tid,
        folder_id=fid,
        collection_ids=[owner_pc, ISOLATED_DEPT_PUBLIC, "c_private_dyn_finance_test"],
    )
    ensure_work_report_folders(tid, mount_user)
    period = get_folder(tid, folder_id=fid)
    cols = {str(c) for c in (period.get("collection_ids") or []) if str(c).strip()}
    assert cols == {owner_pc, ISOLATED_DEPT_PUBLIC}
    assert "c_finance_public_1" not in cols
    scope = period.get("scope") if isinstance(period.get("scope"), dict) else {}
    assert scope.get(SCOPE_DEPT_PUBLIC_MOUNT) is True


def test_ephemeral_mount_to_production_dept_public_is_rejected():
    """止血：wr_fold_mount_* 不得默认/显式挂上生产 c_finance_public_1。"""
    tid = _tid()
    mount_user = _track_ephemeral(f"wr_fold_mount_{uuid.uuid4().hex[:8]}")
    ensure_department_test_user(
        mount_user, password="WrFoldMount!2026", department=DEPT, roles=[], is_department_lead=False
    )
    with pytest.raises(ValueError, match="cannot mount production dept public"):
        mount_personal_period_to_dept_public(tid, mount_user, department_id=DEPT)
    with pytest.raises(ValueError, match="cannot mount production dept public"):
        mount_personal_period_to_dept_public(
            tid,
            mount_user,
            department_id=DEPT,
            public_collection_ids=["c_finance_public_1"],
        )
    period = get_folder(tid, folder_id=stable_period_folder_id(mount_user))
    # 默认 ensure 可能已建夹，但不得挂上生产公共库
    if period is not None:
        cols = {str(c) for c in (period.get("collection_ids") or []) if str(c).strip()}
        assert not (cols & set(PRODUCTION_DEPT_PUBLIC_COLLECTIONS))


def test_ensure_strips_production_public_from_ephemeral_even_with_mount_flag():
    """双保险：ephemeral 夹即便残留 mount 标志 + 生产公共挂载，ensure 也剥掉。"""
    from backend.services.kb_folders import set_folder_collections
    import json
    from sqlalchemy import text
    from backend.database import get_db

    tid = _tid()
    mount_user = _track_ephemeral(f"wr_fold_mount_{uuid.uuid4().hex[:8]}")
    ensure_department_test_user(
        mount_user, password="WrFoldMount!2026", department=DEPT, roles=[], is_department_lead=False
    )
    info = ensure_work_report_folders(tid, mount_user)
    fid = str(info["period_folder_id"])
    owner_pc = dynamic_private_collection_id(mount_user)
    # 模拟历史污染：标志 + 生产公共
    period = get_folder(tid, folder_id=fid)
    assert period is not None
    scope = dict(period.get("scope") or {})
    scope[SCOPE_DEPT_PUBLIC_MOUNT] = True
    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE kb_folders SET scope_json=:sc, updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t AND folder_id=:fid
                """
            ),
            {"sc": json.dumps(scope, ensure_ascii=False), "t": tid, "fid": fid},
        )
    set_folder_collections(
        tid, folder_id=fid, collection_ids=[owner_pc, "c_finance_public_1"]
    )
    ensure_work_report_folders(tid, mount_user)
    period2 = get_folder(tid, folder_id=fid)
    cols = {str(c) for c in (period2.get("collection_ids") or []) if str(c).strip()}
    assert "c_finance_public_1" not in cols
    assert owner_pc in cols


def test_personal_period_strips_stale_public_assignments_from_docs():
    """夹已脱离公共库后，ensure 应清掉子文档残留的 c_finance_public_1 assignment。"""
    from backend.services.kb_acl_store import get_doc_collection_ids, set_resource_assignments
    from backend.services.kb_folders import list_folder_user_doc_ids

    tid = _tid()
    body = compose_canonical_body_md(progress="A", risk="无", cross="无", notes="无")
    row = save_draft(
        tid,
        MEMBER,
        report_kind="personal_weekly",
        period="2026-W45",
        title="strip公共残留周报",
        body_md=body,
    )
    did = str(row.get("doc_id") or "")
    assert did
    period_fid = folder_id_for_report_kind(tid, MEMBER, "personal_weekly")
    assert did in list_folder_user_doc_ids(tid, folder_id=period_fid)
    # 模拟历史污染：文档仍挂财务公共 collection
    set_resource_assignments(
        tid,
        resource_type="doc",
        resource_id=did,
        collection_ids=[dynamic_private_collection_id(MEMBER), "c_finance_public_1"],
    )
    assert "c_finance_public_1" in set(get_doc_collection_ids(tid, did))
    ensure_work_report_folders(tid, MEMBER)
    cols = set(get_doc_collection_ids(tid, did))
    assert "c_finance_public_1" not in cols
    assert dynamic_private_collection_id(MEMBER) in cols


def test_dept_period_folder_still_mounts_dept_public_collection():
    """部门外发周月报仍应挂部门公共库（与个人周月报分流）。"""
    tid = _tid()
    info = ensure_work_report_folders(tid, LEAD)
    dept = get_folder(tid, folder_id=info["dept_period_folder_id"])
    assert dept is not None
    cols = {str(c) for c in (dept.get("collection_ids") or []) if str(c).strip()}
    assert "c_finance_public_1" in cols
    # ephemeral lead 不得把私人 collection 永久挂上共享部门夹（owner 可能是真实负责人）
    owner = str(dept.get("owner_username") or "").strip()
    private_cols = {c for c in cols if c.startswith("c_private_")}
    assert private_cols == {dynamic_private_collection_id(owner)}


def test_ensure_lead_creates_personal_and_dept_period():
    tid = _tid()
    info = ensure_work_report_folders(tid, LEAD)
    assert info["daily_folder_id"] == stable_daily_folder_id(LEAD)
    assert info["period_folder_id"] == stable_period_folder_id(LEAD)
    assert info.get("period_folder_scope") == "personal"
    assert info["dept_period_folder_id"] == stable_dept_period_folder_id(DEPT)
    assert info.get("dept_period_folder_scope") == "department"

    personal = get_folder(tid, folder_id=info["period_folder_id"])
    dept = get_folder(tid, folder_id=info["dept_period_folder_id"])
    assert personal is not None
    assert dept is not None
    assert personal["name"].endswith("周月报")
    assert not personal["name"].startswith(DEPT)
    assert dept["name"] == f"{DEPT}周月报"
    # 部门夹全局一份：owner 可能是本 lead，或同部门已有真实负责人（不互相抢）
    assert str(dept.get("owner_username") or "")
    # 个人夹不得被标 deprecated
    scope = personal.get("scope") if isinstance(personal.get("scope"), dict) else {}
    assert scope.get("work_report_deprecated") is not True
    assert scope.get("work_report_period_scope") == "personal"


def test_lead_personal_period_shares_lead_only():
    tid = _tid()
    info = ensure_work_report_folders(tid, LEAD)
    period = get_folder(tid, folder_id=info["period_folder_id"])
    assert period is not None
    entries = _share_entries(period)
    assert any(
        str(e.get("target") or "").lower() == "department"
        and str(e.get("access_kind") or "").lower() == "lead"
        for e in entries
    ), entries
    assert not any(str(e.get("target") or "").lower() == "management" for e in entries), entries


def test_lead_dept_period_folder_shares_lead_and_management():
    tid = _tid()
    info = ensure_work_report_folders(tid, LEAD)
    period = get_folder(tid, folder_id=info["dept_period_folder_id"])
    assert period is not None
    entries = _share_entries(period)
    assert any(
        str(e.get("target") or "").lower() == "department"
        and str(e.get("access_kind") or "").lower() == "lead"
        for e in entries
    ), entries
    assert any(str(e.get("target") or "").lower() == "management" for e in entries), entries


def test_bootstrap_lead_includes_personal_dept_and_member_period():
    tid = _tid()
    ensure_work_report_folders(tid, MEMBER)
    boot = bootstrap_work_report_assistant(tid, LEAD)
    assert boot["is_department_lead"] is True
    folders = boot["kb_scope"]["selected_folder_ids"]
    assert stable_daily_folder_id(LEAD) in folders
    assert stable_period_folder_id(LEAD) in folders
    assert stable_dept_period_folder_id(DEPT) in folders
    assert stable_period_folder_id(MEMBER) in folders
    assert boot["folders"]["period_folder_id"] == stable_period_folder_id(LEAD)
    assert boot["folders"]["dept_period_folder_id"] == stable_dept_period_folder_id(DEPT)
    assert boot["skip_kb_prefetch"] is True


def test_bootstrap_lead_does_not_ensure_absent_member_folders():
    """负责人打开助理不得全员 ensure：否则残留账号会经 DeptLead 刷进 c_finance_public_1。"""
    tid = _tid()
    never_ensured = _track_ephemeral(f"wr_fold_mem_{uuid.uuid4().hex[:8]}")
    ensure_department_test_user(
        never_ensured,
        password="WrFoldNever!2026",
        department=DEPT,
        roles=[],
        is_department_lead=False,
    )
    never_fid = stable_period_folder_id(never_ensured)
    assert get_folder(tid, folder_id=never_fid) is None

    boot = bootstrap_work_report_assistant(tid, LEAD)
    assert get_folder(tid, folder_id=never_fid) is None
    assert never_fid not in (boot["folders"].get("member_period_folder_ids") or [])
    # 成员若已 ensure，仍应出现在 scope（含测试账号命名）
    ensure_work_report_folders(tid, MEMBER)
    boot2 = bootstrap_work_report_assistant(tid, LEAD)
    assert stable_period_folder_id(MEMBER) in (boot2["folders"].get("member_period_folder_ids") or [])


def test_bootstrap_member_scope_is_own_only():
    tid = _tid()
    boot = bootstrap_work_report_assistant(tid, MEMBER)
    folders = set(boot["kb_scope"]["selected_folder_ids"])
    assert folders == {stable_daily_folder_id(MEMBER), stable_period_folder_id(MEMBER)}


def test_sync_routes_member_daily_and_weekly():
    tid = _tid()
    body = compose_canonical_body_md(progress="A", risk="无", cross="无", notes="无")
    daily = save_draft(
        tid,
        MEMBER,
        report_kind="personal_daily",
        period="2026-11-03",
        title="folder路由日报",
        body_md=body,
    )
    weekly = save_draft(
        tid,
        MEMBER,
        report_kind="personal_weekly",
        period="2026-W45",
        title="folder路由周报",
        body_md=body,
    )
    daily_fid = folder_id_for_report_kind(tid, MEMBER, "personal_daily")
    period_fid = folder_id_for_report_kind(tid, MEMBER, "personal_weekly")
    assert daily.get("doc_id")
    assert weekly.get("doc_id")
    assert daily["doc_id"] in list_folder_user_doc_ids(tid, folder_id=daily_fid)
    assert weekly["doc_id"] in list_folder_user_doc_ids(tid, folder_id=period_fid)
    assert daily["doc_id"] not in list_folder_user_doc_ids(tid, folder_id=period_fid)


def test_sync_routes_lead_personal_to_personal_dept_to_dept():
    tid = _tid()
    body = compose_canonical_body_md(progress="B", risk="无", cross="无", notes="无")
    personal_fid = folder_id_for_report_kind(tid, LEAD, "personal_weekly")
    dept_fid = folder_id_for_report_kind(tid, LEAD, "dept_weekly")
    assert personal_fid == stable_period_folder_id(LEAD)
    assert dept_fid == stable_dept_period_folder_id(DEPT)
    assert personal_fid != dept_fid

    for kind, period, title, expect_fid in (
        ("personal_weekly", "2026-W45", "lead个人周报进个人夹", personal_fid),
        ("personal_monthly", "2026-11", "lead个人月报进个人夹", personal_fid),
        ("dept_weekly", "2026-W45", "部门周报进部门夹", dept_fid),
        ("dept_monthly", "2026-11", "部门月报进部门夹", dept_fid),
    ):
        row = save_draft(
            tid,
            LEAD,
            report_kind=kind,
            period=period,
            title=title,
            body_md=body,
            department_id=DEPT if kind.startswith("dept_") else None,
        )
        assert row.get("doc_id")
        assert row["doc_id"] in list_folder_user_doc_ids(tid, folder_id=expect_fid)
        other = dept_fid if expect_fid == personal_fid else personal_fid
        assert row["doc_id"] not in list_folder_user_doc_ids(tid, folder_id=other)

    # 日报仍进个人日报夹
    daily = save_draft(
        tid,
        LEAD,
        report_kind="personal_daily",
        period="2026-11-04",
        title="lead日报仍个人",
        body_md=body,
    )
    daily_fid = folder_id_for_report_kind(tid, LEAD, "personal_daily")
    assert daily["doc_id"] in list_folder_user_doc_ids(tid, folder_id=daily_fid)
    assert daily["doc_id"] not in list_folder_user_doc_ids(tid, folder_id=personal_fid)
    assert daily["doc_id"] not in list_folder_user_doc_ids(tid, folder_id=dept_fid)


def test_compose_optional_asks_section():
    body = compose_canonical_body_md(
        progress="x", risk="无", cross="无", notes="无", asks="需要税务支持", include_asks_section=True
    )
    assert "## 需协助" in body
    assert "需要税务支持" in body


def test_soft_deprecate_alias_dept_period_renames_and_strips_public_collections():
    """历史误建 f_wr_period_{department}：ensure 后 soft-deprecate + 改名 + 脱离公共 collection。"""
    tid = _tid()
    alias_id = stable_period_folder_id(DEPT)  # f_wr_period_财务部
    canonical_id = stable_dept_period_folder_id(DEPT)
    assert alias_id != canonical_id
    # 模拟误建：owner=部门名、标题与权威部门夹撞名、误挂财务公共 collection
    upsert_folder(
        tid,
        folder_id=alias_id,
        name=f"{DEPT}周月报",
        created_by=DEPT,
        collection_ids=[dynamic_private_collection_id(DEPT), "c_finance_public_1"],
        kind="DeptLead",
        scope={"work_report_kind": "work_report_period", "work_report_period_scope": "personal"},
        owner_username=DEPT,
        parent_folder_id=f"f_private_{DEPT}",
    )
    ensure_work_report_folders(tid, LEAD)
    alias = get_folder(tid, folder_id=alias_id)
    assert alias is not None
    scope = alias.get("scope") if isinstance(alias.get("scope"), dict) else {}
    assert scope.get("work_report_deprecated") is True
    assert scope.get("work_report_canonical_folder_id") == canonical_id
    assert alias["name"] == f"{DEPT}周月报（已弃用）"
    cols = set(alias.get("collection_ids") or [])
    assert "c_finance_public_1" not in cols
    assert all(str(c).startswith("c_private_") for c in cols)
    # 权威夹仍在且标题未改
    canonical = get_folder(tid, folder_id=canonical_id)
    assert canonical is not None
    assert canonical["name"] == f"{DEPT}周月报"
