"""
Agent 页 API：网关 → Hermes 内网 HTTP（HERMES_ENABLED 时）。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Literal

from fastapi.responses import StreamingResponse

from backend.services.agent_kb_fast_path import (
    comparison_answer_addon,
    fast_path_answer_addon,
    finalize_fast_path_reply,
    stream_kb_fast_path_events,
)
from backend.services.agent_hermes_tier_policy import patch_prefetch_system_message
from backend.services.agent_kb_router import (
    AgentRoute,
    kb_ask_budget_for_route,
    resolve_agent_route,
    route_to_agent_tier,
)
from backend.services.evidence_pack import pack_summary_for_sse
from backend.services.agent_kb_prefetch import (
    last_user_query,
    prefetch_kb_context,
    should_prefetch_kb,
    synthesize_kb_reply,
)

import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from backend.config import settings
from backend.services import orientg_mcp_tools as mcp_tools
from backend.services.agent_run_registry import cancel as cancel_agent_run
from backend.services.agent_run_registry import pop_hermes_run_id
from backend.services.agent_run_registry import register as register_agent_run
from backend.services.agent_run_registry import unregister as unregister_agent_run
from backend.services.hermes_client import (
    HermesClientError,
    HermesDisabledError,
    run_agent_chat,
    stop_hermes_run,
    stream_agent_chat,
)
from backend.services.hermes_settings import diagnose_hermes
from backend.services.knowledge_acl import load_fixtures

router = APIRouter()
_logger = logging.getLogger("agent")


def _skill_addon_for_route(user_query: str, route: AgentRoute) -> str:
    """Hermes 失败回退本地综合时，按路由套用对应 tier 规制。"""
    if route == AgentRoute.fast:
        return fast_path_answer_addon(user_query)
    if route == AgentRoute.hermes_full:
        return comparison_answer_addon(user_query, tier="full")
    return comparison_answer_addon(user_query, tier="lite")
ALGORITHM = "HS256"


def _route_response_meta(route: AgentRoute, prefetch_result: dict[str, Any] | None) -> dict[str, Any]:
    pack = (prefetch_result or {}).get("evidence_pack") if prefetch_result else None
    return {
        "agent_route": route.value,
        "agent_tier": route_to_agent_tier(route),
        "evidence_pack": pack_summary_for_sse(pack if isinstance(pack, dict) else None),
    }


def _attach_public_card(
    evt: dict[str, Any],
    *,
    hermes_session_key: str | None = None,
) -> dict[str, Any]:
    """done 事件附带 1.2.4.a 汇报结果卡（MCP publish / tool_calls.card）。"""
    if evt.get("type") != "done":
        return evt
    from backend.services.work_report_card_bridge import resolve_public_card_for_sse

    sk = (
        hermes_session_key
        or evt.get("hermes_session_id")
        or evt.get("orientg_hermes_session_key")
        or ""
    )
    existing = evt.get("public_card") if isinstance(evt.get("public_card"), dict) else None
    if not existing and isinstance(evt.get("card"), dict):
        existing = evt.get("card")
    card = resolve_public_card_for_sse(
        hermes_session_key=str(sk) if sk else None,
        tool_calls=evt.get("tool_calls") if isinstance(evt.get("tool_calls"), list) else None,
        existing=existing,
    )
    if card:
        return {**evt, "public_card": card}
    return evt


def _get_token_from_request(request: Request) -> str | None:
    auth = request.headers.get("Authorization") or ""
    if auth.startswith("Bearer "):
        t = auth[7:].strip()
        if t:
            return t
    return request.headers.get("X-Auth-Token") or None


def _get_username_from_request(request: Request) -> str | None:
    token = _get_token_from_request(request)
    if not token:
        return None
    try:
        payload = jwt.decode(token, settings.auth_secret, algorithms=[ALGORITHM])
        return (payload.get("sub") or "").strip() or None
    except Exception:
        return None


class ChatMessage(BaseModel):
    role: Literal["user", "assistant", "system"]
    content: str


class KbScope(BaseModel):
    selected_collection_ids: list[str] | None = None
    selected_table_ids: list[str] | None = None
    selected_folder_ids: list[str] | None = None


class AgentChatBody(BaseModel):
    messages: list[ChatMessage]
    kb_scope: KbScope | None = None
    attached_doc_ids: list[str] | None = None
    allow_kb_write: bool = False
    hermes_session_id: str | None = None
    orientg_chat_session_id: str | None = Field(
        default=None,
        description="Orient-G 智能体侧栏会话 id；用于稳定绑定 Hermes session（按用户隔离）",
    )
    enabled_skills: list[str] | None = None
    model: str | None = None
    agent_mode: Literal["auto", "fast", "standard", "deep"] | None = "standard"
    # 汇报助理作用域：report / work_report → 仅 work_report skill、空/专用 KB、跳过无关 prefetch
    assistant: Literal["report", "work_report"] | None = None
    # 与 assistant 等价别名（mode=work_report）；勿与 agent_mode 混淆
    mode: Literal["work_report"] | None = None


class AgentCancelBody(BaseModel):
    run_id: str = Field(..., min_length=1, max_length=128)


def _normalized_agent_mode(body: AgentChatBody) -> str:
    mode = (body.agent_mode or "standard").strip().lower()
    if mode not in ("auto", "fast", "standard", "deep"):
        return "standard"
    return mode


def _last_user_text_from_agent_body(body: AgentChatBody) -> str:
    for m in reversed(body.messages or []):
        content = (m.content or "").strip()
        if m.role == "user" and content:
            return content
    return ""


def _apply_work_report_assistant_scope(
    body: AgentChatBody,
    *,
    username: str | None = None,
    tenant_id: str | None = None,
) -> tuple[AgentChatBody, bool]:
    """
    汇报助理：强制 skill 白名单 + 汇报 folder RAG scope + 禁止客户端扩大到全库。
    写回合默认 skip_kb_prefetch；仅显式历史意图才开 folder prefetch。
    返回 (可能已改写的 body, skip_kb_prefetch)。
    """
    from backend.services.work_report_agent_scope import apply_work_report_scope_fields, is_work_report_assistant

    if not is_work_report_assistant(assistant=body.assistant, mode=body.mode):
        return body, False
    scoped = apply_work_report_scope_fields(
        assistant=body.assistant,
        mode=body.mode,
        enabled_skills=body.enabled_skills,
        kb_scope=body.kb_scope,
        attached_doc_ids=body.attached_doc_ids,
        agent_mode=body.agent_mode,
        allow_kb_write=body.allow_kb_write,
        tenant_id=tenant_id,
        username=username,
        user_text=_last_user_text_from_agent_body(body),
    )
    kb_raw = scoped.get("kb_scope") or {}
    if isinstance(kb_raw, KbScope):
        kb_model = kb_raw
    else:
        kb_model = KbScope(
            selected_collection_ids=list(kb_raw.get("selected_collection_ids") or []),
            selected_table_ids=list(kb_raw.get("selected_table_ids") or []),
            selected_folder_ids=list(kb_raw.get("selected_folder_ids") or []),
        )
    patched = body.model_copy(
        update={
            "enabled_skills": scoped["enabled_skills"],
            "kb_scope": kb_model,
            "attached_doc_ids": scoped["attached_doc_ids"],
            "agent_mode": scoped["agent_mode"],
            "allow_kb_write": scoped["allow_kb_write"],
        }
    )
    return patched, bool(scoped.get("skip_kb_prefetch"))


def _work_report_dated_history_plan(
    *,
    body: AgentChatBody,
    tenant_id: str,
    username: str,
    user_text: str,
):
    """汇报助理 dated 历史：index/period 权威计划；非汇报或无日期则 None。"""
    from backend.services.work_report_agent_scope import is_work_report_assistant
    from backend.services.work_report_history_lookup import plan_dated_history_retrieval
    from backend.services.work_report_orchestrator import list_reports

    if not is_work_report_assistant(assistant=body.assistant, mode=body.mode):
        return None
    if not (user_text or "").strip():
        return None
    try:
        rows = list_reports(tenant_id, username, limit=80)
    except Exception:
        rows = []
    return plan_dated_history_retrieval(user_text=user_text, index_rows=rows)


def _inject_work_report_period_authority(
    messages: list[dict[str, str]],
    prefetch_result: dict[str, Any] | None,
    dated_plan,
    *,
    index_rows: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, str]], dict[str, Any] | None]:
    """注入 period 权威 system，并过滤 dated prefetch 证据。"""
    if dated_plan is None:
        return messages, prefetch_result
    from backend.services.work_report_history_lookup import apply_dated_history_to_prefetch

    return apply_dated_history_to_prefetch(
        user_text="",
        index_rows=index_rows,
        prefetch_result=prefetch_result,
        messages=messages,
        plan=dated_plan,
    )[:2]


def _effective_allow_kb_write(body: AgentChatBody) -> bool:
    """写库仅深度模式且用户显式开启 allow_kb_write。"""
    if not body.allow_kb_write:
        return False
    return _normalized_agent_mode(body) == "deep"


def _assert_agent_stream_client(request: Request, *, has_kb_scope: bool) -> None:
    if not has_kb_scope or not getattr(settings, "agent_require_run_id", False):
        return
    run_id = (request.headers.get("X-Agent-Run-Id") or "").strip()
    if not run_id:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "agent_run_id_required",
                "message": "带知识库范围的 Agent 流式请求须携带 X-Agent-Run-Id",
            },
        )


def _resolve_route_for_body(
    *,
    body: AgentChatBody,
    messages: list[dict[str, str]],
    kb_scope_payload: dict[str, list[str]],
    attached: list[str],
    prefetch_result: dict[str, Any] | None,
) -> tuple[AgentRoute, int | None]:
    has_kb = should_prefetch_kb(kb_scope_payload, attached_doc_ids=attached)
    route = resolve_agent_route(
        user_query=last_user_query(messages),
        agent_mode=_normalized_agent_mode(body),
        allow_kb_write=_effective_allow_kb_write(body),
        has_kb_scope=has_kb,
        prefetch_result=prefetch_result,
        hermes_configured=settings.hermes_configured,
    )
    return route, kb_ask_budget_for_route(route)


def _dev_mock_agent_chat(
    *,
    user_token: str,
    messages: list[dict[str, str]],
    kb_scope_payload: dict[str, list[str]],
    attached_doc_ids: list[str],
    hermes_session_id: str | None,
) -> dict[str, Any]:
    """
    开发机（无 Docker/Hermes）：直接调用 orientg MCP 工具，模拟 Agent 一次 tool 回合。
    不替代生产 Hermes 编排，仅用于 Windows 本地验 MCP + /agent UI。
    """
    query = ""
    for m in reversed(messages):
        if m.get("role") == "user":
            query = (m.get("content") or "").strip()
            break
    cols = list(kb_scope_payload.get("selected_collection_ids") or [])
    if not cols and not attached_doc_ids:
        cols = ["c_finance_public_1"]
    ask_res = mcp_tools.orientg_kb_ask(
        user_token,
        query,
        selected_collection_ids=cols or None,
        selected_table_ids=kb_scope_payload.get("selected_table_ids") or None,
        attached_doc_ids=attached_doc_ids or None,
    )
    list_res = mcp_tools.orientg_kb_list_docs(user_token, limit=5)
    tool_calls = [
        {"name": "orientg_kb_ask", "status": "ok" if ask_res.get("ok") else "denied", "result": ask_res},
        {"name": "orientg_kb_list_docs", "status": "ok", "result": {"count": len(list_res.get("items") or [])}},
    ]
    if ask_res.get("ok"):
        reply = (ask_res.get("reply") or "").strip() or "（检索无摘要文本）"
        cites = ask_res.get("citations") or []
        if cites:
            reply += f"\n\n（共 {len(cites)} 条引用，见 tool_calls）"
    else:
        reply = f"[开发 mock] MCP 检索未通过：{ask_res.get('reason') or 'unknown'}"
    sid = hermes_session_id or "dev_mock_session"
    return {
        "reply": reply,
        "tool_calls": tool_calls,
        "hermes_session_id": sid,
        "artifacts": [],
        "dev_mock": True,
    }


@router.get("/status")
def agent_status():
    diag = diagnose_hermes()
    return {
        **diag,
        "searxng_enabled": bool(settings.hermes_searxng_enabled),
        "lark_cli_enabled": bool(settings.hermes_lark_cli_enabled),
    }


@router.post("/chat")
def agent_chat(request: Request, body: AgentChatBody):
    token = _get_token_from_request(request)
    if not token:
        raise HTTPException(status_code=401, detail="not authenticated")

    uname = _get_username_from_request(request)
    if not uname:
        raise HTTPException(status_code=401, detail="invalid token")

    fixtures = load_fixtures()
    tenant_id = fixtures.get("tenant_id") or "tenant1"
    body, skip_kb_prefetch = _apply_work_report_assistant_scope(
        body, username=uname, tenant_id=tenant_id
    )

    messages = [{"role": m.role, "content": (m.content or "").strip()} for m in (body.messages or [])]
    if not any(m["role"] == "user" and m["content"] for m in messages):
        raise HTTPException(status_code=400, detail="empty user message")

    scope = body.kb_scope or KbScope()
    kb_scope_payload = {
        "selected_collection_ids": [str(x).strip() for x in (scope.selected_collection_ids or []) if str(x).strip()],
        "selected_table_ids": [str(x).strip() for x in (scope.selected_table_ids or []) if str(x).strip()],
        "selected_folder_ids": [str(x).strip() for x in (scope.selected_folder_ids or []) if str(x).strip()],
    }

    attached = [str(x).strip() for x in (body.attached_doc_ids or []) if str(x).strip()]
    dated_plan = _work_report_dated_history_plan(
        body=body,
        tenant_id=tenant_id,
        username=uname,
        user_text=last_user_query(messages),
    )
    if dated_plan is not None:
        if dated_plan.skip_folder_prefetch:
            skip_kb_prefetch = True
        elif dated_plan.matching_doc_ids:
            # RAG 仅补充命中 doc_ids（关掉 folder，防同夹其它日污染）
            attached = list(dated_plan.matching_doc_ids)
            kb_scope_payload = {
                "selected_collection_ids": [],
                "selected_table_ids": [],
                "selected_folder_ids": [],
            }

    if settings.hermes_dev_mock and not settings.hermes_configured:
        result = _dev_mock_agent_chat(
            user_token=token,
            messages=messages,
            kb_scope_payload=kb_scope_payload,
            attached_doc_ids=attached,
            hermes_session_id=body.hermes_session_id,
        )
        return {
            "ok": True,
            "tenant_id": tenant_id,
            "reply": result.get("reply") or "",
            "tool_calls": result.get("tool_calls") or [],
            "hermes_session_id": result.get("hermes_session_id"),
            "artifacts": result.get("artifacts") or [],
            "dev_mock": True,
        }

    has_kb_scope = (
        False
        if skip_kb_prefetch
        else should_prefetch_kb(kb_scope_payload, attached_doc_ids=attached)
    )
    prefetch_tool_calls: list[dict[str, Any]] = []
    prefetch_result: dict[str, Any] | None = None
    hermes_messages = messages

    if settings.hermes_agent_kb_prefetch and has_kb_scope and not settings.hermes_agent_kb_synthesize:
        from backend.services.agent_kb_local import run_agent_kb_local_answer

        query = last_user_query(messages)
        synth = run_agent_kb_local_answer(
            user_token=token,
            tenant_id=tenant_id,
            username=uname,
            user_query=query,
            kb_scope_payload=kb_scope_payload,
            attached_doc_ids=attached,
            fixtures=fixtures,
            enabled_skills=body.enabled_skills,
            model=body.model,
        )
        if not synth.get("ok"):
            raise HTTPException(status_code=403, detail=synth.get("reply") or "denied")
        return {
            "ok": True,
            "tenant_id": tenant_id,
            "reply": synth.get("reply") or "",
            "citations": synth.get("citations") or [],
            "tool_calls": list(synth.get("tool_calls") or []),
            "hermes_session_id": body.hermes_session_id,
            "artifacts": [],
            "kb_prefetch": True,
            "hermes_used": False,
            "synthesis": synth.get("synthesis"),
            "llm_model": synth.get("llm_model"),
        }

    if settings.hermes_agent_kb_prefetch and has_kb_scope:
        hermes_messages, prefetch_result, prefetch_tool_calls = prefetch_kb_context(
            token,
            messages,
            kb_scope_payload,
            attached_doc_ids=attached,
            agent_mode=(body.agent_mode or "standard"),
            enabled_skills=body.enabled_skills,
        )
        if prefetch_result and prefetch_result.get("denied"):
            raise HTTPException(
                status_code=403,
                detail=prefetch_result.get("reason") or prefetch_result.get("deny_reason") or "denied",
            )

    hermes_messages, prefetch_result = _inject_work_report_period_authority(
        hermes_messages, prefetch_result, dated_plan
    )

    agent_route, kb_ask_budget = _resolve_route_for_body(
        body=body,
        messages=messages,
        kb_scope_payload=kb_scope_payload,
        attached=attached,
        prefetch_result=prefetch_result,
    )
    if has_kb_scope and prefetch_result is not None:
        hermes_messages = patch_prefetch_system_message(
            hermes_messages,
            orientg_route=agent_route.value,
            evidence_pack=(prefetch_result or {}).get("evidence_pack"),
            agent_mode=(body.agent_mode or "standard"),
        )
    user_query = last_user_query(messages)
    if agent_route == AgentRoute.fast and prefetch_result:
        use_prefetch = dict(prefetch_result)
        extra_tools: list[dict[str, Any]] = []
        from backend.services.agent_kb_supplemental import (
            ensure_personnel_compare_prefetch,
            needs_fast_path_personnel_supplemental,
        )

        if kb_scope_payload and needs_fast_path_personnel_supplemental(
            prefetch_result=use_prefetch,
            user_query=user_query,
            tenant_id=tenant_id,
            fixtures=fixtures,
            kb_scope=kb_scope_payload,
        ):
            use_prefetch, extra_tools = ensure_personnel_compare_prefetch(
                user_token=token,
                user_query=user_query,
                prefetch_result=use_prefetch,
                kb_scope=kb_scope_payload,
                attached_doc_ids=attached,
                fixtures=fixtures,
                tenant_id=tenant_id,
                enabled_skills=body.enabled_skills,
                max_queries=6,
            )
        synth = synthesize_kb_reply(
            tenant_id=tenant_id,
            user_query=user_query,
            prefetch_result=use_prefetch,
            fixtures=fixtures,
            enabled_skills=body.enabled_skills,
            model=body.model,
            skill_addon_extra=fast_path_answer_addon(user_query) or None,
        )
        from backend.services.agent_kb_fast_path import _apply_personnel_fast_path_reply

        synth_reply = (synth.get("reply") or "").strip()
        synth_reply = _apply_personnel_fast_path_reply(
            synth_reply=synth_reply,
            user_query=user_query,
            prefetch_result=use_prefetch,
            tenant_id=tenant_id,
            fixtures=fixtures,
            kb_scope=kb_scope_payload,
        )
        return {
            "ok": True,
            "tenant_id": tenant_id,
            "reply": finalize_fast_path_reply(synth_reply, user_query=user_query),
            "citations": synth.get("citations") or [],
            "tool_calls": list(prefetch_tool_calls or []) + extra_tools,
            "hermes_session_id": body.hermes_session_id,
            "artifacts": [],
            "kb_prefetch": True,
            "kb_fast_path": True,
            "hermes_used": False,
            "synthesis": synth.get("synthesis"),
            "llm_model": synth.get("llm_model"),
            **_route_response_meta(agent_route, prefetch_result),
        }

    if has_kb_scope and not settings.hermes_configured and agent_route != AgentRoute.fast:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "hermes_disabled",
                "message": "已选择知识库范围，但 Hermes 未启用且无法完成 KB 问答",
                "hint": "配置 HERMES_ENABLED 或 LLM_BASE_URL+LLM_MODEL（与 AI 互动相同）",
            },
        )

    if not has_kb_scope and not settings.hermes_configured:
        if settings.chat_llm_available:
            from backend.services.agent_skills_loader import build_system_addon_for_enabled_skills
            from backend.services.ai_interaction_llm import generate_chat_reply

            skill_addon = build_system_addon_for_enabled_skills(body.enabled_skills or [])
            use_model = (body.model or "").strip() or (
                (settings.llm_model or "").strip() if settings.llm_chat_configured else (settings.ollama_model or "").strip()
            ) or settings.ollama_model
            reply = generate_chat_reply(
                model=use_model,
                messages=messages,
                skill_addon=skill_addon or None,
            )
            return {
                "ok": True,
                "tenant_id": tenant_id,
                "reply": reply,
                "tool_calls": [],
                "hermes_session_id": body.hermes_session_id,
                "artifacts": [],
                "hermes_used": False,
                "synthesis": "local_llm",
                "llm_model": use_model,
            }
        raise HTTPException(
            status_code=503,
            detail={
                "code": "hermes_disabled",
                "message": "智能体需要 Hermes 或未选 KB 时配置对话 LLM",
                "hint": "见 docs/hermes.md §2",
            },
        )

    try:
        result = run_agent_chat(
            messages=hermes_messages,
            username=uname,
            user_token=token,
            kb_scope=kb_scope_payload,
            allow_kb_write=_effective_allow_kb_write(body),
            hermes_session_id=body.hermes_session_id,
            orientg_chat_session_id=body.orientg_chat_session_id,
            attached_doc_ids=attached,
            orientg_route=agent_route.value,
            orientg_kb_ask_budget=kb_ask_budget,
            evidence_pack=(prefetch_result or {}).get("evidence_pack"),
            enabled_skills=body.enabled_skills,
        )
    except HermesDisabledError as e:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "hermes_disabled",
                "message": str(e),
                "hint": "见 docs/hermes.md：开发 §2（Hermes CLI + 本机 MCP），生产 §3（Docker）",
            },
        ) from e
    except HermesClientError as e:
        _logger.warning("hermes chat failed: %s", e, exc_info=True)
        if prefetch_result and prefetch_result.get("ok"):
            uq = last_user_query(messages)
            synth = synthesize_kb_reply(
                tenant_id=tenant_id,
                user_query=uq,
                prefetch_result=prefetch_result,
                fixtures=fixtures,
                enabled_skills=body.enabled_skills,
                model=body.model,
                skill_addon_extra=_skill_addon_for_route(uq, agent_route) or None,
            )
            reply = finalize_fast_path_reply((synth.get("reply") or "").strip(), user_query=uq)
            if reply:
                reply += "\n\n（Hermes 调用失败，已由本地 LLM 基于检索证据作答）"
            return {
                "ok": True,
                "tenant_id": tenant_id,
                "reply": reply,
                "citations": synth.get("citations") or [],
                "tool_calls": prefetch_tool_calls,
                "hermes_session_id": body.hermes_session_id,
                "artifacts": [],
                "kb_prefetch": True,
                "hermes_used": False,
                "hermes_fallback": True,
                "synthesis": synth.get("synthesis"),
                **_route_response_meta(agent_route, prefetch_result),
            }
        raise HTTPException(
            status_code=502,
            detail={"code": "hermes_error", "message": str(e), "status_code": e.status_code, "detail": e.detail},
        ) from e

    merged_tools = [*prefetch_tool_calls, *(result.get("tool_calls") or [])]
    reply = result.get("reply") or ""
    citations = result.get("citations")
    synthesis = "hermes"
    kb_supplemental = False
    from backend.services.agent_kb_supplemental import (
        PERSONNEL_EVIDENCE_INSUFFICIENT_REPLY,
        apply_compare_subject_denial_gate,
        apply_hermes_mcp_personnel_contract_coerce,
        apply_personnel_misattribution_gate,
        apply_personnel_structured_final_gate,
        apply_supplemental_to_done,
        hermes_orientg_kb_ask_count,
        iter_supplemental_revision_events,
        needs_hermes_supplemental,
        resolve_personnel_reply_source,
    )
    from backend.services.kb_ask_mcp_agent_native import is_personnel_thin_salvage_final

    uq = last_user_query(messages)
    supplemental_adopted = False
    hermes_kb_n = hermes_orientg_kb_ask_count(hermes_payload=result)
    coerced, coerce_applied = apply_hermes_mcp_personnel_contract_coerce(
        reply,
        prefetch_result=prefetch_result,
        user_query=uq,
        hermes_kb_ask_count=hermes_kb_n,
    )
    if coerce_applied:
        reply = coerced
    if is_personnel_thin_salvage_final(reply):
        from backend.services.agent_kb_supplemental import HERMES_INCOMPLETE_REPLY

        reply = HERMES_INCOMPLETE_REPLY
        coerce_applied = True
    if needs_hermes_supplemental(
        agent_route=agent_route,
        prefetch_result=prefetch_result,
        hermes_kb_ask_count=hermes_orientg_kb_ask_count(hermes_payload=result),
        hermes_reply=reply,
        user_query=uq,
    ):
        sup_meta: dict[str, Any] | None = None
        for sup_evt in iter_supplemental_revision_events(
            user_token=token,
            tenant_id=tenant_id,
            user_query=uq,
            prefetch_result=prefetch_result or {},
            prefetch_tool_calls=prefetch_tool_calls,
            kb_scope=kb_scope_payload,
            attached_doc_ids=attached,
            fixtures=fixtures,
            agent_route=agent_route,
            enabled_skills=body.enabled_skills,
            model=body.model,
            hermes_reply=reply,
            hermes_kb_ask_count=hermes_orientg_kb_ask_count(hermes_payload=result),
        ):
            if sup_evt.get("type") == "supplemental_meta":
                sup_meta = sup_evt
        if sup_meta:
            done_like = apply_supplemental_to_done(
                {"reply": reply, "tool_calls": merged_tools, "citations": citations},
                supplemental_meta=sup_meta,
                prefetch_tool_calls=prefetch_tool_calls,
            )
            reply = done_like.get("reply") or reply
            merged_tools = done_like.get("tool_calls") or merged_tools
            citations = done_like.get("citations")
            synthesis = sup_meta.get("synthesis") or "hermes_supplemental_revise"
            kb_supplemental = True
            supplemental_adopted = bool(sup_meta.get("supplemental_adopted") is not False)
            if sup_meta.get("supplemental_adopted") is False:
                synthesis = "hermes_kept_after_supplemental"
                supplemental_adopted = False
            prefetch_result = sup_meta.get("prefetch_result") or prefetch_result

    gated, gate_applied = apply_personnel_misattribution_gate(
        reply,
        prefetch_result=prefetch_result,
        user_query=uq,
        tenant_id=tenant_id,
        fixtures=fixtures,
        extra_citations=result.get("citations"),
        kb_scope=kb_scope_payload,
    )
    if gate_applied:
        reply = gated
    from backend.services.hermes_stream_sanitize import finalize_agent_reply

    reply = finalize_agent_reply(
        reply,
        user_query=uq,
        tier2_native=(agent_route == AgentRoute.hermes_full),
    )
    struct_gated, struct_applied = apply_personnel_structured_final_gate(
        reply,
        prefetch_result=prefetch_result,
        user_query=uq,
        tenant_id=tenant_id,
        fixtures=fixtures,
        kb_scope=kb_scope_payload,
    )
    if struct_applied:
        reply = struct_gated
    cmp_gated, cmp_applied = apply_compare_subject_denial_gate(
        reply,
        prefetch_result=prefetch_result,
        user_query=uq,
    )
    if cmp_applied:
        reply = cmp_gated

    reply = finalize_agent_reply(
        reply,
        user_query=uq,
        tier2_native=(agent_route == AgentRoute.hermes_full),
    )
    reply_meta = resolve_personnel_reply_source(
        structured_gate_applied=struct_applied,
        misattribution_gate_applied=gate_applied,
        supplemental_ran=kb_supplemental,
        supplemental_adopted=supplemental_adopted,
        coerce_applied=coerce_applied,
        reply=reply,
    )

    return {
        "ok": True,
        "tenant_id": tenant_id,
        "reply": reply,
        "citations": citations,
        "tool_calls": merged_tools,
        "hermes_session_id": result.get("hermes_session_id"),
        "artifacts": result.get("artifacts") or [],
        "kb_prefetch": bool(prefetch_tool_calls),
        "kb_supplemental": kb_supplemental,
        "hermes_used": True,
        "synthesis": synthesis,
        **reply_meta,
        **_route_response_meta(agent_route, prefetch_result),
    }


def _yield_local_llm_stream_fallback(
    *,
    messages: list[dict[str, str]],
    body: AgentChatBody,
    tenant_id: str,
    agent_route: AgentRoute,
    prefetch_tool_calls: list[dict[str, Any]],
    prefetch_result: dict[str, Any] | None,
    status_message: str,
) -> Any:
    """无 KB 范围时 Hermes 失败：回退本地对话 LLM（与非流式 /agent 无 scope 路径一致）。"""
    from backend.services.agent_skills_loader import build_system_addon_for_enabled_skills
    from backend.services.ai_interaction_llm import generate_chat_reply

    yield f"data: {json.dumps({'type': 'status', 'message': status_message, 'step': 'hermes_fallback'}, ensure_ascii=False)}\n\n"
    skill_addon = build_system_addon_for_enabled_skills(body.enabled_skills or [])
    use_model = (body.model or "").strip() or (
        (settings.llm_model or "").strip() if settings.llm_chat_configured else (settings.ollama_model or "").strip()
    ) or settings.ollama_model
    reply = generate_chat_reply(
        model=use_model,
        messages=messages,
        skill_addon=skill_addon or None,
    )
    yield f"data: {json.dumps({'type': 'delta', 'content': reply}, ensure_ascii=False)}\n\n"
    local_done = _attach_public_card(
        {
            "type": "done",
            "ok": True,
            "reply": reply,
            "tenant_id": tenant_id,
            "kb_prefetch": bool(prefetch_tool_calls),
            "hermes_fallback": True,
            "hermes_used": False,
            "synthesis": "local_llm",
            "llm_model": use_model,
            "tool_calls": prefetch_tool_calls,
            "citations": (prefetch_result or {}).get("citations") or [],
            "agent_route": agent_route.value,
            "agent_tier": route_to_agent_tier(agent_route),
        },
    )
    yield f"data: {json.dumps(local_done, ensure_ascii=False)}\n\n"
    yield "data: [DONE]\n\n"


def _agent_chat_stream_events(
    *,
    token: str,
    uname: str,
    tenant_id: str,
    messages: list[dict[str, str]],
    kb_scope_payload: dict[str, list[str]],
    attached: list[str],
    body: AgentChatBody,
    prefetch_tool_calls: list[dict[str, Any]],
    prefetch_result: dict[str, Any] | None,
    fixtures: dict[str, Any],
    run_id: str | None = None,
    agent_route: AgentRoute = AgentRoute.hermes_lite,
    kb_ask_budget: int | None = None,
) -> Any:
    """SSE：Hermes 流式；失败且已有预检索时回退本地 LLM 综合；无 KB 时 Hermes 失败亦回退本地对话 LLM。"""
    from backend.services.agent_kb_router import hermes_prefetch_status_message

    has_kb_scope = should_prefetch_kb(kb_scope_payload, attached_doc_ids=attached)

    if prefetch_tool_calls:
        msg = hermes_prefetch_status_message(agent_route)
        pack_sse = pack_summary_for_sse((prefetch_result or {}).get("evidence_pack"))
        yield f"data: {json.dumps({'type': 'status', 'message': msg, 'step': 'prefetch_done', 'agent_route': agent_route.value, 'agent_tier': route_to_agent_tier(agent_route), 'evidence_pack': pack_sse}, ensure_ascii=False)}\n\n"
        for tc in prefetch_tool_calls:
            name = str(tc.get("name") or "orientg_kb")
            yield f"data: {json.dumps({'type': 'tool_call', 'name': name, 'status': tc.get('status') or 'ok', 'message': f'预检索：{name}'}, ensure_ascii=False)}\n\n"

    from backend.services.agent_kb_supplemental import (
        needs_hermes_supplemental,
        prefetch_defers_hermes_draft_to_process,
    )

    defer_hermes_draft = prefetch_defers_hermes_draft_to_process(
        agent_route=agent_route,
        prefetch_result=prefetch_result,
    )
    if defer_hermes_draft:
        yield f"data: {json.dumps({'type': 'status', 'message': 'Hermes 编排过程稿将写入执行过程（非最终答案）…', 'step': 'hermes_draft_begin'}, ensure_ascii=False)}\n\n"

    from backend.services.hermes_stream_sanitize import HermesDraftTraceAccumulator

    hermes_draft_acc = (
        HermesDraftTraceAccumulator()
        if agent_route in (AgentRoute.hermes_lite, AgentRoute.hermes_full)
        else None
    )
    personnel_early_replace_sent = False

    def _emit_personnel_early_replace(draft_text: str = "") -> str | None:
        """深度横比：过程稿仅进 Trace，不在流式中途 replace 主气泡（避免终稿闪烁）。"""
        return None

    try:
        for evt in stream_agent_chat(
            messages=messages,
            username=uname,
            user_token=token,
            kb_scope=kb_scope_payload,
            allow_kb_write=_effective_allow_kb_write(body),
            hermes_session_id=body.hermes_session_id,
            orientg_chat_session_id=body.orientg_chat_session_id,
            attached_doc_ids=attached,
            run_id=run_id,
            orientg_route=agent_route.value,
            orientg_kb_ask_budget=kb_ask_budget,
            evidence_pack=(prefetch_result or {}).get("evidence_pack"),
            enabled_skills=body.enabled_skills,
        ):
            if evt.get("type") == "error" and evt.get("code") == "cancelled":
                yield f"data: {json.dumps(evt, ensure_ascii=False)}\n\n"
                yield "data: [DONE]\n\n"
                return
            if evt.get("type") == "error" and not has_kb_scope and settings.chat_llm_available:
                if evt.get("code") == "hermes_empty":
                    fb_msg = "Hermes 未返回正文，Orient-G 改用本地 LLM 作答（未选知识库）。"
                else:
                    fb_msg = str(evt.get("message") or "Hermes 调用异常") + "；Orient-G 改用本地 LLM 作答（未选知识库）。"
                yield from _yield_local_llm_stream_fallback(
                    messages=messages,
                    body=body,
                    tenant_id=tenant_id,
                    agent_route=agent_route,
                    prefetch_tool_calls=prefetch_tool_calls,
                    prefetch_result=prefetch_result,
                    status_message=fb_msg,
                )
                return
            if evt.get("type") == "error" and prefetch_result and prefetch_result.get("ok"):
                if agent_route == AgentRoute.hermes_full:
                    from backend.services.agent_kb_supplemental import iter_tier2_hermes_error_recovery_events

                    uq = last_user_query(messages)
                    err_code = str(evt.get("code") or "hermes_error")
                    for rec_evt in iter_tier2_hermes_error_recovery_events(
                        user_token=token,
                        tenant_id=tenant_id,
                        user_query=uq,
                        prefetch_result=prefetch_result,
                        prefetch_tool_calls=prefetch_tool_calls,
                        kb_scope=kb_scope_payload,
                        attached_doc_ids=attached,
                        fixtures=fixtures,
                        agent_route=agent_route,
                        enabled_skills=body.enabled_skills,
                        model=body.model,
                        hermes_draft_acc=hermes_draft_acc,
                        error_code=err_code,
                        run_id=run_id,
                    ):
                        if rec_evt.get("type") == "error" and rec_evt.get("code") == "cancelled":
                            yield f"data: {json.dumps(rec_evt, ensure_ascii=False)}\n\n"
                            yield "data: [DONE]\n\n"
                            return
                        if rec_evt.get("type") == "done":
                            rec_evt = {
                                **rec_evt,
                                **_route_response_meta(agent_route, prefetch_result),
                            }
                        yield f"data: {json.dumps(rec_evt, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                    return
                yield f"data: {json.dumps({'type': 'status', 'message': 'Hermes 异常结束，Orient-G 改用本地 LLM 基于预检索证据综合…', 'step': 'hermes_fallback'}, ensure_ascii=False)}\n\n"
                uq = last_user_query(messages)
                synth = synthesize_kb_reply(
                    tenant_id=tenant_id,
                    user_query=uq,
                    prefetch_result=prefetch_result,
                    fixtures=fixtures,
                    enabled_skills=body.enabled_skills,
                    model=body.model,
                    skill_addon_extra=_skill_addon_for_route(uq, agent_route) or None,
                )
                from backend.services.agent_kb_supplemental import (
                    apply_personnel_misattribution_gate,
                    apply_personnel_structured_final_gate,
                    pick_hermes_error_fallback_reply,
                    resolve_hermes_reply_source,
                )

                reply, synthesis_mode = pick_hermes_error_fallback_reply(
                    draft_acc=hermes_draft_acc,
                    synth_reply=str(synth.get("reply") or ""),
                    prefetch_result=prefetch_result,
                    user_query=uq,
                )
                # 全局：Hermes salvage 优先主答；仅严重误归因才门禁纠偏，禁止常规整页顶替
                gate_applied = False
                struct_applied = False
                keep_hermes_final = synthesis_mode == "hermes_salvaged"
                if reply and not keep_hermes_final:
                    gated, gate_applied = apply_personnel_misattribution_gate(
                        reply,
                        prefetch_result=prefetch_result,
                        user_query=uq,
                        tenant_id=tenant_id,
                        fixtures=fixtures,
                        kb_scope=kb_scope_payload,
                    )
                    if gate_applied:
                        reply = gated
                        synthesis_mode = "orientg_misattribution_gate"
                    struct_gated, struct_applied = apply_personnel_structured_final_gate(
                        reply,
                        prefetch_result=prefetch_result,
                        user_query=uq,
                        tenant_id=tenant_id,
                        fixtures=fixtures,
                        kb_scope=kb_scope_payload,
                    )
                    if struct_applied:
                        reply = struct_gated
                        synthesis_mode = "orientg_structured_gate"
                if reply and synthesis_mode == "hermes_salvaged":
                    yield f"data: {json.dumps({'type': 'status', 'message': '（Hermes 已中断，终稿沿用已生成的 Hermes 过程稿）', 'step': 'hermes_salvage_note'}, ensure_ascii=False)}\n\n"
                elif reply and synthesis_mode in (
                    "orientg_misattribution_gate",
                    "orientg_structured_gate",
                ):
                    yield f"data: {json.dumps({'type': 'status', 'message': '（Hermes 中断后已按文件夹归属纠偏终稿）', 'step': 'hermes_fallback_personnel_gate'}, ensure_ascii=False)}\n\n"
                elif reply:
                    yield f"data: {json.dumps({'type': 'status', 'message': '（Hermes 流式超时或失败，已由本地 LLM 基于预检索证据作答）', 'step': 'hermes_fallback_note'}, ensure_ascii=False)}\n\n"
                if reply:
                    yield f"data: {json.dumps({'type': 'delta', 'content': reply}, ensure_ascii=False)}\n\n"
                reply_meta = resolve_hermes_reply_source(
                    reply=reply,
                    structured_gate_applied=struct_applied,
                    misattribution_gate_applied=gate_applied,
                    hermes_salvaged=synthesis_mode == "hermes_salvaged",
                    keep_hermes_final=keep_hermes_final,
                    user_query=uq,
                )
                done_payload = _attach_public_card(
                    {
                        "type": "done",
                        "ok": True,
                        "reply": reply,
                        "tenant_id": tenant_id,
                        "kb_prefetch": True,
                        "hermes_fallback": synthesis_mode == "local_fallback",
                        "hermes_salvaged": synthesis_mode == "hermes_salvaged",
                        "synthesis": synthesis_mode if synthesis_mode in (
                            "hermes_salvaged",
                            "orientg_misattribution_gate",
                            "orientg_structured_gate",
                        ) else synth.get("synthesis"),
                        "citations": synth.get("citations") or [],
                        "tool_calls": prefetch_tool_calls,
                        "hermes_session_id": body.hermes_session_id,
                        **_route_response_meta(agent_route, prefetch_result),
                        **reply_meta,
                    },
                    hermes_session_key=body.hermes_session_id,
                )
                yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"
                yield "data: [DONE]\n\n"
                return
            if defer_hermes_draft and evt.get("type") == "delta" and evt.get("content"):
                draft = hermes_draft_acc.push(str(evt["content"])) if hermes_draft_acc else None
                early = _emit_personnel_early_replace(str(evt.get("content") or ""))
                if early:
                    yield f"data: {json.dumps({'type': 'replace_reply', 'content': early, 'step': 'personnel_early_structured'}, ensure_ascii=False)}\n\n"
                if draft:
                    yield f"data: {json.dumps({'type': 'thinking', 'content': draft, 'step': 'hermes_draft'}, ensure_ascii=False)}\n\n"
                continue
            if (
                not defer_hermes_draft
                and hermes_draft_acc
                and evt.get("type") == "delta"
                and evt.get("content")
            ):
                hermes_draft_acc.push(str(evt["content"]))
            if defer_hermes_draft and evt.get("type") == "thinking" and evt.get("content"):
                early = _emit_personnel_early_replace(str(evt.get("content") or ""))
                if early:
                    yield f"data: {json.dumps({'type': 'replace_reply', 'content': early, 'step': 'personnel_early_structured'}, ensure_ascii=False)}\n\n"
                yield f"data: {json.dumps({'type': 'thinking', 'content': str(evt['content']), 'step': 'hermes_reasoning'}, ensure_ascii=False)}\n\n"
                continue
            if evt.get("type") == "done":
                uq = last_user_query(messages)
                from backend.services.hermes_stream_sanitize import resolve_hermes_effective_reply

                # 必须先 resolve（读 draft_acc.full_body），再 flush；否则过程稿择优失效且可能漏清洗
                hermes_raw_reply = resolve_hermes_effective_reply(
                    evt_reply=str(evt.get("reply") or ""),
                    draft_acc=hermes_draft_acc,
                    user_query=uq,
                )
                if hermes_draft_acc:
                    final_draft = hermes_draft_acc.flush()
                    if final_draft:
                        yield f"data: {json.dumps({'type': 'thinking', 'content': final_draft, 'step': 'hermes_draft'}, ensure_ascii=False)}\n\n"
                # 质量择优可能选出更短的过程稿；必须以 resolve 结果覆盖 evt.reply
                if hermes_raw_reply:
                    evt = {**evt, "reply": hermes_raw_reply}
                from backend.services.agent_kb_supplemental import (
                    apply_compare_subject_denial_gate,
                    apply_hermes_mcp_personnel_contract_coerce,
                    apply_personnel_misattribution_gate,
                    apply_personnel_structured_final_gate,
                    apply_supplemental_to_done,
                    hermes_orientg_kb_ask_count,
                    iter_supplemental_revision_events,
                    needs_hermes_supplemental,
                    resolve_hermes_reply_source,
                )

                hermes_kb_ask_n = hermes_orientg_kb_ask_count(hermes_payload=evt)
                streamed_reply_before_postprocess = (hermes_raw_reply or "").strip()
                coerced_reply, coerce_applied = apply_hermes_mcp_personnel_contract_coerce(
                    hermes_raw_reply,
                    prefetch_result=prefetch_result,
                    user_query=uq,
                    hermes_kb_ask_count=hermes_kb_ask_n,
                )
                if coerce_applied:
                    # coerce 短 salvage 不得盖掉已 resolve 的更长合格过程稿
                    from backend.services.hermes_response_analysis import (
                        hermes_personnel_compare_quality_score,
                    )
                    from backend.services.kb_ask_mcp_agent_native import (
                        is_personnel_thin_salvage_final,
                    )

                    prior = (hermes_raw_reply or "").strip()
                    if (
                        prior
                        and is_personnel_thin_salvage_final(coerced_reply)
                        and not is_personnel_thin_salvage_final(prior)
                        and hermes_personnel_compare_quality_score(prior, user_query=uq)
                        >= hermes_personnel_compare_quality_score(
                            coerced_reply, user_query=uq
                        )
                    ):
                        coerce_applied = False
                    else:
                        hermes_raw_reply = coerced_reply
                        evt = {**evt, "reply": hermes_raw_reply}
                supplemental_ran = needs_hermes_supplemental(
                    agent_route=agent_route,
                    prefetch_result=prefetch_result,
                    hermes_kb_ask_count=hermes_kb_ask_n,
                    hermes_reply=hermes_raw_reply,
                    user_query=uq,
                )
                supplemental_final_reply = ""
                supplemental_adopted = False
                if supplemental_ran:
                    sup_meta: dict[str, Any] | None = None
                    for sup_evt in iter_supplemental_revision_events(
                        user_token=token,
                        tenant_id=tenant_id,
                        user_query=uq,
                        prefetch_result=prefetch_result or {},
                        prefetch_tool_calls=prefetch_tool_calls,
                        kb_scope=kb_scope_payload,
                        attached_doc_ids=attached,
                        fixtures=fixtures,
                        agent_route=agent_route,
                        enabled_skills=body.enabled_skills,
                        model=body.model,
                        hermes_reply=hermes_raw_reply,
                        run_id=run_id,
                        hermes_kb_ask_count=hermes_kb_ask_n,
                    ):
                        if sup_evt.get("type") == "supplemental_meta":
                            sup_meta = sup_evt
                            continue
                        if sup_evt.get("type") == "replace_reply" and sup_evt.get("content"):
                            supplemental_final_reply = str(sup_evt.get("content") or "").strip()
                        if sup_evt.get("type") == "error" and sup_evt.get("code") == "cancelled":
                            yield f"data: {json.dumps(sup_evt, ensure_ascii=False)}\n\n"
                            yield "data: [DONE]\n\n"
                            return
                        yield f"data: {json.dumps(sup_evt, ensure_ascii=False)}\n\n"
                    if sup_meta:
                        evt = apply_supplemental_to_done(
                            evt,
                            supplemental_meta=sup_meta,
                            prefetch_tool_calls=prefetch_tool_calls,
                        )
                        if prefetch_result is not None and sup_meta.get("prefetch_result"):
                            prefetch_result = sup_meta["prefetch_result"]
                        supplemental_adopted = bool(sup_meta.get("supplemental_adopted") is not False)
                        if sup_meta.get("supplemental_adopted") is False:
                            supplemental_adopted = False

                gated, gate_applied = apply_personnel_misattribution_gate(
                    str(evt.get("reply") or ""),
                    prefetch_result=prefetch_result,
                    user_query=uq,
                    tenant_id=tenant_id,
                    fixtures=fixtures,
                    extra_citations=evt.get("citations"),
                    kb_scope=kb_scope_payload,
                )
                if gate_applied:
                    evt = {**evt, "reply": gated}
                from backend.services.hermes_stream_sanitize import finalize_agent_reply

                # 先展示层清洗，再 structured gate：避免未清洗错稿触发 Orient-G 门禁整页顶替
                if evt.get("reply"):
                    evt = {
                        **evt,
                        "reply": finalize_agent_reply(
                            str(evt.get("reply") or ""),
                            user_query=uq,
                            tier2_native=(agent_route == AgentRoute.hermes_full),
                        ),
                    }
                struct_gated, struct_applied = apply_personnel_structured_final_gate(
                    str(evt.get("reply") or ""),
                    prefetch_result=prefetch_result,
                    user_query=uq,
                    tenant_id=tenant_id,
                    fixtures=fixtures,
                    kb_scope=kb_scope_payload,
                )
                # 全局深度：Hermes 已有实质终稿时禁止 Orient-G 门禁整页顶替（验收：reply_source=hermes）
                keep_hermes_final = False
                if struct_applied and agent_route == AgentRoute.hermes_full:
                    from backend.services.hermes_response_analysis import (
                        hermes_reply_is_user_facing_final,
                    )

                    hermes_body = str(evt.get("reply") or "")
                    # 全局 user-facing 标准（禁止硬编码 946/1378/70 人员特判）
                    general_keep = hermes_reply_is_user_facing_final(
                        hermes_body, user_query=uq
                    ) and not re.search(
                        r"以上数据均来自当前知识库 citations 节选",
                        hermes_body,
                    )
                    if general_keep and (
                        settings.hermes_native_mcp_reply
                        and settings.hermes_native_skip_supplemental
                    ):
                        struct_applied = False
                        keep_hermes_final = True
                if struct_applied:
                    evt = {**evt, "reply": struct_gated}
                cmp_gated, cmp_applied = apply_compare_subject_denial_gate(
                    str(evt.get("reply") or ""),
                    prefetch_result=prefetch_result,
                    user_query=uq,
                )
                if cmp_applied:
                    evt = {**evt, "reply": cmp_gated}

                # 门禁/对照后再 finalize 一次（模板指纹剥离与实体展示）
                if evt.get("reply"):
                    evt = {
                        **evt,
                        "reply": finalize_agent_reply(
                            str(evt.get("reply") or ""),
                            user_query=uq,
                            tier2_native=(agent_route == AgentRoute.hermes_full),
                        ),
                    }

                # 收束硬择优：thin salvage / 过程稿不得盖掉 draft_acc 中合格 user-facing 终稿；
                # 全局标准恢复，禁止硬编码人员数字特判。
                from backend.services.agent_kb_supplemental import (
                    HERMES_INCOMPLETE_REPLY,
                    prefer_user_facing_hermes_final,
                )
                from backend.services.hermes_response_analysis import (
                    hermes_reply_is_user_facing_final,
                )
                from backend.services.kb_ask_mcp_agent_native import (
                    is_personnel_thin_salvage_final,
                )

                final_body = str(evt.get("reply") or "").strip()
                draft_keep = ""
                if hermes_draft_acc:
                    draft_keep = (hermes_draft_acc.full_body() or "").strip()
                if not draft_keep and streamed_reply_before_postprocess:
                    draft_keep = (streamed_reply_before_postprocess or "").strip()

                if is_personnel_thin_salvage_final(final_body):
                    recovered = prefer_user_facing_hermes_final(
                        final_body,
                        alt_draft=draft_keep,
                        user_query=uq,
                    )
                    if recovered and hermes_reply_is_user_facing_final(
                        recovered, user_query=uq
                    ):
                        final_body = recovered
                        evt = {**evt, "reply": final_body}
                        coerce_applied = False
                        keep_hermes_final = True
                    else:
                        final_body = HERMES_INCOMPLETE_REPLY
                        evt = {**evt, "reply": final_body}
                        coerce_applied = True
                        keep_hermes_final = False

                final_body = str(evt.get("reply") or "").strip()
                # 全局质量门：过程稿不得作为 Hermes 成功终稿上屏；
                # 若 draft/过程流已有合格成稿则恢复，禁止人员套话无故顶替。
                if final_body and not hermes_reply_is_user_facing_final(
                    final_body, user_query=uq
                ):
                    recovered = prefer_user_facing_hermes_final(
                        final_body,
                        alt_draft=draft_keep,
                        user_query=uq,
                    )
                    if recovered and hermes_reply_is_user_facing_final(
                        recovered, user_query=uq
                    ):
                        final_body = recovered
                        keep_hermes_final = True
                        coerce_applied = False
                    elif agent_route == AgentRoute.hermes_full:
                        # 仅深度 Hermes 主答路径强制未成稿；lite/standard 保留补检索短稿
                        final_body = HERMES_INCOMPLETE_REPLY
                        keep_hermes_final = False
                        coerce_applied = True
                    evt = {**evt, "reply": final_body}
                # 显式写回 done.reply，避免上游 evt.reply 残留未清洗过程稿
                evt = {**evt, "reply": final_body}
                # 相对「流式过程稿」是否变化：coerce 后 hermes_raw_reply 已被改写，
                # 须与 streamed_reply_before_postprocess 比，否则浏览器 DOM 停在过程稿。
                reply_changed = bool(
                    final_body
                    and streamed_reply_before_postprocess
                    and final_body != streamed_reply_before_postprocess
                )

                if final_body and (
                    not supplemental_final_reply
                    or final_body.strip() != supplemental_final_reply
                ) and (
                    defer_hermes_draft
                    or supplemental_ran
                    or gate_applied
                    or struct_applied
                    or cmp_applied
                    or coerce_applied
                    or reply_changed
                    or keep_hermes_final
                ):
                    yield f"data: {json.dumps({'type': 'replace_reply', 'content': final_body}, ensure_ascii=False)}\n\n"

                from backend.services.hermes_stream_stats import enrich_done_stream_stats

                reply_meta = resolve_hermes_reply_source(
                    structured_gate_applied=struct_applied,
                    misattribution_gate_applied=gate_applied,
                    supplemental_ran=supplemental_ran or bool(evt.get("kb_supplemental")),
                    supplemental_adopted=supplemental_adopted,
                    coerce_applied=coerce_applied,
                    keep_hermes_final=keep_hermes_final,
                    reply=final_body,
                    user_query=uq,
                )
                evt = {
                    **evt,
                    "hermes_stream_stats": enrich_done_stream_stats(
                        evt.get("hermes_stream_stats"),
                        prefetch_tool_calls=prefetch_tool_calls,
                    ),
                    "ok": True,
                    "tenant_id": tenant_id,
                    "kb_prefetch": bool(prefetch_tool_calls),
                    "kb_supplemental": supplemental_ran or bool(evt.get("kb_supplemental")),
                    "agent_route": agent_route.value,
                    "agent_tier": route_to_agent_tier(agent_route),
                    "evidence_pack": pack_summary_for_sse((prefetch_result or {}).get("evidence_pack")),
                    "tool_calls": [*prefetch_tool_calls, *(evt.get("tool_calls") or [])],
                    **reply_meta,
                }
                # slim/native 时 Runs done 常无 citations：合并 prefetch 命中，避免长期 citations=0
                if not evt.get("citations"):
                    pf_cites = list((prefetch_result or {}).get("citations") or [])
                    if pf_cites:
                        evt = {**evt, "citations": pf_cites}
                evt = _attach_public_card(evt, hermes_session_key=body.hermes_session_id)
            yield f"data: {json.dumps(evt, ensure_ascii=False)}\n\n"
        yield "data: [DONE]\n\n"
    finally:
        unregister_agent_run(run_id)


@router.post("/cancel")
def agent_cancel(body: AgentCancelBody):
    """停止进行中的 Agent 流式任务（前端「停止」按钮）。"""
    rid = (body.run_id or "").strip()
    hermes_rid = pop_hermes_run_id(rid) if rid else None
    ok = cancel_agent_run(rid)
    hermes_stopping = False
    if hermes_rid and settings.hermes_configured:
        hermes_stopping = stop_hermes_run(hermes_rid)
    return {
        "ok": True,
        "cancelled": ok,
        "run_id": rid,
        "hermes_run_stopping": hermes_stopping,
    }


@router.post("/chat/stream")
def agent_chat_stream(request: Request, body: AgentChatBody):
    """Agent 流式回复（Hermes SSE 透传）。"""
    token = _get_token_from_request(request)
    if not token:
        raise HTTPException(status_code=401, detail="not authenticated")
    uname = _get_username_from_request(request)
    if not uname:
        raise HTTPException(status_code=401, detail="invalid token")

    fixtures = load_fixtures()
    tenant_id = fixtures.get("tenant_id") or "tenant1"
    body, skip_kb_prefetch = _apply_work_report_assistant_scope(
        body, username=uname, tenant_id=tenant_id
    )

    messages = [{"role": m.role, "content": (m.content or "").strip()} for m in (body.messages or [])]
    if not any(m["role"] == "user" and m["content"] for m in messages):
        raise HTTPException(status_code=400, detail="empty user message")

    scope = body.kb_scope or KbScope()
    kb_scope_payload = {
        "selected_collection_ids": [str(x).strip() for x in (scope.selected_collection_ids or []) if str(x).strip()],
        "selected_table_ids": [str(x).strip() for x in (scope.selected_table_ids or []) if str(x).strip()],
        "selected_folder_ids": [str(x).strip() for x in (scope.selected_folder_ids or []) if str(x).strip()],
    }
    attached = [str(x).strip() for x in (body.attached_doc_ids or []) if str(x).strip()]
    dated_plan = _work_report_dated_history_plan(
        body=body,
        tenant_id=tenant_id,
        username=uname,
        user_text=last_user_query(messages),
    )
    if dated_plan is not None:
        if dated_plan.skip_folder_prefetch:
            skip_kb_prefetch = True
        elif dated_plan.matching_doc_ids:
            attached = list(dated_plan.matching_doc_ids)
            kb_scope_payload = {
                "selected_collection_ids": [],
                "selected_table_ids": [],
                "selected_folder_ids": [],
            }

    if settings.hermes_dev_mock and not settings.hermes_configured:
        result = _dev_mock_agent_chat(
            user_token=token,
            messages=messages,
            kb_scope_payload=kb_scope_payload,
            attached_doc_ids=attached,
            hermes_session_id=body.hermes_session_id,
        )

        def mock_gen():
            reply = result.get("reply") or ""
            yield f"data: {json.dumps({'type': 'delta', 'content': reply}, ensure_ascii=False)}\n\n"
            mock_done = _attach_public_card(
                {
                    "type": "done",
                    "ok": True,
                    "reply": reply,
                    "hermes_session_id": result.get("hermes_session_id"),
                    "dev_mock": True,
                    "tool_calls": result.get("tool_calls") or [],
                },
                hermes_session_key=result.get("hermes_session_id") or body.hermes_session_id,
            )
            yield f"data: {json.dumps(mock_done, ensure_ascii=False)}\n\n"
            yield "data: [DONE]\n\n"

        return StreamingResponse(mock_gen(), media_type="text/event-stream")

    prefetch_tool_calls: list[dict[str, Any]] = []
    prefetch_result: dict[str, Any] | None = None
    hermes_messages = messages
    user_query = last_user_query(messages)
    has_kb_scope = (
        False
        if skip_kb_prefetch
        else should_prefetch_kb(kb_scope_payload, attached_doc_ids=attached)
    )
    _assert_agent_stream_client(request, has_kb_scope=has_kb_scope)

    if settings.hermes_agent_kb_prefetch and has_kb_scope:
        hermes_messages, prefetch_result, prefetch_tool_calls = prefetch_kb_context(
            token,
            messages,
            kb_scope_payload,
            attached_doc_ids=attached,
            agent_mode=(body.agent_mode or "standard"),
            enabled_skills=body.enabled_skills,
        )
        if prefetch_result and prefetch_result.get("denied"):
            raise HTTPException(status_code=403, detail=prefetch_result.get("reason") or "denied")

    hermes_messages, prefetch_result = _inject_work_report_period_authority(
        hermes_messages, prefetch_result, dated_plan
    )

    agent_route, kb_ask_budget = _resolve_route_for_body(
        body=body,
        messages=messages,
        kb_scope_payload=kb_scope_payload,
        attached=attached,
        prefetch_result=prefetch_result,
    )
    if has_kb_scope and prefetch_result is not None:
        hermes_messages = patch_prefetch_system_message(
            hermes_messages,
            orientg_route=agent_route.value,
            evidence_pack=(prefetch_result or {}).get("evidence_pack"),
            agent_mode=(body.agent_mode or "standard"),
        )

    run_id = (request.headers.get("X-Agent-Run-Id") or "").strip() or None
    if run_id:
        register_agent_run(run_id)

    if agent_route == AgentRoute.fast and prefetch_result:

        def fast_gen():
            try:
                for evt in stream_kb_fast_path_events(
                    tenant_id=tenant_id,
                    user_query=user_query,
                    prefetch_result=prefetch_result or {},
                    prefetch_tool_calls=prefetch_tool_calls,
                    fixtures=fixtures,
                    enabled_skills=body.enabled_skills,
                    model=body.model,
                    hermes_session_id=body.hermes_session_id,
                    run_id=run_id,
                    user_token=token,
                    kb_scope=kb_scope_payload,
                    attached_doc_ids=attached,
                ):
                    yield f"data: {json.dumps(evt, ensure_ascii=False)}\n\n"
                yield "data: [DONE]\n\n"
            finally:
                unregister_agent_run(run_id)

        return StreamingResponse(
            fast_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    if not settings.hermes_configured:
        raise HTTPException(
            status_code=503,
            detail={"code": "hermes_disabled", "message": "流式智能体需要 Hermes", "hint": "见 docs/hermes.md"},
        )

    return StreamingResponse(
        _agent_chat_stream_events(
            token=token,
            uname=uname,
            tenant_id=tenant_id,
            messages=hermes_messages,
            kb_scope_payload=kb_scope_payload,
            attached=attached,
            body=body,
            prefetch_tool_calls=prefetch_tool_calls,
            prefetch_result=prefetch_result,
            fixtures=fixtures,
            run_id=run_id,
            agent_route=agent_route,
            kb_ask_budget=kb_ask_budget,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
