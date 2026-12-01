"""
汇报结果卡跨进程桥：MCP stdio 子进程 → API 进程内缓存 → Agent SSE done.public_card。

与 hermes_token_bridge 同形态：进程内 dict + 可选 HTTP 回写。
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Optional

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_store: dict[str, tuple[dict[str, Any], float]] = {}
_TTL_S = 3600


def _normalize_key(session_key: str | None) -> str:
    from backend.services.hermes_token_bridge import normalize_session_key

    return normalize_session_key(session_key or "")


def remember(session_key: str | None, card: dict[str, Any] | None, *, ttl_seconds: int = _TTL_S) -> None:
    key = _normalize_key(session_key)
    if not key or not isinstance(card, dict) or not card:
        return
    expires = time.time() + max(1, int(ttl_seconds))
    with _lock:
        _store[key] = (dict(card), expires)


def take(session_key: str | None) -> Optional[dict[str, Any]]:
    """取出并清除会话上一次结果卡（供 SSE done 一次性附带）。"""
    key = _normalize_key(session_key)
    if not key:
        return None
    now = time.time()
    with _lock:
        entry = _store.pop(key, None)
        if not entry:
            return None
        card, expires = entry
        if now >= expires:
            return None
        return dict(card)


def peek(session_key: str | None) -> Optional[dict[str, Any]]:
    key = _normalize_key(session_key)
    if not key:
        return None
    now = time.time()
    with _lock:
        entry = _store.get(key)
        if not entry:
            return None
        card, expires = entry
        if now >= expires:
            _store.pop(key, None)
            return None
        return dict(card)


def reset_for_tests() -> None:
    with _lock:
        _store.clear()


def extract_card_from_tool_calls(tool_calls: list[Any] | None) -> Optional[dict[str, Any]]:
    """从 done.tool_calls 中取最近一条 work_report 工具结果的 card。"""
    if not tool_calls:
        return None
    last: dict[str, Any] | None = None
    for tc in tool_calls:
        if not isinstance(tc, dict):
            continue
        name = str(tc.get("name") or "")
        if "work_report" not in name:
            continue
        result = tc.get("result") if isinstance(tc.get("result"), dict) else tc
        card = result.get("card") if isinstance(result, dict) else None
        if not isinstance(card, dict):
            card = result.get("public_card") if isinstance(result, dict) else None
        if isinstance(card, dict) and card:
            last = dict(card)
    return last


def resolve_public_card_for_sse(
    *,
    hermes_session_key: str | None = None,
    tool_calls: list[Any] | None = None,
    existing: dict[str, Any] | None = None,
) -> Optional[dict[str, Any]]:
    if isinstance(existing, dict) and existing:
        return dict(existing)
    card = take(hermes_session_key)
    if card:
        return card
    return extract_card_from_tool_calls(tool_calls)


def publish_public_card(hermes_session_key: str | None, card: dict[str, Any] | None) -> None:
    """MCP 成功写报后调用：本进程 remember + 尽量 HTTP 回写 API 进程。"""
    if not isinstance(card, dict) or not card:
        return
    remember(hermes_session_key, card)
    key = _normalize_key(hermes_session_key)
    if not key:
        return
    try:
        from backend.services.hermes_bridge_http import post_work_report_card

        post_work_report_card(key, card)
    except Exception:
        logger.debug("publish_public_card HTTP failed for %s", key[:24], exc_info=True)
