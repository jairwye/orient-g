"""D4 Vikunja 开通：过滤、角色映射、共享实例安全闸、幂等客户端（mock）。"""
from __future__ import annotations

from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest

from backend.services.user_acl_store import ROLE_MANAGEMENT
from backend.services.vikunja_provision import (
    DEPARTMENT_FINANCE,
    ProjectPermission,
    ProvisionConfig,
    ProvisionSafetyError,
    VikunjaClient,
    assert_shared_write_allowed,
    database_url_looks_nonprod,
    load_project_dotenv,
    provision_users,
    resolve_shared_permission,
    select_candidates,
)


def test_role_map_finance_member_lead_mgmt_admin():
    assert (
        resolve_shared_permission(
            department=DEPARTMENT_FINANCE, is_department_lead=False, roles=[]
        )
        == ProjectPermission.READ_WRITE
    )
    assert (
        resolve_shared_permission(
            department=DEPARTMENT_FINANCE, is_department_lead=True, roles=[]
        )
        == ProjectPermission.ADMIN
    )
    assert (
        resolve_shared_permission(
            department="总裁办", is_department_lead=False, roles=[ROLE_MANAGEMENT]
        )
        == ProjectPermission.VIEWER
    )
    assert (
        resolve_shared_permission(
            department="", is_department_lead=False, roles=["admin"]
        )
        == ProjectPermission.ADMIN
    )
    assert (
        resolve_shared_permission(
            department="研发部", is_department_lead=True, roles=[]
        )
        is None
    )


def test_select_candidates_filters_and_whitelist():
    users = [
        {
            "username": "fin_pro01_member01",
            "department": DEPARTMENT_FINANCE,
            "is_department_lead": False,
            "roles": [],
            "is_active": True,
        },
        {
            "username": "rd_pro01_member01",
            "department": "研发部",
            "is_department_lead": False,
            "roles": [],
            "is_active": True,
        },
        {
            "username": "mgmt01",
            "department": "总裁办",
            "is_department_lead": False,
            "roles": [ROLE_MANAGEMENT],
            "is_active": True,
        },
        {
            "username": "wr_tmp_abc",
            "department": DEPARTMENT_FINANCE,
            "is_department_lead": False,
            "roles": [],
            "is_active": True,
        },
        {
            "username": "admin",
            "department": "",
            "is_department_lead": False,
            "roles": ["admin"],
            "is_active": True,
        },
    ]
    cands = select_candidates(users, exclude_ephemeral=True)
    names = {c.username for c in cands}
    assert names == {"fin_pro01_member01", "mgmt01", "admin"}
    assert "wr_tmp_abc" not in names
    assert "rd_pro01_member01" not in names

    only = select_candidates(users, usernames=["mgmt01"], exclude_ephemeral=True)
    assert [c.username for c in only] == ["mgmt01"]
    assert only[0].shared_permission == ProjectPermission.VIEWER


def test_select_candidates_multi_department_prefers_finance():
    """list_users 可能后写覆盖 department；departments[] 仍应命中财务。"""
    users = [
        {
            "username": "multi_dept",
            "department": "研发部",  # 被后写覆盖的「主」部门
            "is_department_lead": False,
            "departments": [
                {"department": "研发部", "is_department_lead": False},
                {"department": DEPARTMENT_FINANCE, "is_department_lead": True},
            ],
            "roles": [],
            "is_active": True,
        }
    ]
    cands = select_candidates(users)
    assert len(cands) == 1
    assert cands[0].shared_permission == ProjectPermission.ADMIN
    assert "finance" in cands[0].reasons


def test_shared_safety_blocks_nonprod_full_sync():
    cfg = ProvisionConfig(
        api_url="http://127.0.0.1:3456",
        shared_instance=True,
        source_label="dev",
        authoritative_source="prod",
        database_url="postgresql://u:p@db.prod.internal:5432/orientg",
    )
    with pytest.raises(ProvisionSafetyError):
        assert_shared_write_allowed(
            cfg=cfg, dry_run=False, usernames=None, allow_nonprod_write=False
        )
    # dry-run / whitelist / allow flag 放行
    assert_shared_write_allowed(
        cfg=cfg, dry_run=True, usernames=None, allow_nonprod_write=False
    )
    assert_shared_write_allowed(
        cfg=cfg, dry_run=False, usernames=["fin_pro01_member01"], allow_nonprod_write=False
    )
    assert_shared_write_allowed(
        cfg=cfg, dry_run=False, usernames=None, allow_nonprod_write=True
    )
    prod = ProvisionConfig(
        api_url="http://127.0.0.1:3456",
        shared_instance=True,
        source_label="prod",
        authoritative_source="prod",
        database_url="postgresql://u:p@db.prod.internal:5432/orientg",
    )
    with pytest.raises(ProvisionSafetyError):
        assert_shared_write_allowed(
            cfg=prod, dry_run=False, usernames=None, allow_nonprod_write=False
        )
    assert_shared_write_allowed(
        cfg=prod,
        dry_run=False,
        usernames=None,
        allow_nonprod_write=False,
        confirm_prod_db=True,
    )


def test_shared_safety_blocks_prod_label_on_localhost_db():
    cfg = ProvisionConfig(
        api_url="http://127.0.0.1:3456",
        shared_instance=True,
        source_label="prod",
        authoritative_source="prod",
        database_url="postgresql://u:p@127.0.0.1:5432/orientg",
    )
    with pytest.raises(ProvisionSafetyError):
        assert_shared_write_allowed(
            cfg=cfg,
            dry_run=False,
            usernames=None,
            allow_nonprod_write=False,
            confirm_prod_db=True,
        )
    assert database_url_looks_nonprod(cfg.database_url) is True


def test_provision_dry_run_no_client_calls():
    cfg = ProvisionConfig(
        api_url="http://127.0.0.1:3456",
        shared_instance=True,
        source_label="dev",
        authoritative_source="prod",
    )
    users = [
        {
            "username": "fin_pro01_lead01",
            "department": DEPARTMENT_FINANCE,
            "is_department_lead": True,
            "roles": [],
            "is_active": True,
        }
    ]
    summary = provision_users(users, cfg, dry_run=True)
    assert summary.dry_run is True
    assert len(summary.results) == 1
    assert summary.results[0].status == "dry_run"
    assert summary.results[0].shared_permission == int(ProjectPermission.ADMIN)


class _FakeResp:
    def __init__(self, status_code: int, payload: Any = None, text: str = ""):
        self.status_code = status_code
        self._payload = payload
        self.text = text or ("" if payload is None else str(payload))

    def json(self) -> Any:
        return self._payload


def test_vikunja_client_ensure_membership_idempotent_and_no_downgrade():
    http = MagicMock()
    # list → empty; put create; list → perm1 unchanged; list → perm2 kept_higher vs want1
    http.get.side_effect = [
        _FakeResp(200, []),
        _FakeResp(200, [{"username": "u1", "permission": 1}]),
        _FakeResp(200, [{"username": "u1", "permission": 2}]),
        _FakeResp(200, [{"username": "u1", "permission": 2}]),
    ]
    http.put.return_value = _FakeResp(201, {"username": "u1", "permission": 1})
    http.post.return_value = _FakeResp(200, {"username": "u1", "permission": 1})

    cfg = ProvisionConfig(api_url="http://vikunja.test", api_token="tk_test")
    client = VikunjaClient(cfg, http=http)
    assert client.ensure_project_membership(9, "u1", ProjectPermission.READ_WRITE) == "created"
    assert client.ensure_project_membership(9, "u1", ProjectPermission.READ_WRITE) == "unchanged"
    assert client.ensure_project_membership(9, "u1", ProjectPermission.READ_WRITE) == "kept_higher"
    assert (
        client.ensure_project_membership(
            9, "u1", ProjectPermission.READ_WRITE, sync_permissions=True
        )
        == "updated"
    )


def test_vikunja_client_admin_api_404_falls_back_to_cli():
    http = MagicMock()
    # 1) admin create 404  2) login probe fail（用户尚不存在）
    http.post.side_effect = [
        _FakeResp(404, text="not found"),
        _FakeResp(401, text="invalid"),
    ]

    calls: list[list[str]] = []

    def runner(cmd, **kwargs):  # noqa: ANN001
        calls.append(list(cmd))
        out = MagicMock()
        if "list" in cmd:
            out.returncode = 0
            out.stdout = "ID  Username\n1   other\n"
            out.stderr = ""
            return out
        # create via sh -c
        out.returncode = 0
        out.stdout = "ok"
        out.stderr = ""
        return out

    cfg = ProvisionConfig(
        api_url="http://vikunja.test",
        api_token="tk_test",
        docker_container="vikunja",
        default_password="123456",
    )
    client = VikunjaClient(cfg, http=http, runner=runner)
    assert client.ensure_user("alice", password="123456", email="alice@orient-g.local") == "created"
    create_cmds = [c for c in calls if "--env-file" in c or ("user" in c and "create" in c)]
    assert create_cmds, calls
    # 明文口令不应作为独立 argv token 出现
    flat = " ".join(" ".join(c) for c in create_cmds)
    assert "123456" not in flat


def test_vikunja_client_admin_404_existing_user_skips_docker():
    """免费版无 Admin Panel：已存在用户用登录探测，不依赖本机 docker。"""
    http = MagicMock()
    # 1) admin create 404  2) login ok
    http.post.side_effect = [
        _FakeResp(404, text="not found"),
        _FakeResp(200, {"token": "user_jwt"}),
    ]

    def runner(cmd, **kwargs):  # noqa: ANN001
        raise FileNotFoundError(2, "No such file", "docker")

    cfg = ProvisionConfig(
        api_url="http://vikunja.test",
        api_token="tk_test",
        docker_container="vikunja",
        default_password="123456",
    )
    client = VikunjaClient(cfg, http=http, runner=runner)
    assert client.ensure_user("alice", password="123456", email="alice@orient-g.local") == "exists"


def test_provision_users_happy_path_mock_client():
    cfg = ProvisionConfig(
        api_url="http://vikunja.test",
        shared_instance=True,
        source_label="dev",
        authoritative_source="prod",
        database_url="postgresql://u:p@127.0.0.1:5432/orientg_dev",
    )
    users = [
        {
            "username": "fin_pro01_member01",
            "department": DEPARTMENT_FINANCE,
            "is_department_lead": False,
            "roles": [],
            "is_active": True,
        }
    ]
    client = MagicMock()
    client.ensure_shared_project.return_value = {"id": 42, "title": "财务部 · 共享看板"}
    client.ensure_user.return_value = "created"
    client.ensure_project_membership.return_value = "created"
    client.ensure_personal_project.return_value = "created"

    summary = provision_users(
        users,
        cfg,
        client=client,
        dry_run=False,
        usernames=["fin_pro01_member01"],
    )
    assert summary.shared_project_id == 42
    assert summary.error_count == 0
    assert summary.results[0].status == "ok"
    client.ensure_user.assert_called_once()
    client.ensure_project_membership.assert_called_once()
    client.ensure_personal_project.assert_called_once()


def test_config_from_env_defaults():
    cfg = ProvisionConfig.from_env(
        {
            "VIKUNJA_API_URL": "http://127.0.0.1:3456/",
            "ORIENTG_PROVISION_SOURCE_LABEL": "prod",
            "DATABASE_URL": "postgresql://u:p@db:5432/orientg",
        }
    )
    assert cfg.api_url == "http://127.0.0.1:3456"
    assert cfg.source_label == "prod"
    assert cfg.shared_instance is True
    assert cfg.authoritative_source == "prod"
    assert cfg.default_password == "123456"
    assert cfg.shared_project_title == "财务部 · 共享看板"
    assert cfg.database_url.startswith("postgresql://")
    assert cfg.sync_permissions is False


def test_load_project_dotenv_reads_root_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path
    (root / ".env").write_text(
        "VIKUNJA_API_URL=http://vikunja.from-dotenv:3456\n"
        "VIKUNJA_ADMIN_USERNAME=admin\n"
        "DATABASE_URL=postgresql://u:p@db:5432/orientg\n",
        encoding="utf-8",
    )
    (root / "deploy" / "vikunja").mkdir(parents=True)
    (root / "deploy" / "vikunja" / ".env").write_text(
        "VIKUNJA_PUBLIC_URL=http://should-not-override:9\n",
        encoding="utf-8",
    )
    env: dict[str, str] = {}
    monkeypatch.setattr(
        "backend.services.vikunja_provision.os.environ",
        env,
        raising=False,
    )
    loaded = load_project_dotenv(root=root, environ=env)
    assert loaded["VIKUNJA_API_URL"] == "http://vikunja.from-dotenv:3456"
    cfg = ProvisionConfig.from_env(env)
    assert cfg.api_url == "http://vikunja.from-dotenv:3456"
    assert cfg.admin_username == "admin"
    assert cfg.database_url.endswith("/orientg")
