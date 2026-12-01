"""
1.2.4.c 飞书长连接 Gateway 核心（无 lark 运行时依赖）。

职责：
- 把 im.message.receive_v1（dict / SDK 事件）映射为 Orient-G BotEventBody
- 经内网 HTTP 转发到 POST /api/admin/feishu/bot/event

真 WS 客户端见 backend/scripts/feishu_ws_gateway.py（依赖 lark-oapi）。
"""
from __future__ import annotations

import json
import logging
from typing import Any

import httpx

logger = logging.getLogger(__name__)

BOT_EVENT_PATH = "/api/admin/feishu/bot/event"
BOT_CARD_ACTION_PATH = "/api/admin/feishu/bot/card-action"


def extract_text_from_message_content(content: str | None) -> str:
    raw = (content or "").strip()
    if not raw:
        return ""
    if raw.startswith("{"):
        try:
            obj = json.loads(raw)
            if isinstance(obj, dict):
                return str(obj.get("text") or "").strip()
        except json.JSONDecodeError:
            pass
    return raw


def _as_dict(obj: Any) -> dict[str, Any]:
    if obj is None:
        return {}
    if isinstance(obj, dict):
        return obj
    # lark SDK 模型：常见属性 + __dict__（过滤私有）
    keys = (
        "event",
        "header",
        "schema",
        "sender",
        "message",
        "sender_id",
        "open_id",
        "user_id",
        "message_id",
        "message_type",
        "content",
        "chat_id",
        "chat_type",
        "sender_type",
    )
    out: dict[str, Any] = {}
    for key in keys:
        if hasattr(obj, key):
            out[key] = getattr(obj, key)
    if not out and hasattr(obj, "__dict__"):
        for k, v in vars(obj).items():
            if not str(k).startswith("_"):
                out[k] = v
    return out


def map_im_message_receive_event(raw: Any) -> dict[str, str] | None:
    """
    解析接收消息事件 → {open_id, text, message_id, chat_id, chat_type, speaker_open_id}。

    C10：`chat_id` / `chat_type` / 发言人（speaker_open_id）预留进事件体；
    **预留 ≠ 群可写权威**（群写权威本项不做，见 handle_im_message group_write_disabled）。
    非文本或无 open_id 时返回 None（调用方应静默跳过）。
    """
    root = _as_dict(raw)
    event = _as_dict(root.get("event") if "event" in root else raw)
    if not event and hasattr(raw, "event"):
        event = _as_dict(getattr(raw, "event"))

    sender = _as_dict(event.get("sender"))
    sender_id = _as_dict(sender.get("sender_id"))
    open_id = str(sender_id.get("open_id") or "").strip()
    if not open_id and hasattr(sender.get("sender_id") or object(), "open_id"):
        open_id = str(getattr(sender.get("sender_id"), "open_id") or "").strip()

    message = _as_dict(event.get("message"))
    msg_type = str(message.get("message_type") or "").strip().lower()
    if msg_type and msg_type != "text":
        return None

    content = message.get("content")
    if content is not None and not isinstance(content, str):
        content = str(content)
    text = extract_text_from_message_content(content if isinstance(content, str) else None)
    message_id = str(message.get("message_id") or "").strip()
    chat_id = str(message.get("chat_id") or "").strip()
    chat_type = str(message.get("chat_type") or "").strip().lower()

    if not open_id:
        return None
    return {
        "open_id": open_id,
        "text": text,
        "message_id": message_id,
        "chat_id": chat_id,
        "chat_type": chat_type,
        "speaker_open_id": open_id,
    }


def build_bot_event_payload(
    *,
    open_id: str,
    text: str,
    message_id: str | None = None,
    dry_run: bool = False,
    chat_id: str | None = None,
    chat_type: str | None = None,
    speaker_open_id: str | None = None,
) -> dict[str, Any]:
    """内网 BotEventBody。群字段仅预留透传，不表示已开通群写权威。"""
    oid = (open_id or "").strip()
    speaker = (speaker_open_id or "").strip() or oid
    return {
        "open_id": oid,
        "text": text or "",
        "message_id": (message_id or None) or None,
        "dry_run": bool(dry_run),
        "chat_id": (chat_id or "").strip() or None,
        "chat_type": (chat_type or "").strip().lower() or None,
        "speaker_open_id": speaker or None,
    }


def forward_bot_event_http(
    *,
    base_url: str,
    bearer_token: str,
    open_id: str,
    text: str,
    message_id: str | None = None,
    dry_run: bool = False,
    chat_id: str | None = None,
    chat_type: str | None = None,
    speaker_open_id: str | None = None,
    timeout_s: float = 30.0,
) -> dict[str, Any]:
    """同步转发到 Orient-G admin bot/event（调用方应在后台线程，以便 WS ACK 尽快返回）。"""
    root = (base_url or "").rstrip("/")
    url = f"{root}{BOT_EVENT_PATH}"
    payload = build_bot_event_payload(
        open_id=open_id,
        text=text,
        message_id=message_id,
        dry_run=dry_run,
        chat_id=chat_id,
        chat_type=chat_type,
        speaker_open_id=speaker_open_id,
    )
    headers = {
        "Authorization": f"Bearer {(bearer_token or '').strip()}",
        "Content-Type": "application/json",
    }
    with httpx.Client(timeout=timeout_s) as client:
        resp = client.post(url, headers=headers, json=payload)
        resp.raise_for_status()
        data = resp.json()
        return data if isinstance(data, dict) else {"ok": True, "raw": data}


def map_card_action_trigger(raw: Any) -> dict[str, Any] | None:
    """
    解析 p2.card.action.trigger → {open_id, action, report_id, chat_id}。
    value 须含 orientg=work_report_confirm 与 action。
    """
    root = _as_dict(raw)
    event = _as_dict(root.get("event") if "event" in root else raw)
    if not event and hasattr(raw, "event"):
        event = _as_dict(getattr(raw, "event"))

    operator = _as_dict(event.get("operator"))
    open_id = str(operator.get("open_id") or "").strip()
    if not open_id and hasattr(event.get("operator") or object(), "open_id"):
        open_id = str(getattr(event.get("operator"), "open_id") or "").strip()

    action_obj = _as_dict(event.get("action"))
    value = action_obj.get("value")
    if value is not None and not isinstance(value, dict):
        value = _as_dict(value)
    if not isinstance(value, dict):
        value = {}

    context = _as_dict(event.get("context"))
    chat_id = str(context.get("open_chat_id") or "").strip()
    if not chat_id and value.get("chat_id"):
        chat_id = str(value.get("chat_id") or "").strip()

    action = str(value.get("action") or "").strip()
    report_id = str(value.get("report_id") or "").strip()
    marker = str(value.get("orientg") or "").strip()

    if not open_id or not action:
        return None
    if marker and marker != "work_report_confirm":
        return None
    return {
        "open_id": open_id,
        "action": action,
        "report_id": report_id,
        "chat_id": chat_id,
    }


def build_bot_card_action_payload(
    *,
    open_id: str,
    action: str,
    report_id: str | None = None,
    chat_id: str | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    return {
        "open_id": (open_id or "").strip(),
        "action": (action or "").strip(),
        "report_id": (report_id or "").strip() or None,
        "chat_id": (chat_id or "").strip() or None,
        "dry_run": bool(dry_run),
    }


def forward_bot_card_action_http(
    *,
    base_url: str,
    bearer_token: str,
    open_id: str,
    action: str,
    report_id: str | None = None,
    chat_id: str | None = None,
    dry_run: bool = False,
    timeout_s: float = 60.0,
) -> dict[str, Any]:
    """
    **同步**转发卡片动作（finalize 可能触达编排器/镜像，超时宜宽松）。
    Gateway 卡片回调必须等本响应再返回飞书 toast。
    """
    root = (base_url or "").rstrip("/")
    url = f"{root}{BOT_CARD_ACTION_PATH}"
    payload = build_bot_card_action_payload(
        open_id=open_id,
        action=action,
        report_id=report_id,
        chat_id=chat_id,
        dry_run=dry_run,
    )
    headers = {
        "Authorization": f"Bearer {(bearer_token or '').strip()}",
        "Content-Type": "application/json",
    }
    with httpx.Client(timeout=timeout_s) as client:
        resp = client.post(url, headers=headers, json=payload)
        resp.raise_for_status()
        data = resp.json()
        return data if isinstance(data, dict) else {"ok": True, "raw": data}
