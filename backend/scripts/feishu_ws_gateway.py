#!/usr/bin/env python3
"""
1.2.4.c 飞书财务汇报 Bot — WebSocket 长连接 Gateway（单活）。

为何独立进程（非 Hermes）：
- 本仓库 Hermes 文档未就绪 FEISHU_CONNECTION_MODE=websocket 冒烟；
- 官方 lark-oapi WS 客户端可在本机出站 HTTPS 直接连 open.feishu.cn，无需公网 Webhook。

用法（项目根，先起 backend）：

  # 1) .env：FEISHU_BOT_APP_ID/SECRET、FEISHU_BOT_EVENT_TOKEN、FEISHU_CONNECTION_MODE=websocket
  # 2) 安装：pip install lark-oapi
  # 3) 启动 Gateway（保存飞书控制台「使用长连接接收事件」之前必须在线）：
  .\\.venv\\Scripts\\python.exe -m backend.scripts.feishu_ws_gateway

可选参数：
  --dry-run          转发时 dry_run=true（不落库）
  --base-url URL     默认 FEISHU_WS_FORWARD_BASE_URL 或 http://127.0.0.1:8000
  --check-only       只校验凭证/模式并探测出站，不挂 WS

控制台下一步见 docs/feishu-work-report-mirror.md「应用 B」事件订阅（约 478–481 行）。
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
import threading
from pathlib import Path

# 保证以「项目根」为 cwd 时能 import backend.*
_ROOT = Path(__file__).resolve().parents[2]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("feishu_ws_gateway")


def _load_settings():
    from backend.config import settings

    return settings


def _resolve_bearer(settings) -> str:
    tok = (getattr(settings, "feishu_bot_event_token", None) or "").strip()
    if tok:
        return tok
    # 开发便利：未配服务令牌时，用 AUTH_SECRET 签 admin JWT（须存在 admin 用户）
    import jwt

    un = (os.environ.get("FEISHU_WS_ADMIN_USERNAME") or "admin").strip() or "admin"
    return jwt.encode({"sub": un}, settings.auth_secret, algorithm="HS256")


def _probe_outbound() -> dict:
    """轻量出站探测（非完整 S3 关单）。"""
    import httpx

    url = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal"
    try:
        r = httpx.post(url, json={"app_id": "cli_probe", "app_secret": "x"}, timeout=10.0)
        # 任意 HTTP 响应即说明 TCP/TLS 可达（凭证错也会 4xx）
        return {"ok": True, "status_code": r.status_code, "host": "open.feishu.cn"}
    except Exception as e:
        return {"ok": False, "error": str(e)[:300]}


def _schedule_forward(
    *,
    base_url: str,
    bearer: str,
    open_id: str,
    text: str,
    message_id: str | None,
    dry_run: bool,
    chat_id: str | None = None,
    chat_type: str | None = None,
    speaker_open_id: str | None = None,
) -> None:
    from backend.services.feishu_ws_gateway_core import forward_bot_event_http

    def _run() -> None:
        try:
            out = forward_bot_event_http(
                base_url=base_url,
                bearer_token=bearer,
                open_id=open_id,
                text=text,
                message_id=message_id,
                dry_run=dry_run,
                chat_id=chat_id,
                chat_type=chat_type,
                speaker_open_id=speaker_open_id,
            )
            fr = out.get("feishu_reply") if isinstance(out.get("feishu_reply"), dict) else {}
            logger.info(
                "forwarded bot/event open_id=%s… chat_type=%s code=%s ok=%s feishu_reply_ok=%s",
                open_id[:8],
                chat_type or "-",
                out.get("code"),
                out.get("ok"),
                (fr or {}).get("ok"),
            )
        except Exception:
            logger.exception("forward bot/event failed open_id=%s…", open_id[:8])

    threading.Thread(target=_run, name="feishu-bot-forward", daemon=True).start()


def run_ws(*, dry_run: bool, base_url: str) -> None:
    try:
        import lark_oapi as lark
    except ImportError as e:
        raise SystemExit(
            "缺少 lark-oapi。请在项目 venv 执行: pip install 'lark-oapi>=1.4.0'"
        ) from e

    settings = _load_settings()
    mode = (settings.feishu_connection_mode or "disabled").strip().lower()
    if mode not in {"websocket", "ws", "long_connection"}:
        raise SystemExit(
            "FEISHU_CONNECTION_MODE 须为 websocket 才启动长连接"
            f"（当前={settings.feishu_connection_mode!r}）。"
            "默认 disabled 是安全态；联调时在 .env 改成 websocket。"
        )
    app_id, app_secret = settings.feishu_bot_app_credentials
    if not app_id or not app_secret:
        raise SystemExit("未配置 FEISHU_BOT_APP_ID / FEISHU_BOT_APP_SECRET（勿回退误用镜像 App 抢连接）。")

    bearer = _resolve_bearer(settings)
    logger.info(
        "starting Feishu WS gateway app_id_suffix=%s base_url=%s dry_run=%s single-live",
        app_id[-6:] if len(app_id) >= 6 else app_id,
        base_url,
        dry_run,
    )

    def on_message(data) -> None:
        # 尽快返回：SDK 在 handler 返回后向飞书 ACK；业务转发放到后台线程
        from backend.services.feishu_ws_gateway_core import map_im_message_receive_event

        mapped = map_im_message_receive_event(data)
        if not mapped:
            logger.info("skip event (non-text or missing open_id)")
            return
        logger.info(
            "im.message receive open_id=%s… chat_type=%s text_len=%s message_id=%s",
            mapped["open_id"][:8],
            (mapped.get("chat_type") or "-")[:16],
            len(mapped.get("text") or ""),
            (mapped.get("message_id") or "")[:16] or "-",
        )
        _schedule_forward(
            base_url=base_url,
            bearer=bearer,
            open_id=mapped["open_id"],
            text=mapped["text"],
            message_id=mapped.get("message_id") or None,
            dry_run=dry_run,
            chat_id=mapped.get("chat_id") or None,
            chat_type=mapped.get("chat_type") or None,
            speaker_open_id=mapped.get("speaker_open_id") or mapped["open_id"],
        )

    def on_card_action(data):
        """
        card.action.trigger 为**回调**：须同步返回 toast。
        因此同步 HTTP → backend /feishu/bot/card-action（与 im.message 异步转发不同）。
        """
        from lark_oapi.event.callback.model.p2_card_action_trigger import (
            P2CardActionTriggerResponse,
        )

        from backend.services.feishu_ws_gateway_core import (
            forward_bot_card_action_http,
            map_card_action_trigger,
        )

        mapped = map_card_action_trigger(data)
        if not mapped:
            logger.info("skip card action (missing open_id/action or foreign card)")
            return P2CardActionTriggerResponse(
                {
                    "toast": {
                        "type": "info",
                        "content": "未识别的卡片操作",
                    }
                }
            )
        logger.info(
            "card.action open_id=%s… action=%s report_id=%s…",
            mapped["open_id"][:8],
            mapped.get("action"),
            (mapped.get("report_id") or "")[:12] or "-",
        )
        try:
            out = forward_bot_card_action_http(
                base_url=base_url,
                bearer_token=bearer,
                open_id=mapped["open_id"],
                action=mapped["action"],
                report_id=mapped.get("report_id") or None,
                chat_id=mapped.get("chat_id") or None,
                dry_run=dry_run,
            )
            toast = out.get("toast") if isinstance(out.get("toast"), dict) else None
            if not toast:
                ok = bool(out.get("ok"))
                toast = {
                    "type": "success" if ok else "error",
                    "content": str(out.get("reply") or ("完成" if ok else "失败"))[:80],
                }
            return P2CardActionTriggerResponse({"toast": toast})
        except Exception as e:
            logger.exception("card action forward failed")
            return P2CardActionTriggerResponse(
                {
                    "toast": {
                        "type": "error",
                        "content": f"处理失败：{str(e)[:60]}",
                    }
                }
            )

    event_handler = (
        lark.EventDispatcherHandler.builder("", "")
        .register_p2_im_message_receive_v1(on_message)
        .register_p2_card_action_trigger(on_card_action)
        .build()
    )
    cli = lark.ws.Client(
        app_id,
        app_secret,
        event_handler=event_handler,
        log_level=lark.LogLevel.INFO,
    )
    logger.info(
        "WS client connecting… 保持本进程在线后，再去飞书控制台保存「使用长连接接收事件」"
    )
    cli.start()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Orient-G Feishu Bot WebSocket Gateway")
    parser.add_argument("--dry-run", action="store_true", help="转发 dry_run=true，不落库")
    parser.add_argument(
        "--base-url",
        default="",
        help="Orient-G backend 根 URL（默认 FEISHU_WS_FORWARD_BASE_URL 或 http://127.0.0.1:8000）",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="仅校验配置 + 出站探测，不启动 WS",
    )
    args = parser.parse_args(argv)

    settings = _load_settings()
    base = (
        (args.base_url or "").strip()
        or (getattr(settings, "feishu_ws_forward_base_url", None) or "").strip()
        or (getattr(settings, "orientg_internal_base_url", None) or "").strip()
        or "http://127.0.0.1:8000"
    )

    probe = _probe_outbound()
    logger.info("outbound probe open.feishu.cn: %s", probe)
    if args.check_only:
        aid, _ = settings.feishu_bot_app_credentials
        print(
            {
                "connection_mode": settings.feishu_connection_mode,
                "bot_configured": settings.feishu_bot_configured,
                "app_id_suffix": (aid[-6:] if len(aid) >= 6 else aid),
                "event_token_configured": bool((settings.feishu_bot_event_token or "").strip()),
                "forward_base_url": base,
                "outbound": probe,
            }
        )
        return 0 if probe.get("ok") else 2

    if not probe.get("ok"):
        logger.warning("出站探测失败，仍尝试连 WS（若本机代理/防火墙拦截会卡住）: %s", probe)

    run_ws(dry_run=bool(args.dry_run), base_url=base)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
