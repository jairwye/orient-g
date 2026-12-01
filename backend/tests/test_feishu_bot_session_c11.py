"""1.2.4.c C11：私聊多轮会话 + 文本定稿 + 卡片动作（mock，无 live Hermes/飞书）。"""

from __future__ import annotations

import uuid

from backend.services.dev_users import ensure_department_test_user
from backend.services.feishu_bot_session import (
    get_session,
    mark_confirm_pending,
    reset_store_for_tests,
)
from backend.services.feishu_identity_map import upsert_mapping
from backend.services.feishu_work_report_bot import (
    build_confirm_interactive_card,
    handle_card_action,
    handle_im_message,
    is_continue_edit_intent,
    is_explicit_finalize_confirm,
    process_bot_hermes_job,
)
from backend.services.feishu_ws_gateway_core import map_card_action_trigger
from backend.tests.work_report_ephemeral_cleanup import (
    cleanup_ephemeral_bot_identity,
    tenant_id,
)

_PWD = "BotHermes!2026"


def _tid() -> str:
    return tenant_id()


def _live_bot_env(monkeypatch):
    from backend.config import settings

    monkeypatch.setattr(settings, "feishu_connection_mode", "websocket", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_id", "cli_test_bot", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_secret", "sec_test", raising=False)


def test_explicit_finalize_and_continue_phrases():
    assert is_explicit_finalize_confirm("定稿")
    assert is_explicit_finalize_confirm("确认定稿")
    assert is_explicit_finalize_confirm("可以定稿")
    assert not is_explicit_finalize_confirm("写日报：完成核对后定稿")
    assert is_continue_edit_intent("继续修改")
    assert not is_continue_edit_intent("继续修改日报正文如下")


def test_build_confirm_interactive_card_has_buttons():
    card = build_confirm_interactive_card(
        preview="- 竞品口径核对",
        report_id="wr_test_1",
        open_id="ou_abc",
        chat_id="oc_x",
        report_kind="personal_daily",
        period="2026-11-30",
    )
    assert card["header"]["title"]["content"]
    actions = card["elements"][1]["actions"]
    values = {a["value"]["action"] for a in actions}
    assert values == {"finalize", "continue_edit"}
    assert actions[0]["value"]["report_id"] == "wr_test_1"
    assert actions[0]["value"]["orientg"] == "work_report_confirm"


def test_map_card_action_trigger():
    raw = {
        "event": {
            "operator": {"open_id": "ou_card_1"},
            "action": {
                "value": {
                    "orientg": "work_report_confirm",
                    "action": "finalize",
                    "report_id": "wr_c1",
                    "chat_id": "oc_1",
                }
            },
            "context": {"open_chat_id": "oc_1"},
        }
    }
    mapped = map_card_action_trigger(raw)
    assert mapped is not None
    assert mapped["open_id"] == "ou_card_1"
    assert mapped["action"] == "finalize"
    assert mapped["report_id"] == "wr_c1"


def test_multi_turn_followup_without_write_keyword_schedules(monkeypatch):
    """活跃 collecting 会话下，无「日报」关键词的续写仍入队 Hermes。"""
    _live_bot_env(monkeypatch)
    reset_store_for_tests()
    tid = _tid()
    un = f"wr_c11_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c11_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    ensure_department_test_user(un, password=_PWD, department="财务部")

    from backend.services.feishu_bot_session import get_or_create_session

    sess = get_or_create_session(tid, open_id=oid, username=un, chat_id=None)
    sess.state = "collecting"
    sess.report_kind = "personal_daily"

    scheduled: list = []

    def _fake_schedule(fn, *args, **kwargs):
        scheduled.append((fn, args, kwargs))

    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        lambda *a, **k: {"ok": True},
    )

    try:
        out = handle_im_message(
            tid,
            open_id=oid,
            text="补充：风险无，下期签署协议",
            message_id="om_fu",
            dry_run=False,
            schedule_async=_fake_schedule,
            chat_type="p2p",
        )
        assert out["code"] == "ack_queued"
        assert len(scheduled) == 1
        assert scheduled[0][0] is process_bot_hermes_job
        assert scheduled[0][1][0] == tid
        assert scheduled[0][2].get("text") == "补充：风险无，下期签署协议"
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
        reset_store_for_tests()


def test_text_finalize_calls_orchestrator(monkeypatch):
    _live_bot_env(monkeypatch)
    reset_store_for_tests()
    tid = _tid()
    un = f"wr_c11f_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c11f_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    ensure_department_test_user(un, password=_PWD, department="财务部")

    from backend.services.feishu_bot_session import get_or_create_session

    sess = get_or_create_session(tid, open_id=oid, username=un)
    mark_confirm_pending(
        sess, draft_report_id="wr_pending_1", report_kind="personal_daily", period="2026-11-30"
    )

    called: list[tuple] = []

    def _fake_finalize(tenant, username, report_id):
        called.append((tenant, username, report_id))
        return {
            "report_id": report_id,
            "status": "finalized",
            "title": "飞书写报",
            "report_kind": "personal_daily",
            "period": "2026-11-30",
            "feishu_url": "https://feishu.example/doc/x",
            "owner_username": username,
        }

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.finalize",
        _fake_finalize,
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.public_card",
        lambda row: {
            "report_id": row["report_id"],
            "title": row.get("title"),
            "feishu_url": row.get("feishu_url"),
            "status": row.get("status"),
        },
    )
    sent: list[str] = []
    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        lambda open_id, text_body, **k: sent.append(text_body) or {"ok": True},
    )

    try:
        out = handle_im_message(
            tid,
            open_id=oid,
            text="确认定稿",
            message_id="om_fin",
            dry_run=False,
            schedule_async=lambda *a, **k: (_ for _ in ()).throw(AssertionError("no hermes")),
            chat_type="p2p",
        )
        assert out["ok"] is True
        assert out["code"] == "finalized"
        assert out.get("finalize") is True
        assert called == [(tid, un, "wr_pending_1")]
        assert any("已定稿" in s for s in sent)
        sess2 = get_session(tid, oid)
        assert sess2 is not None
        assert sess2.state == "finalized"
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
        reset_store_for_tests()


def test_no_auto_finalize_on_draft_save(monkeypatch):
    """草稿落库后仍 finalize=False，会话进入 confirm_pending。"""
    _live_bot_env(monkeypatch)
    reset_store_for_tests()
    tid = _tid()
    un = f"wr_c11d_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c11d_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    ensure_department_test_user(un, password=_PWD, department="财务部")

    hermes_reply = (
        "<!-- orientg:work_report_confirm -->\n"
        "## 本期进展\n- 完成竞品半年报口径核对\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署\n"
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: {
            "ok": True,
            "reply": hermes_reply,
            "hermes_session_id": "sess_c11",
        },
    )
    interactive_calls: list = []

    def _fake_interactive(open_id, card, **k):
        interactive_calls.append(card)
        return {"ok": True, "msg_type": "interactive"}

    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        lambda *a, **k: {"ok": True},
    )
    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_interactive",
        _fake_interactive,
    )

    out: dict = {}
    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="写日报：完成竞品半年报口径核对",
            message_id="om_d",
            dry_run=False,
        )
        assert out.get("finalize") is not True
        assert out["code"] == "draft_saved"
        assert out.get("report", {}).get("report_id")
        sess = get_session(tid, oid)
        assert sess is not None
        assert sess.state == "confirm_pending"
        assert sess.draft_report_id == out["report"]["report_id"]
        assert len(interactive_calls) == 1
        assert "确认定稿" in str(interactive_calls[0])
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
        reset_store_for_tests()


def test_card_action_finalize(monkeypatch):
    _live_bot_env(monkeypatch)
    reset_store_for_tests()
    tid = _tid()
    un = f"wr_c11c_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c11c_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    from backend.services.feishu_bot_session import get_or_create_session

    sess = get_or_create_session(tid, open_id=oid, username=un)
    mark_confirm_pending(sess, draft_report_id="wr_card_1")

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.finalize",
        lambda t, u, r: {
            "report_id": r,
            "status": "finalized",
            "title": "t",
            "feishu_url": "",
            "owner_username": u,
        },
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.public_card",
        lambda row: {"report_id": row["report_id"], "status": "finalized", "title": "t"},
    )
    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        lambda *a, **k: {"ok": True},
    )

    try:
        out = handle_card_action(
            tid, open_id=oid, action="finalize", report_id="wr_card_1", dry_run=False
        )
        assert out["ok"] is True
        assert out.get("finalize") is True
        assert out.get("toast", {}).get("type") == "success"
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
        reset_store_for_tests()


def test_hermes_receives_prior_history(monkeypatch):
    _live_bot_env(monkeypatch)
    reset_store_for_tests()
    tid = _tid()
    un = f"wr_c11h_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c11h_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    from backend.services.feishu_bot_session import get_or_create_session

    sess = get_or_create_session(tid, open_id=oid, username=un)
    sess.append_turn("user", "写日报：推进口径")
    sess.append_turn("assistant", "请补充风险？")

    seen: dict = {}

    def _fake_hermes(**kwargs):
        seen["history"] = kwargs.get("history")
        return {
            "ok": True,
            "reply": "请再补充跨期重点。",
            "hermes_session_id": "hs_multi",
        }

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        _fake_hermes,
    )
    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        lambda *a, **k: {"ok": True},
    )

    try:
        process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="风险无",
            dry_run=False,
        )
        hist = seen.get("history") or []
        assert any("推进口径" in (t.get("content") or "") for t in hist)
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
        reset_store_for_tests()


def test_followup_without_confirm_draft_keeps_confirm_pending(monkeypatch):
    """浏览器联调回归：已 confirm_pending 后，追问轮（无新确认稿）不得丢掉 draft_report_id，
    否则文本「定稿」会 no_pending_draft（KB 里仍有草稿）。"""
    _live_bot_env(monkeypatch)
    reset_store_for_tests()
    tid = _tid()
    un = f"wr_c11k_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c11k_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)
    ensure_department_test_user(un, password=_PWD, department="财务部")

    from backend.services.feishu_bot_session import get_or_create_session

    sess = get_or_create_session(tid, open_id=oid, username=un)
    mark_confirm_pending(
        sess, draft_report_id="wr_keep_1", report_kind="personal_daily", period="2026-11-30"
    )

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: {
            "ok": True,
            "reply": "请再确认一下跨期负责人？",  # 无 ## 本期进展 确认稿
            "hermes_session_id": "hs_ask",
        },
    )
    monkeypatch.setattr(
        "backend.services.feishu_due_push.send_feishu_text",
        lambda *a, **k: {"ok": True},
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.finalize",
        lambda t, u, r: {
            "report_id": r,
            "status": "finalized",
            "title": "t",
            "owner_username": u,
        },
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.public_card",
        lambda row: {"report_id": row["report_id"], "status": "finalized", "title": "t"},
    )

    try:
        process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="补充：跨期签署协议跟进中。",
            dry_run=False,
        )
        sess2 = get_session(tid, oid)
        assert sess2 is not None
        assert sess2.state == "confirm_pending"
        assert sess2.draft_report_id == "wr_keep_1"

        out = handle_im_message(
            tid,
            open_id=oid,
            text="定稿",
            dry_run=False,
            schedule_async=lambda *a, **k: (_ for _ in ()).throw(AssertionError("no hermes")),
            chat_type="p2p",
        )
        assert out.get("ok") is True
        assert out.get("finalize") is True
        assert out.get("code") == "finalized"
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
        reset_store_for_tests()
