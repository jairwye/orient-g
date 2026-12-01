"""1.2.4.c 飞书身份映射管理 + 轻推/状态探测（admin）。"""

from __future__ import annotations

import hmac

import jwt
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, Field

from backend.config import settings
from backend.services.feishu_due_push import run_due_light_push
from backend.services.feishu_identity_map import (
    delete_mapping,
    list_mappings,
    upsert_mapping,
)
from backend.services.feishu_work_report_bot import (
    bot_status,
    handle_card_action,
    handle_im_message,
    multi_bot_config_placeholder,
)
from backend.services.knowledge_acl import load_fixtures
from backend.services.user_acl_store import get_user

router = APIRouter()
ALGORITHM = "HS256"


def _token(request: Request) -> str | None:
    auth = request.headers.get("Authorization") or ""
    if auth.startswith("Bearer "):
        t = auth[7:].strip()
        if t:
            return t
    hdr = request.headers.get("X-OrientG-Feishu-Bot-Event-Token") or ""
    if hdr.strip():
        return hdr.strip()
    return request.headers.get("X-Auth-Token") or None


def _username(request: Request) -> str | None:
    token = _token(request)
    if not token:
        return None
    try:
        payload = jwt.decode(token, settings.auth_secret, algorithms=[ALGORITHM])
        return (payload.get("sub") or "").strip() or None
    except Exception:
        return None


def _require_admin(request: Request) -> str:
    un = _username(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    user = get_user(un) or {}
    roles = user.get("roles") or []
    if "admin" not in roles:
        raise HTTPException(status_code=403, detail="admin required")
    return un


def _bot_event_service_token_ok(request: Request) -> bool:
    """长连接 Gateway 内网转发：Bearer / 专用头匹配 FEISHU_BOT_EVENT_TOKEN。"""
    expected = (settings.feishu_bot_event_token or "").strip()
    if not expected:
        return False
    got = (_token(request) or "").strip()
    if not got or len(got) != len(expected):
        # 长度不等时仍做一次自比对，避免明显短路
        hmac.compare_digest(expected, expected)
        return False
    return hmac.compare_digest(got, expected)


def _require_admin_or_bot_event_token(request: Request) -> str:
    if _bot_event_service_token_ok(request):
        return "feishu_ws_gateway"
    return _require_admin(request)


def _tenant() -> str:
    return (load_fixtures().get("tenant_id") or "tenant1").strip() or "tenant1"


class MappingBody(BaseModel):
    username: str = Field(..., min_length=1)
    feishu_open_id: str = Field(..., min_length=1)
    feishu_user_id: str | None = None
    note: str | None = None


class DuePushBody(BaseModel):
    dry_run: bool = True
    days_before: int | None = None


class BotEventBody(BaseModel):
    """
    内网 Gateway → Orient-G 事件（非飞书公网 webhook）。

    C10：`chat_id` / `chat_type` / `speaker_open_id` 为群场景预留字段；
    **预留 ≠ 群可写权威**（群写落库本项不做，见 group_write_disabled）。
    """

    open_id: str = Field(..., min_length=1)
    text: str = ""
    message_id: str | None = None
    dry_run: bool = False
    chat_id: str | None = None
    chat_type: str | None = None
    speaker_open_id: str | None = None


class BotCardActionBody(BaseModel):
    """内网 Gateway → 卡片按钮回调（card.action.trigger；同步处理）。"""

    open_id: str = Field(..., min_length=1)
    action: str = Field(..., min_length=1)
    report_id: str | None = None
    chat_id: str | None = None
    dry_run: bool = False


@router.get("/feishu/identity")
def api_list_identity(request: Request):
    _require_admin(request)
    return {"items": list_mappings(_tenant())}


@router.put("/feishu/identity")
def api_upsert_identity(request: Request, body: MappingBody):
    _require_admin(request)
    try:
        row = upsert_mapping(
            _tenant(),
            username=body.username,
            feishu_open_id=body.feishu_open_id,
            feishu_user_id=body.feishu_user_id,
            note=body.note,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e)[:300]) from e
    return {"ok": True, "item": row}


@router.delete("/feishu/identity/{username}")
def api_delete_identity(request: Request, username: str):
    _require_admin(request)
    ok = delete_mapping(_tenant(), username)
    return {"ok": ok}


@router.get("/feishu/bot-status")
def api_bot_status(request: Request):
    _require_admin(request)
    return {
        **bot_status(),
        "multi_bot": multi_bot_config_placeholder(),
        "due_push_enabled": bool(settings.feishu_due_push_enabled),
        "due_push_days_before": int(settings.feishu_due_push_days_before or 1),
    }


@router.post("/feishu/due-push/run")
def api_due_push_run(request: Request, body: DuePushBody):
    _require_admin(request)
    result = run_due_light_push(
        _tenant(),
        dry_run=body.dry_run,
        days_before=body.days_before,
    )
    return result


@router.post("/feishu/bot/event")
def api_bot_event(request: Request, body: BotEventBody, background_tasks: BackgroundTasks):
    """
    内网回调：长连接由本机 WS Gateway（或未来 Hermes）收事件后转发至此。
    鉴权：admin JWT，或 FEISHU_BOT_EVENT_TOKEN（Bearer / X-OrientG-Feishu-Bot-Event-Token）。
    禁止把本 URL 配成飞书「请求网址」公网 webhook。

    写报路径：本 handler 只做映射 + 即时 ACK；scoped Hermes 经 BackgroundTasks 异步跑
    （勿在 feishu_ws_gateway 进程内调用 Hermes）。
    """
    _require_admin_or_bot_event_token(request)

    def _schedule(fn, *args, **kwargs):
        background_tasks.add_task(fn, *args, **kwargs)

    return handle_im_message(
        _tenant(),
        open_id=body.open_id,
        text=body.text,
        message_id=body.message_id,
        dry_run=body.dry_run,
        schedule_async=_schedule,
        chat_id=body.chat_id,
        chat_type=body.chat_type,
        speaker_open_id=body.speaker_open_id or body.open_id,
    )


@router.post("/feishu/bot/card-action")
def api_bot_card_action(request: Request, body: BotCardActionBody):
    """
    内网回调：飞书卡片「确认定稿 / 继续修改」。
    Gateway 须**同步**调用（card.action.trigger 需立即 toast 响应）；勿丢进纯后台线程后空返回。
    """
    _require_admin_or_bot_event_token(request)
    return handle_card_action(
        _tenant(),
        open_id=body.open_id,
        action=body.action,
        report_id=body.report_id,
        chat_id=body.chat_id,
        dry_run=body.dry_run,
    )
