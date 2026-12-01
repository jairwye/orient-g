"""1.2.4.b 飞书云文档镜像：sync status 迁移、草稿不同步、update by document_id。"""

from __future__ import annotations

import uuid
from unittest.mock import patch

import pytest

from backend.services.dev_users import ensure_department_test_user
from backend.services.feishu_sync import (
    MAX_BODY_LENGTH,
    mirror_work_report_to_feishu,
    update_doc_by_document_id,
    upsert_doc_to_feishu,
)
from backend.services.work_report_orchestrator import (
    WorkReportError,
    compose_canonical_body_md,
    delete_report,
    ensure_work_report_index_table,
    finalize,
    retry_feishu_sync,
    save_draft,
)
from backend.tests.work_report_ephemeral_cleanup import (
    assert_production_public_clean_of_ephemeral,
    cleanup_ephemeral_owners,
    tenant_id,
)

OWNER = f"wr_fs_{uuid.uuid4().hex[:8]}"
OWNER_PWD = "WrFs!2026"
DEPT = "财务部"

_BODY_OK = compose_canonical_body_md(
    progress="推进竞品半年报整理",
    risk="无",
    cross="明日重点：继续核对口径",
    notes="无",
)


@pytest.fixture(scope="module", autouse=True)
def _setup():
    ensure_work_report_index_table()
    ensure_department_test_user(
        OWNER, password=OWNER_PWD, department=DEPT, roles=[], is_department_lead=False
    )
    yield
    cleanup_ephemeral_owners([OWNER])
    assert_production_public_clean_of_ephemeral()


def _tid() -> str:
    return tenant_id()


def test_mirror_skipped_when_feishu_not_configured():
    with patch("backend.services.feishu_sync.settings") as st:
        st.feishu_configured = False
        out = mirror_work_report_to_feishu(title="t", body_md="x", document_id=None)
    assert out["status"] == "skipped"
    assert out["error"] == "feishu_not_configured"


def test_upsert_create_then_update_same_document_id():
    with patch("backend.services.feishu_sync.settings") as st:
        st.feishu_configured = True
        st.feishu_app_id = "app"
        st.feishu_app_secret = "sec"
        st.feishu_doc_folder_token = None
        with patch(
            "backend.services.feishu_sync._get_tenant_access_token",
            return_value="tok",
        ), patch(
            "backend.services.feishu_sync._create_doc_with_content",
            return_value={"document_id": "doc_abc", "url": "https://feishu.cn/docx/doc_abc"},
        ) as create, patch(
            "backend.services.feishu_sync.update_doc_by_document_id",
            return_value={"document_id": "doc_abc", "url": "https://feishu.cn/docx/doc_abc"},
        ) as upd:
            created = upsert_doc_to_feishu("标题", "正文")
            assert created["document_id"] == "doc_abc"
            create.assert_called_once()
            updated = upsert_doc_to_feishu("标题2", "正文2", document_id="doc_abc")
            assert updated["document_id"] == "doc_abc"
            upd.assert_called_once()
            assert upd.call_args.args[0] == "doc_abc"


def test_update_doc_clears_then_appends():
    with patch("backend.services.feishu_sync.settings") as st:
        st.feishu_configured = True
        with patch(
            "backend.services.feishu_sync._get_tenant_access_token",
            return_value="tok",
        ), patch(
            "backend.services.feishu_sync._clear_root_children"
        ) as clear, patch(
            "backend.services.feishu_sync._append_body_blocks"
        ) as append:
            out = update_doc_by_document_id("doc_1", "t", "body")
    assert out["document_id"] == "doc_1"
    clear.assert_called_once_with("tok", "doc_1")
    append.assert_called_once()


def test_clear_root_children_batch_delete_uses_request_body():
    """httpx 0.28+ Client.delete 无 json=；batch_delete 须走 request+content。"""
    from backend.services.feishu_sync import _clear_root_children

    class _Resp:
        status_code = 200

        def json(self):
            return {"code": 0}

    with patch(
        "backend.services.feishu_sync._list_root_child_ids",
        return_value=["blk_a", "blk_b"],
    ), patch("backend.services.feishu_sync.httpx.request", return_value=_Resp()) as req:
        _clear_root_children("tok", "doc_x")
    assert req.call_count == 1
    args, kwargs = req.call_args
    assert args[0] == "DELETE"
    assert "batch_delete" in args[1]
    assert "json" not in kwargs
    assert b"start_index" in (kwargs.get("content") or b"")
    assert b"end_index" in (kwargs.get("content") or b"")


def test_finalize_writes_ok_and_reuses_document_id():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-11",
        title="飞书镜像日报",
        body_md=_BODY_OK,
    )
    assert draft["status"] == "draft"
    assert not draft.get("feishu_document_id")

    mirror_ok = {
        "status": "ok",
        "document_id": "fs_doc_1",
        "url": "https://feishu.cn/docx/fs_doc_1",
        "error": None,
    }
    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu",
        return_value=mirror_ok,
    ) as m:
        fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["status"] == "finalized"
    assert fin["feishu_sync_status"] == "ok"
    assert fin["feishu_document_id"] == "fs_doc_1"
    assert fin["feishu_url"] == "https://feishu.cn/docx/fs_doc_1"
    m.assert_called_once()

    # 再次定稿：传入同一 document_id
    mirror_ok2 = {
        "status": "ok",
        "document_id": "fs_doc_1",
        "url": "https://feishu.cn/docx/fs_doc_1",
        "error": None,
    }
    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu",
        return_value=mirror_ok2,
    ) as m2:
        fin2 = finalize(tid, OWNER, draft["report_id"])
    assert fin2["feishu_document_id"] == "fs_doc_1"
    called_report = m2.call_args.args[0]
    assert called_report.get("feishu_document_id") == "fs_doc_1"


def test_finalize_kb_ok_when_feishu_fails_then_retry():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-12",
        title="失败可重试",
        body_md=_BODY_OK,
    )
    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu",
        return_value={
            "status": "failed",
            "document_id": None,
            "url": None,
            "error": "network",
        },
    ):
        fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["status"] == "finalized"
    assert fin["feishu_sync_status"] == "failed"
    assert fin.get("doc_id")

    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu",
        return_value={
            "status": "ok",
            "document_id": "fs_retry",
            "url": "https://feishu.cn/docx/fs_retry",
            "error": None,
        },
    ):
        again = retry_feishu_sync(tid, OWNER, draft["report_id"])
    assert again["feishu_sync_status"] == "ok"
    assert again["feishu_document_id"] == "fs_retry"


def test_draft_never_calls_feishu_mirror():
    tid = _tid()
    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu"
    ) as m:
        draft = save_draft(
            tid,
            OWNER,
            report_kind="personal_daily",
            period="2026-11-13",
            title="草稿不同步",
            body_md=_BODY_OK,
        )
    assert draft["status"] == "draft"
    m.assert_not_called()
    with pytest.raises(WorkReportError) as ei:
        retry_feishu_sync(tid, OWNER, draft["report_id"])
    assert ei.value.code == "draft_not_synced"


def test_max_body_length_constant_documented():
    assert MAX_BODY_LENGTH == 8000


def test_delete_doc_from_feishu_calls_drive_delete():
    from backend.services.feishu_sync import delete_doc_from_feishu

    class _Resp:
        status_code = 200

        def json(self):
            return {"code": 0, "data": {}}

    with patch("backend.services.feishu_sync.settings") as st:
        st.feishu_configured = True
        with patch(
            "backend.services.feishu_sync._get_tenant_access_token",
            return_value="tok",
        ), patch("backend.services.feishu_sync.httpx.delete", return_value=_Resp()) as d:
            out = delete_doc_from_feishu("doc_to_drop")
    assert out["status"] == "ok"
    assert out["document_id"] == "doc_to_drop"
    args, kwargs = d.call_args
    assert "doc_to_drop" in args[0]
    assert kwargs.get("params", {}).get("type") == "docx"


def test_save_draft_after_finalize_keeps_document_id_clears_url():
    """改稿回 draft：保留 feishu_document_id 供再定稿 upsert；清 url/sync 避免草稿像已同步。"""
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-14",
        title="改稿保留飞书id",
        body_md=_BODY_OK,
    )
    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu",
        return_value={
            "status": "ok",
            "document_id": "fs_keep_id",
            "url": "https://feishu.cn/docx/fs_keep_id",
            "error": None,
        },
    ):
        fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["feishu_document_id"] == "fs_keep_id"
    assert fin["feishu_url"]

    again = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-14",
        title="改稿保留飞书id",
        body_md=_BODY_OK,
        report_id=draft["report_id"],
    )
    assert again["status"] == "draft"
    assert again.get("feishu_document_id") == "fs_keep_id"
    assert not again.get("feishu_url")
    assert not again.get("feishu_sync_status")


def test_delete_report_best_effort_deletes_feishu_mirror():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-15",
        title="删汇报连带飞书",
        body_md=_BODY_OK,
    )
    with patch(
        "backend.services.work_report_orchestrator._mirror_finalized_report_to_feishu",
        return_value={
            "status": "ok",
            "document_id": "fs_del_me",
            "url": "https://feishu.cn/docx/fs_del_me",
            "error": None,
        },
    ):
        fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["feishu_document_id"] == "fs_del_me"

    with patch(
        "backend.services.feishu_sync.delete_doc_from_feishu",
        return_value={"status": "ok", "document_id": "fs_del_me", "error": None},
    ) as d:
        delete_report(tid, OWNER, draft["report_id"])
    d.assert_called_once()
    assert d.call_args.args[0] == "fs_del_me"
