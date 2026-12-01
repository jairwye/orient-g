"""1.2.4.a public_card 会话桥与 SSE 解析。"""

from __future__ import annotations

from backend.services.work_report_card_bridge import (
    extract_card_from_tool_calls,
    remember,
    reset_for_tests,
    resolve_public_card_for_sse,
    take,
)


def setup_function():
    reset_for_tests()


def test_remember_take_roundtrip():
    card = {
        "title": "今日日报",
        "report_kind": "personal_daily",
        "period": "2026-10-29",
        "status": "finalized",
        "doc_id": "d1",
        "report_id": "r1",
    }
    remember("sess-a", card)
    got = take("sess-a")
    assert got == card
    assert take("sess-a") is None


def test_resolve_prefers_existing_then_session_then_tool_calls():
    remember(
        "s1",
        {"title": "from_session", "report_kind": "personal_daily", "status": "draft"},
    )
    from_session = resolve_public_card_for_sse(hermes_session_key="s1")
    assert from_session and from_session["title"] == "from_session"

    existing = {"title": "existing", "status": "finalized"}
    assert resolve_public_card_for_sse(existing=existing)["title"] == "existing"

    tools = [
        {
            "name": "orientg_work_report_submit",
            "result": {
                "ok": True,
                "card": {
                    "title": "部门周报",
                    "report_kind": "dept_weekly",
                    "status": "submitted",
                },
            },
        }
    ]
    assert extract_card_from_tool_calls(tools)["title"] == "部门周报"
    assert resolve_public_card_for_sse(tool_calls=tools)["status"] == "submitted"
