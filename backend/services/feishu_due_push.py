"""
1.2.4.c 飞书到期轻推（控频）。

基线：每事项到期前 N 天（默认 1）最多一条；仅已映射用户。
与 a 侧写报追问并存，不站内催办条。

本期：从 work_report_index 的「跨期/待办」线索抽取到期日（YYYY-MM-DD）；
无明确到期日则跳过。出站发消息需飞书 bot 凭证；未配置时 dry-run 记日志。
"""
from __future__ import annotations

import logging
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any

import httpx
from sqlalchemy import text

from backend.config import settings
from backend.database import get_db
from backend.services.feishu_identity_map import get_username_by_open_id, list_mappings

logger = logging.getLogger(__name__)

FEISHU_BASE = "https://open.feishu.cn/open-apis"
_DATE_RE = re.compile(r"(20\d{2}-\d{2}-\d{2})")


def ensure_due_push_log_table() -> None:
    with get_db() as db:
        db.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS feishu_due_push_log (
                    tenant_id TEXT NOT NULL,
                    item_key TEXT NOT NULL,
                    username TEXT NOT NULL,
                    due_date TEXT NOT NULL,
                    pushed_on TEXT NOT NULL,
                    created_at TIMESTAMP,
                    PRIMARY KEY (tenant_id, item_key, pushed_on)
                )
                """
            )
        )


def _today() -> date:
    return datetime.now(timezone.utc).date()


def parse_due_date_from_snippet(snippet: str) -> date | None:
    m = _DATE_RE.search(snippet or "")
    if not m:
        return None
    try:
        return date.fromisoformat(m.group(1))
    except ValueError:
        return None


def item_key_for(report_id: str, due: date, snippet: str) -> str:
    snip = re.sub(r"\s+", " ", (snippet or "").strip())[:80]
    return f"{report_id}|{due.isoformat()}|{snip}"


def already_pushed(tenant_id: str, item_key: str, pushed_on: str) -> bool:
    ensure_due_push_log_table()
    with get_db() as db:
        row = db.execute(
            text(
                """
                SELECT 1 FROM feishu_due_push_log
                WHERE tenant_id=:t AND item_key=:k AND pushed_on=:p
                LIMIT 1
                """
            ),
            {"t": tenant_id, "k": item_key, "p": pushed_on},
        ).fetchone()
    return bool(row)


def record_push(tenant_id: str, item_key: str, username: str, due: date, pushed_on: str) -> None:
    ensure_due_push_log_table()
    with get_db() as db:
        db.execute(
            text(
                """
                INSERT INTO feishu_due_push_log
                    (tenant_id, item_key, username, due_date, pushed_on, created_at)
                VALUES (:t, :k, :u, :d, :p, :c)
                ON CONFLICT (tenant_id, item_key, pushed_on) DO NOTHING
                """
            ),
            {
                "t": tenant_id,
                "k": item_key,
                "u": username,
                "d": due.isoformat(),
                "p": pushed_on,
                "c": datetime.now(timezone.utc).replace(tzinfo=None),
            },
        )


def _bot_token() -> str:
    aid, sec = settings.feishu_bot_app_credentials
    if not aid or not sec:
        raise ValueError("feishu_bot_not_configured")
    resp = httpx.post(
        f"{FEISHU_BASE}/auth/v3/tenant_access_token/internal",
        json={"app_id": aid, "app_secret": sec},
        timeout=10.0,
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") != 0:
        raise ValueError(data.get("msg", "bot token failed"))
    return data["tenant_access_token"]


def send_feishu_text(
    open_id: str,
    text_body: str,
    *,
    dry_run: bool = False,
    reply_to_message_id: str | None = None,
) -> dict[str, Any]:
    """向 open_id 发文本；若给 reply_to_message_id 则走消息 reply 接口（IM 线程更自然）。"""
    import json as _json

    if dry_run or not settings.feishu_bot_configured:
        logger.info("feishu due push dry-run → %s: %s", open_id, text_body[:200])
        return {"ok": True, "dry_run": True}
    token = _bot_token()
    content = _json.dumps({"text": text_body}, ensure_ascii=False)
    mid = (reply_to_message_id or "").strip()
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if mid:
        resp = httpx.post(
            f"{FEISHU_BASE}/im/v1/messages/{mid}/reply",
            headers=headers,
            json={"msg_type": "text", "content": content},
            timeout=15.0,
        )
    else:
        payload = {
            "receive_id": open_id,
            "msg_type": "text",
            "content": content,
        }
        resp = httpx.post(
            f"{FEISHU_BASE}/im/v1/messages",
            headers=headers,
            params={"receive_id_type": "open_id"},
            json=payload,
            timeout=15.0,
        )
    data = resp.json()
    if resp.status_code != 200 or data.get("code") != 0:
        raise ValueError(data.get("msg") or resp.text)
    return {
        "ok": True,
        "dry_run": False,
        "message_id": (data.get("data") or {}).get("message_id"),
        "replied": bool(mid),
    }


def send_feishu_interactive(
    open_id: str,
    card: dict[str, Any],
    *,
    dry_run: bool = False,
    reply_to_message_id: str | None = None,
) -> dict[str, Any]:
    """向 open_id 发互动卡片（msg_type=interactive）。"""
    import json as _json

    if dry_run or not settings.feishu_bot_configured:
        logger.info("feishu interactive dry-run → %s keys=%s", open_id, list((card or {}).keys())[:8])
        return {"ok": True, "dry_run": True, "msg_type": "interactive"}
    token = _bot_token()
    content = _json.dumps(card or {}, ensure_ascii=False)
    mid = (reply_to_message_id or "").strip()
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if mid:
        resp = httpx.post(
            f"{FEISHU_BASE}/im/v1/messages/{mid}/reply",
            headers=headers,
            json={"msg_type": "interactive", "content": content},
            timeout=15.0,
        )
    else:
        payload = {
            "receive_id": open_id,
            "msg_type": "interactive",
            "content": content,
        }
        resp = httpx.post(
            f"{FEISHU_BASE}/im/v1/messages",
            headers=headers,
            params={"receive_id_type": "open_id"},
            json=payload,
            timeout=15.0,
        )
    data = resp.json()
    if resp.status_code != 200 or data.get("code") != 0:
        raise ValueError(data.get("msg") or resp.text)
    return {
        "ok": True,
        "dry_run": False,
        "msg_type": "interactive",
        "message_id": (data.get("data") or {}).get("message_id"),
        "replied": bool(mid),
    }


def collect_due_candidates(
    tenant_id: str,
    *,
    days_before: int | None = None,
    today: date | None = None,
) -> list[dict[str, Any]]:
    """从映射用户的未提交汇报跨期节抽取到期日，筛出「到期前 N 天」项。"""
    from backend.services.work_report_orchestrator import list_open_cross_period_hints

    tid = (tenant_id or "").strip() or "tenant1"
    n = int(days_before if days_before is not None else settings.feishu_due_push_days_before)
    n = max(0, min(14, n))
    day = today or _today()
    target = day + timedelta(days=n)
    mappings = list_mappings(tid)
    out: list[dict[str, Any]] = []
    for m in mappings:
        un = str(m.get("username") or "").strip()
        oid = str(m.get("feishu_open_id") or "").strip()
        if not un or not oid:
            continue
        hints = list_open_cross_period_hints(tid, un, limit=20)
        for h in hints:
            snippet = str(h.get("snippet") or h.get("label") or "")
            due = parse_due_date_from_snippet(snippet)
            if due != target:
                continue
            rid = str(h.get("report_id") or "")
            key = item_key_for(rid, due, snippet)
            out.append(
                {
                    "username": un,
                    "open_id": oid,
                    "report_id": rid,
                    "due_date": due.isoformat(),
                    "snippet": snippet[:120],
                    "item_key": key,
                }
            )
    return out


def run_due_light_push(
    tenant_id: str,
    *,
    dry_run: bool | None = None,
    days_before: int | None = None,
    today: date | None = None,
) -> dict[str, Any]:
    """
    执行一轮轻推。控频：同一 item_key 在同一 pushed_on（日历日）只推一次。
    """
    if not settings.feishu_due_push_enabled and dry_run is not True:
        # 允许显式 dry_run 测试
        if dry_run is False:
            return {"ok": False, "skipped": True, "reason": "feishu_due_push_disabled"}
        dry_run = True

    tid = (tenant_id or "").strip() or "tenant1"
    day = today or _today()
    pushed_on = day.isoformat()
    candidates = collect_due_candidates(tid, days_before=days_before, today=day)
    sent: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    from backend.services.feishu_work_report_bot import format_report_assistant_cta

    for c in candidates:
        key = c["item_key"]
        if already_pushed(tid, key, pushed_on):
            skipped.append({**c, "reason": "already_pushed_today"})
            continue
        text_body = (
            f"【汇报提醒】事项将于 {c['due_date']} 到期：{c['snippet']}\n"
            f"{format_report_assistant_cta()}"
        )
        try:
            use_dry = bool(dry_run) if dry_run is not None else not settings.feishu_bot_configured
            result = send_feishu_text(c["open_id"], text_body, dry_run=use_dry)
            # 仅真实发送记控频，避免 admin dry-run 挡住当日正式轻推
            if not result.get("dry_run"):
                record_push(tid, key, c["username"], date.fromisoformat(c["due_date"]), pushed_on)
            sent.append({**c, "result": result})
        except Exception as e:
            logger.warning("due push failed for %s: %s", c.get("username"), e)
            skipped.append({**c, "reason": str(e)[:200]})

    return {
        "ok": True,
        "pushed_on": pushed_on,
        "candidate_count": len(candidates),
        "sent_count": len(sent),
        "skipped_count": len(skipped),
        "sent": sent,
        "skipped": skipped,
        "dry_run": bool(dry_run) if dry_run is not None else True,
    }


def resolve_mapped_user(tenant_id: str, open_id: str) -> str | None:
    return get_username_by_open_id(tenant_id, open_id)
