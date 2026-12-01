"""
汇报助理（assistant=report / mode=work_report）对 Agent/Hermes 请求的作用域收敛。

目标：仍走 Hermes 对话，但只挂载汇报 Skill；RAG 仅限汇报 folder_ids（bootstrap / ensure）；
不注入工作流；禁止全库 prefetch / 无关 collection。
**写回合默认 skip_kb_prefetch**：避免历史空模板 doc_chunk 污染进行中草稿（RAG contamination）。
仅当用户显式问历史/往期时才打开 folder prefetch。
落库权威为 UI HTTP `/api/work-reports`（编排器）；MCP work_report_* 可白名单存在但不作 UI 主路径。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

WORK_REPORT_SKILL_ID = "skill.finance.work_report.v1"
WORK_REPORT_ASSISTANT_VALUES = frozenset({"report", "work_report"})
WORK_REPORT_MODE_VALUES = frozenset({"work_report"})

# Hermes 侧若仍暴露 MCP：强烈建议仅这些写/读汇报工具；禁止全库 ask/写
WORK_REPORT_MCP_ALLOWLIST = frozenset(
    {
        "orientg_work_report_save_draft",
        "orientg_work_report_finalize",
        "orientg_work_report_submit",
        "orientg_work_report_list",
        "orientg_work_report_get",
        "orientg_work_report_synthesize_personal_weekly",
        "orientg_work_report_synthesize_personal_monthly",
        "orientg_work_report_synthesize_dept_weekly",
    }
)

# 显式历史意图才允许汇报 folder prefetch（写回合默认关）
# 含日期查阅：「10月29的日报写了些啥」；不含单纯「继续写日报」
_HISTORY_INTENT_RE = re.compile(
    r"(历史|往期|往年|上周|上月|上期|以前|之前的|对照.*(日报|周报|月报)|"
    r"参考.*(日报|周报|月报|历史)|查(一下)?.*(历史|以前|往期)|"
    r"过去的汇报|回顾.*(报|进展)|上次写的|前几日|前几天|"
    r"写了些啥|写了什么|写了啥|写了哪些|"
    r"((?:\d{4}[-/年])?\d{1,2}月\d{1,2}日?|\d{4}-\d{2}-\d{2}).{0,24}(日报|周报|月报)|"
    r"(日报|周报|月报).{0,24}(写了|内容|查一下|看看|回顾|啥|什么)|"
    r"(查一下|看看|回顾|内容).{0,24}(日报|周报|月报)|"
    r"那[篇天日].{0,8}(日报|周报|月报))",
    re.IGNORECASE,
)

# 「继续写日报」等开写口令：即使含「日报」也不算历史查阅
_HISTORY_WRITE_START_RE = re.compile(
    r"^(继续)?(写|开始写|来写)(今日|今天|本周|本月)?(日|周|月)?报",
)


def is_work_report_assistant(
    *,
    assistant: str | None = None,
    mode: str | None = None,
) -> bool:
    a = (assistant or "").strip().lower()
    m = (mode or "").strip().lower()
    return a in WORK_REPORT_ASSISTANT_VALUES or m in WORK_REPORT_MODE_VALUES


def is_work_report_history_intent(text: str | None) -> bool:
    """用户是否在显式问历史/往期（可开 folder prefetch）；短答「无」等不算。"""
    t = (text or "").strip()
    if not t or len(t) <= 2:
        return False
    if _HISTORY_WRITE_START_RE.search(t):
        return False
    return bool(_HISTORY_INTENT_RE.search(t))


def _split_csv_ids(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [p.strip() for p in str(raw).split(",") if p.strip()]


def _as_folder_ids(kb_scope: Any) -> list[str]:
    if kb_scope is None:
        return []
    if isinstance(kb_scope, dict):
        raw = kb_scope.get("selected_folder_ids") or []
    else:
        raw = getattr(kb_scope, "selected_folder_ids", None) or []
    return [str(x).strip() for x in raw if str(x).strip()]


def configured_work_report_kb_scope() -> dict[str, list[str]]:
    """可选专用汇报 KB（env）；未配置则空。"""
    from backend.config import settings

    folder_ids = _split_csv_ids(getattr(settings, "work_report_kb_folder_ids", None))
    collection_ids = _split_csv_ids(getattr(settings, "work_report_kb_collection_ids", None))
    return {
        "selected_folder_ids": folder_ids,
        "selected_collection_ids": collection_ids,
        "selected_table_ids": [],
    }


def resolve_runtime_work_report_folder_ids(
    *,
    tenant_id: str | None,
    username: str | None,
) -> list[str]:
    """从 ensure/bootstrap 解析会话可 RAG 的 folder_ids（失败则空）。"""
    tid = (tenant_id or "").strip()
    un = (username or "").strip()
    if not tid or not un:
        return []
    try:
        from backend.services.work_report_folders import bootstrap_work_report_assistant

        boot = bootstrap_work_report_assistant(tid, un)
        return list((boot.get("kb_scope") or {}).get("selected_folder_ids") or [])
    except Exception:
        return []


@dataclass(frozen=True)
class WorkReportAgentScope:
    enabled_skills: list[str]
    kb_scope: dict[str, list[str]]
    attached_doc_ids: list[str]
    skip_kb_prefetch: bool
    agent_mode: str
    allow_kb_write: bool


def resolve_work_report_agent_scope(
    *,
    requested_skills: list[str] | None = None,
    kb_scope: dict[str, list[str]] | Any | None = None,
    attached_doc_ids: list[str] | None = None,
    tenant_id: str | None = None,
    username: str | None = None,
    user_text: str | None = None,
    enable_kb_prefetch: bool | None = None,
) -> WorkReportAgentScope:
    """
    收敛：
    - enabled_skills → 仅 work_report skill
    - kb_scope → 仅汇报 folder_ids（runtime bootstrap ∩ 客户端传入；或 env 专用库）
      忽略客户端随意勾选的 collection/table（防全库）
    - attached_doc_ids → 清空
    - skip_kb_prefetch → **写回合默认 True**（即使有汇报 folder）；仅当
      enable_kb_prefetch=True 或用户显式历史意图，且确有 folder/专用库时才 False
    - agent_mode → standard
    - allow_kb_write → False（落库走 HTTP 编排器；勿依赖 MCP 写库）
    """
    dedicated = configured_work_report_kb_scope()
    runtime_folders = resolve_runtime_work_report_folder_ids(
        tenant_id=tenant_id, username=username
    )
    client_folders = _as_folder_ids(kb_scope)

    folder_ids: list[str] = []
    if runtime_folders:
        allowed = set(runtime_folders)
        # 客户端传入的 folder 必须落在 runtime 白名单（防扩大到无关库）
        if client_folders:
            folder_ids = [f for f in client_folders if f in allowed] or list(runtime_folders)
        else:
            folder_ids = list(runtime_folders)
    elif dedicated.get("selected_folder_ids"):
        folder_ids = list(dedicated["selected_folder_ids"])
    elif client_folders:
        # bootstrap / env 皆空时：仅接受形如 f_wr_* 的汇报目录，拒绝任意 KB
        folder_ids = [
            f for f in client_folders if f.startswith("f_wr_daily_") or f.startswith("f_wr_period_")
        ]

    # 汇报助理禁止挂载 env collection 以外的客户端 collection；env 可选叠加
    collection_ids = list(dedicated.get("selected_collection_ids") or [])

    has_scope = bool(folder_ids or collection_ids)
    want_prefetch = False
    if enable_kb_prefetch is True:
        want_prefetch = True
    elif enable_kb_prefetch is False:
        want_prefetch = False
    else:
        want_prefetch = is_work_report_history_intent(user_text)

    skills_in = [str(x).strip() for x in (requested_skills or []) if str(x).strip()]
    _ = skills_in
    _ = attached_doc_ids
    return WorkReportAgentScope(
        enabled_skills=[WORK_REPORT_SKILL_ID],
        kb_scope={
            "selected_folder_ids": folder_ids,
            "selected_collection_ids": collection_ids,
            "selected_table_ids": [],
        },
        attached_doc_ids=[],
        skip_kb_prefetch=not (has_scope and want_prefetch),
        agent_mode="standard",
        allow_kb_write=False,
    )


def apply_work_report_scope_fields(
    *,
    assistant: str | None,
    mode: str | None,
    enabled_skills: list[str] | None,
    kb_scope: Any,
    attached_doc_ids: list[str] | None,
    agent_mode: str | None,
    allow_kb_write: bool,
    tenant_id: str | None = None,
    username: str | None = None,
    user_text: str | None = None,
    enable_kb_prefetch: bool | None = None,
) -> dict[str, Any]:
    """返回可 merge 回 AgentChatBody 的字段；非汇报助理则原样透传关键字段。"""
    if not is_work_report_assistant(assistant=assistant, mode=mode):
        return {
            "enabled_skills": enabled_skills,
            "kb_scope": kb_scope,
            "attached_doc_ids": attached_doc_ids,
            "agent_mode": agent_mode,
            "allow_kb_write": allow_kb_write,
            "work_report_scoped": False,
            "skip_kb_prefetch": False,
        }
    scope = resolve_work_report_agent_scope(
        requested_skills=enabled_skills,
        kb_scope=kb_scope,
        attached_doc_ids=attached_doc_ids,
        tenant_id=tenant_id,
        username=username,
        user_text=user_text,
        enable_kb_prefetch=enable_kb_prefetch,
    )
    return {
        "enabled_skills": scope.enabled_skills,
        "kb_scope": scope.kb_scope,
        "attached_doc_ids": scope.attached_doc_ids,
        "agent_mode": scope.agent_mode,
        "allow_kb_write": scope.allow_kb_write,
        "work_report_scoped": True,
        "skip_kb_prefetch": scope.skip_kb_prefetch,
        "mcp_tool_allowlist": sorted(WORK_REPORT_MCP_ALLOWLIST),
    }
