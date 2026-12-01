"""1.2.4.c：身份映射、未映射拒绝、轻推控频、无公网 webhook。"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from unittest.mock import patch

import pytest

from backend.services.feishu_due_push import (
    already_pushed,
    item_key_for,
    parse_due_date_from_snippet,
    record_push,
    run_due_light_push,
)
from backend.services.feishu_identity_map import (
    delete_mapping,
    get_username_by_open_id,
    list_mappings,
    upsert_mapping,
)
from backend.services.feishu_work_report_bot import (
    assert_no_public_webhook,
    bot_status,
    handle_im_message,
)
from backend.tests.work_report_ephemeral_cleanup import (
    cleanup_ephemeral_bot_identity,
    tenant_id,
)


def _tid() -> str:
    return tenant_id()


def test_identity_map_roundtrip():
    tid = _tid()
    un = f"wr_map_{uuid.uuid4().hex[:6]}"
    oid = f"ou_test_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid, note="test")
    assert get_username_by_open_id(tid, oid) == un
    items = list_mappings(tid)
    assert any(x["username"] == un and x["feishu_open_id"] == oid for x in items)
    assert delete_mapping(tid, un) is True
    assert get_username_by_open_id(tid, oid) is None


def test_unmapped_bot_rejects_write():
    tid = _tid()
    out = handle_im_message(
        tid,
        open_id="ou_never_mapped",
        text="写日报：核对发票",
        dry_run=True,
    )
    assert out["ok"] is False
    assert out["code"] == "unmapped"
    assert "映射" in out["reply"]
    assert out.get("feishu_reply", {}).get("skipped") is True


def test_mapped_bot_dry_run_ok():
    tid = _tid()
    un = f"wr_bot_{uuid.uuid4().hex[:6]}"
    oid = f"ou_bot_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    try:
        out = handle_im_message(
            tid,
            open_id=oid,
            text="写日报：推进竞品半年报",
            dry_run=True,
        )
        assert out["ok"] is True
        assert out["username"] == un
        assert out["code"] == "dry_run"
        assert out.get("feishu_reply", {}).get("skipped") is True
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_handle_im_sends_feishu_reply_when_live(monkeypatch):
    """非 dry_run + websocket：须把 reply 经 IM API 发回（含未映射提示）。"""
    from backend.config import settings

    monkeypatch.setattr(settings, "feishu_connection_mode", "websocket", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_id", "cli_test_bot", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_secret", "sec_test", raising=False)

    sent: list[dict] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(
            {
                "open_id": open_id,
                "text": text_body,
                "dry_run": dry_run,
                "reply_to": reply_to_message_id,
            }
        )
        return {"ok": True, "dry_run": False, "message_id": "om_out", "replied": bool(reply_to_message_id)}

    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        _fake_send,
    )
    out = handle_im_message(
        _tid(),
        open_id="ou_never_mapped_live",
        text="写日报：x",
        message_id="om_in_1",
        dry_run=False,
    )
    assert out["code"] == "unmapped"
    assert len(sent) == 1
    assert sent[0]["open_id"] == "ou_never_mapped_live"
    assert "映射" in sent[0]["text"]
    assert sent[0]["reply_to"] == "om_in_1"
    assert out["feishu_reply"]["ok"] is True


def test_no_write_intent_also_replies(monkeypatch):
    from backend.config import settings

    tid = _tid()
    un = f"wr_nwi_{uuid.uuid4().hex[:6]}"
    oid = f"ou_nwi_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    monkeypatch.setattr(settings, "feishu_connection_mode", "websocket", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_id", "cli_test_bot", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_secret", "sec_test", raising=False)
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)
    try:
        out = handle_im_message(tid, open_id=oid, text="你好", dry_run=False)
        assert out["code"] == "no_write_intent"
        assert len(sent) == 1
        assert "财务汇报" in sent[0]
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_no_public_webhook_in_status():
    assert_no_public_webhook()
    st = bot_status()
    assert st["webhook_enabled"] is False
    assert st["connection_mode"] in {"websocket", "disabled"}


def test_due_push_rate_limit_one_per_item_day():
    tid = _tid()
    due = date(2026, 11, 12)
    key = item_key_for("r1", due, "跟进合同 2026-11-12")
    assert parse_due_date_from_snippet("跟进合同 2026-11-12") == due
    record_push(tid, key, "u1", due, "2026-11-11")
    assert already_pushed(tid, key, "2026-11-11") is True
    assert already_pushed(tid, key, "2026-11-10") is False


def test_run_due_light_push_skips_when_already_logged():
    tid = _tid()
    un = f"wr_push_{uuid.uuid4().hex[:6]}"
    oid = f"ou_push_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    today = date(2026, 11, 11)
    due = today + timedelta(days=1)
    key = item_key_for("r_push", due, f"事项到期 {due.isoformat()}")
    record_push(tid, key, un, due, today.isoformat())
    try:
        with patch(
            "backend.services.feishu_due_push.collect_due_candidates",
            return_value=[
                {
                    "username": un,
                    "open_id": oid,
                    "report_id": "r_push",
                    "due_date": due.isoformat(),
                    "snippet": f"事项到期 {due.isoformat()}",
                    "item_key": key,
                }
            ],
        ):
            out = run_due_light_push(tid, dry_run=True, today=today, days_before=1)
        assert out["sent_count"] == 0
        assert out["skipped_count"] >= 1
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


# —— C9 / C10：读写下边界 + 群字段预留（§0.2 步骤 1） ——


def test_c9_group_chat_does_not_write_authority(monkeypatch):
    """群聊：预留 chat_id/发言人，但本项不强开群写权威（不调度 Hermes / 不 save_draft）。"""
    from backend.config import settings

    monkeypatch.setattr(settings, "feishu_connection_mode", "websocket", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_id", "cli_test_bot", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_secret", "sec_test", raising=False)

    tid = _tid()
    un = f"wr_grp_{uuid.uuid4().hex[:6]}"
    oid = f"ou_grp_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    scheduled: list[tuple] = []
    save_calls: list[dict] = []

    def _fake_schedule(fn, *args, **kwargs):
        scheduled.append((fn, args, kwargs))

    def _fake_save(*a, **k):
        save_calls.append(k)
        raise AssertionError("group chat must not save_draft")

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.save_draft", _fake_save
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = handle_im_message(
            tid,
            open_id=oid,
            text="写日报：群里口述进展",
            message_id="om_group_1",
            dry_run=False,
            schedule_async=_fake_schedule,
            chat_id="oc_group_chat_reserved",
            chat_type="group",
        )
        assert out.get("finalize") is not True
        assert out.get("draft_saved") is not True
        assert out["code"] == "group_write_disabled"
        assert scheduled == []
        assert save_calls == []
        assert "chat_id" in out
        assert out["chat_id"] == "oc_group_chat_reserved"
        assert out.get("chat_type") == "group"
        assert out.get("speaker_open_id") == oid
        body = "\n".join(sent) if sent else str(out.get("reply") or "")
        assert "群" in body
        assert "私聊" in body or "权威" in body or "写报" in body
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_c9_unmapped_reply_mentions_admin_mapping():
    """未映射拒绝文案须提示联系管理员绑定（C9/C10 验收口径）。"""
    out = handle_im_message(
        _tid(),
        open_id="ou_c9_unmapped",
        text="写日报：x",
        dry_run=True,
    )
    assert out["code"] == "unmapped"
    assert out["ok"] is False
    reply = out["reply"]
    assert "映射" in reply
    assert "管理" in reply


def test_c10_admin_identity_api_roundtrip(monkeypatch):
    """admin 可维护 open_id ↔ username；非 admin 拒绝。"""
    import jwt
    from fastapi.testclient import TestClient

    from backend.config import settings
    from backend.main import app
    from backend.services.dev_users import ensure_department_test_user

    tid = _tid()
    admin_un = f"wr_adm_{uuid.uuid4().hex[:6]}"
    member_un = f"wr_mem_{uuid.uuid4().hex[:6]}"
    map_un = f"wr_imap_{uuid.uuid4().hex[:6]}"
    oid = f"ou_imap_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        admin_un, password="AdmMap!2026", department="财务部", roles=["admin"]
    )
    ensure_department_test_user(
        member_un, password="MemMap!2026", department="财务部", roles=[]
    )
    client = TestClient(app)
    admin_tok = jwt.encode({"sub": admin_un}, settings.auth_secret, algorithm="HS256")
    member_tok = jwt.encode({"sub": member_un}, settings.auth_secret, algorithm="HS256")
    try:
        denied = client.put(
            "/api/admin/feishu/identity",
            headers={"Authorization": f"Bearer {member_tok}"},
            json={"username": map_un, "feishu_open_id": oid},
        )
        assert denied.status_code == 403

        put = client.put(
            "/api/admin/feishu/identity",
            headers={"Authorization": f"Bearer {admin_tok}"},
            json={"username": map_un, "feishu_open_id": oid, "note": "c10"},
        )
        assert put.status_code == 200
        assert put.json()["ok"] is True
        assert put.json()["item"]["feishu_open_id"] == oid

        listed = client.get(
            "/api/admin/feishu/identity",
            headers={"Authorization": f"Bearer {admin_tok}"},
        )
        assert listed.status_code == 200
        items = listed.json()["items"]
        assert any(x["username"] == map_un and x["feishu_open_id"] == oid for x in items)
        assert get_username_by_open_id(tid, oid) == map_un

        deleted = client.delete(
            f"/api/admin/feishu/identity/{map_un}",
            headers={"Authorization": f"Bearer {admin_tok}"},
        )
        assert deleted.status_code == 200
        assert get_username_by_open_id(tid, oid) is None
    finally:
        cleanup_ephemeral_bot_identity(map_un, tid=tid)
        cleanup_ephemeral_bot_identity(admin_un, tid=tid)
        cleanup_ephemeral_bot_identity(member_un, tid=tid)
