"""1.2.4：负责人应能打开已挂部门公共库的成员个人周月报正文。

复现路径：夹挂公共 collection → 夹可见；文档 assignment 仍仅私有 →
旧 /my-documents/{id}/text 只认 collection 交集 → 403 forbidden。
"""

from __future__ import annotations

import io
import json
import uuid

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.config import settings
from backend.database import get_db
from backend.main import app
from backend.services import kb_documents as kb_docs
from backend.services.dev_users import ensure_department_test_user
from backend.services.kb_acl_store import set_resource_assignments
from backend.services.kb_collections import dynamic_private_collection_id
from backend.services.kb_folders import get_folder, set_folder_collections
from backend.services.knowledge_acl import compute_acl_scope, load_fixtures
from backend.services.work_report_folders import (
    SCOPE_DEPT_PUBLIC_MOUNT,
    ensure_work_report_folders,
    stable_period_folder_id,
)
from backend.tests.work_report_ephemeral_cleanup import (
    assert_production_public_clean_of_ephemeral,
    cleanup_ephemeral_owners,
    tenant_id,
)

client = TestClient(app)

LEAD = f"wr_fold_lead_{uuid.uuid4().hex[:8]}"
MEMBER = f"wr_fold_mem_{uuid.uuid4().hex[:8]}"
LEAD_PWD = "WrLeadRead!2026"
MEM_PWD = "WrMemRead!2026"
DEPT = "财务部"
PROD_DEPT_PUBLIC = "c_finance_public_1"


@pytest.fixture(scope="module", autouse=True)
def _setup():
    ensure_department_test_user(
        LEAD, password=LEAD_PWD, department=DEPT, roles=[], is_department_lead=True
    )
    ensure_department_test_user(
        MEMBER, password=MEM_PWD, department=DEPT, roles=[], is_department_lead=False
    )
    yield
    cleanup_ephemeral_owners([LEAD, MEMBER])
    assert_production_public_clean_of_ephemeral()


def _tid() -> str:
    return tenant_id()


def _token(username: str) -> str:
    return jwt.encode({"sub": username}, settings.auth_secret, algorithm="HS256")


def _auth(username: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {_token(username)}"}


def _force_mount_period_on_prod_public(tid: str, username: str) -> str:
    """
    测试专用：把 ephemeral 个人周月报夹挂上生产财务公共库（不经 mount_*，避免硬拦截）。
    不调用 ensure（ensure 会对 ephemeral 剥生产公共挂载）。module teardown 必须清掉。
    """
    info = ensure_work_report_folders(tid, username)
    fid = str(info["period_folder_id"])
    folder = get_folder(tid, folder_id=fid)
    assert folder is not None
    owner_pc = dynamic_private_collection_id(username)
    scope = dict(folder.get("scope") or {}) if isinstance(folder.get("scope"), dict) else {}
    scope[SCOPE_DEPT_PUBLIC_MOUNT] = True
    scope["work_report_kind"] = scope.get("work_report_kind") or "work_report_period"
    scope["work_report_period_scope"] = "personal"
    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE kb_folders
                SET kind='Private', scope_json=:sc, updated_at=CURRENT_TIMESTAMP
                WHERE tenant_id=:t AND folder_id=:fid
                """
            ),
            {"sc": json.dumps(scope, ensure_ascii=False), "t": tid, "fid": fid},
        )
    set_folder_collections(tid, folder_id=fid, collection_ids=sorted({owner_pc, PROD_DEPT_PUBLIC}))
    return fid


def test_lead_can_read_text_of_member_period_doc_via_folder_visibility():
    """夹在公共库可见、文档仍仅私有 assignment 时，负责人打开「查看」不得 403。"""
    tid = _tid()
    fid = _force_mount_period_on_prod_public(tid, MEMBER)
    assert fid == stable_period_folder_id(MEMBER)

    period = get_folder(tid, folder_id=fid)
    assert period is not None
    cols = {str(c) for c in (period.get("collection_ids") or []) if str(c).strip()}
    assert PROD_DEPT_PUBLIC in cols
    assert dynamic_private_collection_id(MEMBER) in cols

    content = "# 个人周报\n\n- 进展：竞品对照\n".encode("utf-8")
    r_up = client.post(
        "/api/knowledge/my-documents/upload",
        headers=_auth(MEMBER),
        data={"folder_id": fid},
        files={"file": ("personal_weekly.md", io.BytesIO(content), "text/markdown")},
    )
    assert r_up.status_code == 200, r_up.text
    doc_id = str(r_up.json().get("doc_id") or "").strip()
    assert doc_id

    # 复现脏态：夹已挂公共，文档 assignment 仍仅私有（mount 未 sync 子文档）
    private_only = [dynamic_private_collection_id(MEMBER)]
    set_resource_assignments(
        tid, resource_type="doc", resource_id=doc_id, collection_ids=private_only
    )
    assert kb_docs.get_doc_collection_ids(tid, doc_id) == private_only
    # 上传/ensure 可能改夹；再钉一次公共挂载
    set_folder_collections(
        tid,
        folder_id=fid,
        collection_ids=sorted({dynamic_private_collection_id(MEMBER), PROD_DEPT_PUBLIC}),
    )

    lead_tok = _token(LEAD)
    fixtures = load_fixtures()
    acl = compute_acl_scope(lead_tok, fixtures=fixtures)
    assert PROD_DEPT_PUBLIC in set(acl.get("allowed_collection_ids") or [])
    assert doc_id in set(acl.get("allowed_doc_ids") or []), (
        "夹可见时应经 collect_doc_ids_in_visible_folders 进入 allowed_doc_ids"
    )

    r_res = client.get(f"/api/knowledge/folders/{fid}/resources", headers=_auth(LEAD))
    assert r_res.status_code == 200, r_res.text

    r_text = client.get(
        f"/api/knowledge/my-documents/{doc_id}/text",
        headers=_auth(LEAD),
    )
    assert r_text.status_code == 200, (
        f"lead 应能读成员周月报正文，got {r_text.status_code}: {r_text.text}"
    )
    body = r_text.json()
    assert body.get("ok") is True
    assert doc_id == str(body.get("doc_id") or "")
    text_body = str(body.get("text") or "")
    assert "竞品对照" in text_body or "个人周报" in text_body
