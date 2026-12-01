"""汇报助理 Hermes 作用域：skill 白名单 / 汇报 folder RAG / 写回合默认 skip prefetch。"""

from __future__ import annotations

from backend.services.work_report_agent_scope import (
    WORK_REPORT_SKILL_ID,
    apply_work_report_scope_fields,
    is_work_report_assistant,
    is_work_report_history_intent,
    resolve_work_report_agent_scope,
)


def test_is_work_report_assistant_aliases():
    assert is_work_report_assistant(assistant="report")
    assert is_work_report_assistant(assistant="work_report")
    assert is_work_report_assistant(mode="work_report")
    assert not is_work_report_assistant(assistant=None, mode=None)
    assert not is_work_report_assistant(assistant="agent")
    assert not is_work_report_assistant(mode="standard")


def test_history_intent_detects_explicit_history_not_gap_none():
    assert is_work_report_history_intent("对照一下上周日报")
    assert is_work_report_history_intent("查一下历史进展")
    assert not is_work_report_history_intent("无")
    assert not is_work_report_history_intent("签署完成了合同")
    assert not is_work_report_history_intent("")


def test_history_intent_detects_date_lookup_phrasing():
    """「10月29的日报写了些啥」类查阅句须开 folder prefetch，勿当写报。"""
    assert is_work_report_history_intent("10月29的日报写了些啥")
    assert is_work_report_history_intent("10月29日日报写了什么")
    assert is_work_report_history_intent("2026-10-29 的日报内容")
    assert is_work_report_history_intent("看看上周周报写了啥")
    assert is_work_report_history_intent("那篇日报写了哪些")
    assert not is_work_report_history_intent("今日竞品分析做完了")
    assert not is_work_report_history_intent("继续写日报")


def test_resolve_forces_single_skill_and_empty_kb_without_folders(monkeypatch):
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_folder_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_collection_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.services.work_report_agent_scope.resolve_runtime_work_report_folder_ids",
        lambda **_kw: [],
    )
    scope = resolve_work_report_agent_scope(
        requested_skills=["skill.finance.annual_report.v1", WORK_REPORT_SKILL_ID],
        kb_scope={
            "selected_folder_ids": ["folder-competitor"],
            "selected_collection_ids": ["col-x"],
            "selected_table_ids": ["t1"],
        },
        attached_doc_ids=["doc-1"],
    )
    assert scope.enabled_skills == [WORK_REPORT_SKILL_ID]
    assert scope.attached_doc_ids == []
    # 非 f_wr_* 的客户端 folder 被拒绝
    assert scope.kb_scope["selected_folder_ids"] == []
    assert scope.kb_scope["selected_collection_ids"] == []
    assert scope.skip_kb_prefetch is True
    assert scope.agent_mode == "standard"
    assert scope.allow_kb_write is False


def test_resolve_keeps_folders_but_skips_prefetch_on_write_turn(monkeypatch):
    """有汇报 folder 时仍挂载 scope，但写回合（无历史意图）默认跳过 prefetch。"""
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_folder_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_collection_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.services.work_report_agent_scope.resolve_runtime_work_report_folder_ids",
        lambda **_kw: ["f_wr_daily_u1", "f_wr_period_u1"],
    )
    scope = resolve_work_report_agent_scope(
        requested_skills=["skill.other.v1"],
        kb_scope={"selected_folder_ids": ["f_wr_daily_u1", "ignored-other"]},
        attached_doc_ids=["ignored-doc"],
        tenant_id="tenant1",
        username="u1",
        user_text="无",
    )
    assert scope.enabled_skills == [WORK_REPORT_SKILL_ID]
    assert scope.kb_scope["selected_folder_ids"] == ["f_wr_daily_u1"]
    assert scope.kb_scope["selected_collection_ids"] == []
    assert scope.skip_kb_prefetch is True
    assert scope.attached_doc_ids == []


def test_resolve_enables_prefetch_on_history_intent(monkeypatch):
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_folder_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_collection_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.services.work_report_agent_scope.resolve_runtime_work_report_folder_ids",
        lambda **_kw: ["f_wr_daily_u1", "f_wr_period_u1"],
    )
    scope = resolve_work_report_agent_scope(
        requested_skills=["skill.other.v1"],
        kb_scope={"selected_folder_ids": ["f_wr_daily_u1"]},
        tenant_id="tenant1",
        username="u1",
        user_text="对照一下上周日报里的跨期",
    )
    assert scope.skip_kb_prefetch is False


def test_resolve_enable_kb_prefetch_flag_overrides(monkeypatch):
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_folder_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_collection_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.services.work_report_agent_scope.resolve_runtime_work_report_folder_ids",
        lambda **_kw: ["f_wr_daily_u1"],
    )
    on = resolve_work_report_agent_scope(
        kb_scope={"selected_folder_ids": ["f_wr_daily_u1"]},
        tenant_id="t",
        username="u1",
        user_text="无",
        enable_kb_prefetch=True,
    )
    assert on.skip_kb_prefetch is False
    off = resolve_work_report_agent_scope(
        kb_scope={"selected_folder_ids": ["f_wr_daily_u1"]},
        tenant_id="t",
        username="u1",
        user_text="查一下历史",
        enable_kb_prefetch=False,
    )
    assert off.skip_kb_prefetch is True


def test_resolve_keeps_dedicated_kb_but_skips_prefetch_by_default(monkeypatch):
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_folder_ids",
        "wr-folder-1, wr-folder-2",
        raising=False,
    )
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_collection_ids",
        "wr-col",
        raising=False,
    )
    monkeypatch.setattr(
        "backend.services.work_report_agent_scope.resolve_runtime_work_report_folder_ids",
        lambda **_kw: [],
    )
    scope = resolve_work_report_agent_scope(
        requested_skills=["skill.other.v1"],
        kb_scope={"selected_folder_ids": ["ignored"]},
        attached_doc_ids=["ignored-doc"],
        user_text="签署了合同",
    )
    assert scope.enabled_skills == [WORK_REPORT_SKILL_ID]
    assert scope.kb_scope["selected_folder_ids"] == ["wr-folder-1", "wr-folder-2"]
    assert scope.kb_scope["selected_collection_ids"] == ["wr-col"]
    assert scope.skip_kb_prefetch is True
    assert scope.attached_doc_ids == []


def test_apply_fields_passthrough_when_not_report():
    out = apply_work_report_scope_fields(
        assistant=None,
        mode=None,
        enabled_skills=["skill.a.v1"],
        kb_scope={"selected_folder_ids": ["f1"]},
        attached_doc_ids=["d1"],
        agent_mode="deep",
        allow_kb_write=True,
    )
    assert out["work_report_scoped"] is False
    assert out["enabled_skills"] == ["skill.a.v1"]
    assert out["allow_kb_write"] is True
    assert out["skip_kb_prefetch"] is False


def test_apply_fields_scopes_on_assistant_report(monkeypatch):
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_folder_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.config.settings.work_report_kb_collection_ids",
        None,
        raising=False,
    )
    monkeypatch.setattr(
        "backend.services.work_report_agent_scope.resolve_runtime_work_report_folder_ids",
        lambda **_kw: [],
    )
    out = apply_work_report_scope_fields(
        assistant="report",
        mode=None,
        enabled_skills=["skill.finance.annual_report.v1", "skill.data_parse.excel.v1"],
        kb_scope={"selected_folder_ids": ["competitor"]},
        attached_doc_ids=["x"],
        agent_mode="deep",
        allow_kb_write=True,
        user_text="无",
    )
    assert out["work_report_scoped"] is True
    assert out["enabled_skills"] == [WORK_REPORT_SKILL_ID]
    assert out["skip_kb_prefetch"] is True
    assert out["allow_kb_write"] is False
    assert out["agent_mode"] == "standard"
    assert out["attached_doc_ids"] == []
