"""
1.2.4.c C11：飞书 Bot 私聊多轮会话绑定（进程内）。

key = tenant + open_id + chat_id（缺省 p2p）。
状态机：collecting → confirm_pending → finalized。
不定稿不自动 finalize；仅显式确认（文本「定稿」或卡片按钮）才推进。
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any, Literal

SessionState = Literal["collecting", "confirm_pending", "finalized"]

_MAX_HISTORY = 12
_TTL_S = 6 * 3600  # 6h 无活动则过期

_lock = threading.RLock()
_STORE: dict[str, "BotReportSession"] = {}


@dataclass
class BotReportSession:
    tenant_id: str
    open_id: str
    chat_id: str | None
    username: str
    state: SessionState = "collecting"
    history: list[dict[str, str]] = field(default_factory=list)
    draft_report_id: str | None = None
    report_kind: str | None = None
    period: str | None = None
    hermes_session_id: str | None = None
    updated_at: float = field(default_factory=time.time)

    def touch(self) -> None:
        self.updated_at = time.time()

    def append_turn(self, role: str, content: str) -> None:
        text = (content or "").strip()
        if not text:
            return
        r = (role or "user").strip().lower()
        if r not in {"user", "assistant", "system"}:
            r = "user"
        self.history.append({"role": r, "content": text[:4000]})
        if len(self.history) > _MAX_HISTORY:
            self.history = self.history[-_MAX_HISTORY:]
        self.touch()

    def to_public(self) -> dict[str, Any]:
        return {
            "open_id": self.open_id,
            "chat_id": self.chat_id,
            "username": self.username,
            "state": self.state,
            "draft_report_id": self.draft_report_id,
            "report_kind": self.report_kind,
            "period": self.period,
            "history_len": len(self.history),
            "hermes_session_id": self.hermes_session_id,
            "updated_at": self.updated_at,
        }


def session_key(
    tenant_id: str,
    open_id: str,
    chat_id: str | None = None,
) -> str:
    tid = (tenant_id or "").strip() or "tenant1"
    oid = (open_id or "").strip()
    cid = (chat_id or "").strip() or "p2p"
    return f"{tid}:{oid}:{cid}"


def _expired(sess: BotReportSession, *, now: float | None = None) -> bool:
    t = now if now is not None else time.time()
    return (t - float(sess.updated_at or 0)) > _TTL_S


def get_session(
    tenant_id: str,
    open_id: str,
    chat_id: str | None = None,
) -> BotReportSession | None:
    key = session_key(tenant_id, open_id, chat_id)
    with _lock:
        sess = _STORE.get(key)
        if sess is None:
            return None
        if _expired(sess):
            _STORE.pop(key, None)
            return None
        return sess


def get_or_create_session(
    tenant_id: str,
    *,
    open_id: str,
    username: str,
    chat_id: str | None = None,
) -> BotReportSession:
    key = session_key(tenant_id, open_id, chat_id)
    with _lock:
        sess = _STORE.get(key)
        if sess is not None and not _expired(sess):
            if username and sess.username != username:
                sess.username = username
            sess.touch()
            return sess
        sess = BotReportSession(
            tenant_id=(tenant_id or "").strip() or "tenant1",
            open_id=(open_id or "").strip(),
            chat_id=(chat_id or "").strip() or None,
            username=(username or "").strip(),
        )
        _STORE[key] = sess
        return sess


def save_session(sess: BotReportSession) -> None:
    key = session_key(sess.tenant_id, sess.open_id, sess.chat_id)
    with _lock:
        sess.touch()
        _STORE[key] = sess


def clear_session(
    tenant_id: str,
    open_id: str,
    chat_id: str | None = None,
) -> bool:
    key = session_key(tenant_id, open_id, chat_id)
    with _lock:
        return _STORE.pop(key, None) is not None


def reset_store_for_tests() -> None:
    """单测隔离：清空全部会话。"""
    with _lock:
        _STORE.clear()


def mark_confirm_pending(
    sess: BotReportSession,
    *,
    draft_report_id: str,
    report_kind: str | None = None,
    period: str | None = None,
) -> None:
    sess.draft_report_id = (draft_report_id or "").strip() or None
    if report_kind:
        sess.report_kind = report_kind
    if period:
        sess.period = period
    if sess.draft_report_id:
        sess.state = "confirm_pending"
    sess.touch()
    save_session(sess)


def mark_collecting(sess: BotReportSession) -> None:
    sess.state = "collecting"
    sess.touch()
    save_session(sess)


def mark_finalized(sess: BotReportSession) -> None:
    sess.state = "finalized"
    sess.touch()
    save_session(sess)
