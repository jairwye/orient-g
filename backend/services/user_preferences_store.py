"""账号级用户偏好（目前仅外观主题）。表 user_preferences，按用户名（小写）一行。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import text

from backend.database import _should_manage_schema, get_db

ALLOWED_THEMES: tuple[str, ...] = ("dark", "light", "system")

_CREATE_SQL = """
CREATE TABLE IF NOT EXISTS user_preferences (
    username TEXT PRIMARY KEY,
    theme TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)
"""

_table_ready = False


def _ensure_table() -> None:
    """legacy 迁移模式下惰性建表（alembic 模式由迁移脚本负责）。"""
    global _table_ready
    if _table_ready or not _should_manage_schema():
        return
    with get_db() as db:
        db.execute(text(_CREATE_SQL))
    _table_ready = True


def _key(username: str) -> str:
    return (username or "").strip().lower()


def get_preferences(username: str) -> dict[str, Any]:
    """返回 {"theme": "dark"|"light"|"system"|None}；无记录或值非法时 theme 为 None。"""
    _ensure_table()
    with get_db() as db:
        row = db.execute(
            text("SELECT theme FROM user_preferences WHERE username = :u"),
            {"u": _key(username)},
        ).fetchone()
    theme = str(row[0]) if row and row[0] else None
    return {"theme": theme if theme in ALLOWED_THEMES else None}


def set_theme(username: str, theme: str) -> dict[str, Any]:
    if theme not in ALLOWED_THEMES:
        raise ValueError(f"invalid theme: {theme!r}")
    _ensure_table()
    with get_db() as db:
        db.execute(
            text(
                """
                INSERT INTO user_preferences (username, theme, updated_at)
                VALUES (:u, :t, CURRENT_TIMESTAMP)
                ON CONFLICT (username) DO UPDATE
                SET theme = EXCLUDED.theme, updated_at = CURRENT_TIMESTAMP
                """
            ),
            {"u": _key(username), "t": theme},
        )
    return {"theme": theme}
