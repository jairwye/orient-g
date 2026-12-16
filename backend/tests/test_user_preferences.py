"""账号级用户偏好（外观主题）：鉴权、白名单、用户隔离、/me 带出偏好（TDD）。"""
from __future__ import annotations

import uuid

from fastapi.testclient import TestClient

from backend.main import app
from backend.routers.settings import DEPARTMENT_FINANCE
from backend.services.dev_users import ensure_department_test_user

client = TestClient(app)

PASSWORD = "FinanceTest!2026"


def _make_user() -> tuple[str, dict[str, str]]:
    # 含 `_pytest`：万一清理中断，ephemeral_test_accounts 仍会把它判为可清的临时号
    username = f"pref_pytest_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(username, password=PASSWORD, department=DEPARTMENT_FINANCE)
    res = client.post("/api/auth/login", json={"username": username, "password": PASSWORD})
    assert res.status_code == 200, res.text
    return username, {"Authorization": f"Bearer {res.json()['token']}"}


def _cleanup(*usernames: str) -> None:
    from sqlalchemy import text

    from backend.database import get_db
    from backend.services.user_acl_store import delete_user
    from backend.services.user_preferences_store import get_preferences

    get_preferences("_ensure_table_")  # 惰性建表（legacy 模式）
    for u in usernames:
        with get_db() as db:
            db.execute(text("DELETE FROM user_preferences WHERE username = :u"), {"u": u.lower()})
        delete_user(u)


def test_preferences_require_auth():
    assert client.get("/api/auth/preferences").status_code == 401
    assert client.put("/api/auth/preferences", json={"theme": "light"}).status_code == 401


def test_new_user_has_no_theme_preference():
    u, h = _make_user()
    try:
        res = client.get("/api/auth/preferences", headers=h)
        assert res.status_code == 200, res.text
        assert res.json() == {"theme": None}
        me = client.get("/api/auth/me", headers=h).json()
        assert me.get("preferences") == {"theme": None}
    finally:
        _cleanup(u)


def test_put_theme_persists_and_is_returned_by_me():
    u, h = _make_user()
    try:
        for theme in ("light", "system", "dark"):
            res = client.put("/api/auth/preferences", json={"theme": theme}, headers=h)
            assert res.status_code == 200, res.text
            assert res.json() == {"theme": theme}
            assert client.get("/api/auth/preferences", headers=h).json() == {"theme": theme}
            assert client.get("/api/auth/me", headers=h).json()["preferences"] == {"theme": theme}
    finally:
        _cleanup(u)


def test_theme_whitelist_rejects_invalid_values():
    u, h = _make_user()
    try:
        for bad in ("blue", "", "DARK ", None, 1):
            res = client.put("/api/auth/preferences", json={"theme": bad}, headers=h)
            assert res.status_code == 422, (bad, res.text)
        # 未写入脏数据
        assert client.get("/api/auth/preferences", headers=h).json() == {"theme": None}
    finally:
        _cleanup(u)


def test_unknown_fields_rejected():
    u, h = _make_user()
    try:
        res = client.put("/api/auth/preferences", json={"theme": "dark", "username": "admin"}, headers=h)
        assert res.status_code == 422, res.text
    finally:
        _cleanup(u)


def test_preferences_isolated_per_user():
    u1, h1 = _make_user()
    u2, h2 = _make_user()
    try:
        assert client.put("/api/auth/preferences", json={"theme": "light"}, headers=h1).status_code == 200
        assert client.get("/api/auth/preferences", headers=h2).json() == {"theme": None}
        assert client.put("/api/auth/preferences", json={"theme": "system"}, headers=h2).status_code == 200
        assert client.get("/api/auth/preferences", headers=h1).json() == {"theme": "light"}
    finally:
        _cleanup(u1, u2)
