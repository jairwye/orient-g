"""1.2.4.c：飞书长连接 Gateway — 事件映射与内网转发（无真 WS）。"""

from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

import jwt
from fastapi.testclient import TestClient

from backend.config import settings
from backend.services.feishu_ws_gateway_core import (
    build_bot_event_payload,
    extract_text_from_message_content,
    map_im_message_receive_event,
)


def test_extract_text_from_json_content():
    assert extract_text_from_message_content('{"text":"写日报：竞品"}') == "写日报：竞品"
    assert extract_text_from_message_content("plain") == "plain"
    assert extract_text_from_message_content("") == ""
    assert extract_text_from_message_content(None) == ""


def test_map_im_message_receive_v1_dict():
    raw = {
        "schema": "2.0",
        "header": {"event_type": "im.message.receive_v1"},
        "event": {
            "sender": {
                "sender_id": {"open_id": "ou_abc123", "user_id": "u1"},
                "sender_type": "user",
            },
            "message": {
                "message_id": "om_msg_1",
                "message_type": "text",
                "chat_id": "oc_p2p_1",
                "chat_type": "p2p",
                "content": json.dumps({"text": "写日报：核对发票"}, ensure_ascii=False),
            },
        },
    }
    mapped = map_im_message_receive_event(raw)
    assert mapped is not None
    assert mapped["open_id"] == "ou_abc123"
    assert mapped["text"] == "写日报：核对发票"
    assert mapped["message_id"] == "om_msg_1"
    # C10：群/私聊字段预留（预留 ≠ 群可写权威）
    assert mapped["chat_id"] == "oc_p2p_1"
    assert mapped["chat_type"] == "p2p"
    assert mapped["speaker_open_id"] == "ou_abc123"


def test_c10_map_group_reserves_chat_and_speaker_fields():
    """群消息：Gateway 映射须带上 chat_id / chat_type / 发言人；不暗示可写权威。"""
    raw = {
        "schema": "2.0",
        "header": {"event_type": "im.message.receive_v1"},
        "event": {
            "sender": {
                "sender_id": {"open_id": "ou_speaker_9", "user_id": "u9"},
                "sender_type": "user",
            },
            "message": {
                "message_id": "om_g_1",
                "message_type": "text",
                "chat_id": "oc_group_reserved",
                "chat_type": "group",
                "content": json.dumps({"text": "写日报：群内"}, ensure_ascii=False),
            },
        },
    }
    mapped = map_im_message_receive_event(raw)
    assert mapped is not None
    assert mapped["chat_id"] == "oc_group_reserved"
    assert mapped["chat_type"] == "group"
    assert mapped["speaker_open_id"] == "ou_speaker_9"
    assert mapped["open_id"] == "ou_speaker_9"


def test_map_skips_non_text_or_missing_open_id():
    assert (
        map_im_message_receive_event(
            {
                "event": {
                    "sender": {"sender_id": {"open_id": "ou_x"}},
                    "message": {
                        "message_id": "om_1",
                        "message_type": "image",
                        "content": "{}",
                    },
                }
            }
        )
        is None
    )
    assert (
        map_im_message_receive_event(
            {
                "event": {
                    "sender": {"sender_id": {}},
                    "message": {
                        "message_id": "om_1",
                        "message_type": "text",
                        "content": '{"text":"hi"}',
                    },
                }
            }
        )
        is None
    )


def test_build_bot_event_payload_defaults():
    body = build_bot_event_payload(
        open_id="ou_x",
        text="写周报",
        message_id="om_1",
        dry_run=True,
        chat_id="oc_x",
        chat_type="group",
        speaker_open_id="ou_x",
    )
    assert body["open_id"] == "ou_x"
    assert body["text"] == "写周报"
    assert body["message_id"] == "om_1"
    assert body["dry_run"] is True
    assert body["chat_id"] == "oc_x"
    assert body["chat_type"] == "group"
    assert body["speaker_open_id"] == "ou_x"


def test_forward_bot_event_posts_json(monkeypatch):
    from backend.services import feishu_ws_gateway_core as core

    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"ok": True, "code": "dry_run"}
    mock_resp.raise_for_status = MagicMock()
    mock_client = MagicMock()
    mock_client.__enter__.return_value = mock_client
    mock_client.__exit__.return_value = None
    mock_client.post.return_value = mock_resp

    with patch.object(core.httpx, "Client", return_value=mock_client):
        out = core.forward_bot_event_http(
            base_url="http://127.0.0.1:8000",
            bearer_token="tok",
            open_id="ou_x",
            text="写日报",
            message_id="om_1",
            dry_run=True,
        )
    assert out["ok"] is True
    mock_client.post.assert_called_once()
    args, kwargs = mock_client.post.call_args
    assert args[0].endswith("/api/admin/feishu/bot/event")
    assert kwargs["headers"]["Authorization"] == "Bearer tok"
    assert kwargs["json"]["open_id"] == "ou_x"
    assert kwargs["json"]["dry_run"] is True


def test_bot_event_accepts_service_token(monkeypatch):
    """内网 Gateway 可用 FEISHU_BOT_EVENT_TOKEN，不必每次发 admin JWT。"""
    from backend.main import app

    monkeypatch.setattr(settings, "feishu_bot_event_token", "gw-svc-secret", raising=False)
    client = TestClient(app)
    r = client.post(
        "/api/admin/feishu/bot/event",
        headers={"Authorization": "Bearer gw-svc-secret"},
        json={
            "open_id": "ou_never_mapped_gw",
            "text": "写日报：x",
            "dry_run": True,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is False
    assert body["code"] == "unmapped"


def test_bot_event_rejects_bad_token(monkeypatch):
    from backend.main import app

    monkeypatch.setattr(settings, "feishu_bot_event_token", "gw-svc-secret", raising=False)
    client = TestClient(app)
    r = client.post(
        "/api/admin/feishu/bot/event",
        headers={"Authorization": "Bearer wrong"},
        json={"open_id": "ou_x", "text": "hi", "dry_run": True},
    )
    assert r.status_code in (401, 403)


def test_bot_event_still_accepts_admin_jwt(monkeypatch):
    from backend.main import app

    monkeypatch.setattr(settings, "feishu_bot_event_token", "gw-svc-secret", raising=False)
    token = jwt.encode({"sub": "admin"}, settings.auth_secret, algorithm="HS256")
    client = TestClient(app)
    r = client.post(
        "/api/admin/feishu/bot/event",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "open_id": "ou_never_mapped_admin",
            "text": "写日报：y",
            "dry_run": True,
        },
    )
    assert r.status_code == 200
    assert r.json()["code"] == "unmapped"
