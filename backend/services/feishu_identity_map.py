"""
1.2.4.c：飞书 open_id ↔ Orient-G username 身份映射。

未映射用户不得经 bot 写报。表由 ensure_* 惰性创建（无 Alembic 强依赖，与 work_report_index 一致）。
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import text

from backend.database import get_db

logger = logging.getLogger(__name__)


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def ensure_feishu_identity_map_table() -> None:
    with get_db() as db:
        db.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS feishu_identity_map (
                    tenant_id TEXT NOT NULL,
                    username TEXT NOT NULL,
                    feishu_open_id TEXT NOT NULL,
                    feishu_user_id TEXT,
                    note TEXT,
                    updated_at TIMESTAMP,
                    PRIMARY KEY (tenant_id, username)
                )
                """
            )
        )
        db.execute(
            text(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS ux_feishu_identity_open_id
                ON feishu_identity_map (tenant_id, feishu_open_id)
                """
            )
        )


def list_mappings(tenant_id: str) -> list[dict[str, Any]]:
    ensure_feishu_identity_map_table()
    tid = (tenant_id or "").strip() or "tenant1"
    with get_db() as db:
        rows = db.execute(
            text(
                """
                SELECT tenant_id, username, feishu_open_id, feishu_user_id, note, updated_at
                FROM feishu_identity_map
                WHERE tenant_id=:t
                ORDER BY username ASC
                """
            ),
            {"t": tid},
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        out.append(
            {
                "tenant_id": r[0],
                "username": r[1],
                "feishu_open_id": r[2],
                "feishu_user_id": r[3],
                "note": r[4],
                "updated_at": r[5].isoformat() + "Z" if hasattr(r[5], "isoformat") else r[5],
            }
        )
    return out


def get_username_by_open_id(tenant_id: str, open_id: str) -> str | None:
    ensure_feishu_identity_map_table()
    tid = (tenant_id or "").strip() or "tenant1"
    oid = (open_id or "").strip()
    if not oid:
        return None
    with get_db() as db:
        row = db.execute(
            text(
                """
                SELECT username FROM feishu_identity_map
                WHERE tenant_id=:t AND feishu_open_id=:o
                LIMIT 1
                """
            ),
            {"t": tid, "o": oid},
        ).fetchone()
    return str(row[0]).strip() if row and row[0] else None


def upsert_mapping(
    tenant_id: str,
    *,
    username: str,
    feishu_open_id: str,
    feishu_user_id: str | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    ensure_feishu_identity_map_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    oid = (feishu_open_id or "").strip()
    if not un or not oid:
        raise ValueError("username_and_open_id_required")
    with get_db() as db:
        db.execute(
            text(
                """
                INSERT INTO feishu_identity_map
                    (tenant_id, username, feishu_open_id, feishu_user_id, note, updated_at)
                VALUES (:t, :u, :o, :uid, :n, :ua)
                ON CONFLICT (tenant_id, username) DO UPDATE SET
                    feishu_open_id=EXCLUDED.feishu_open_id,
                    feishu_user_id=EXCLUDED.feishu_user_id,
                    note=EXCLUDED.note,
                    updated_at=EXCLUDED.updated_at
                """
            ),
            {
                "t": tid,
                "u": un,
                "o": oid,
                "uid": (feishu_user_id or "").strip() or None,
                "n": (note or "").strip() or None,
                "ua": _now(),
            },
        )
    return {
        "tenant_id": tid,
        "username": un,
        "feishu_open_id": oid,
        "feishu_user_id": (feishu_user_id or "").strip() or None,
        "note": (note or "").strip() or None,
    }


def delete_mapping(tenant_id: str, username: str) -> bool:
    ensure_feishu_identity_map_table()
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    if not un:
        return False
    with get_db() as db:
        res = db.execute(
            text("DELETE FROM feishu_identity_map WHERE tenant_id=:t AND username=:u"),
            {"t": tid, "u": un},
        )
        return bool(getattr(res, "rowcount", 0))
