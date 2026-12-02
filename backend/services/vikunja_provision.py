"""Orient-G → Vikunja 账号开通（1.2.4.d · D4 MVP）。

权威身份来自 Orient-G（app_users / user_department_roles）。
Vikunja 侧：优先 HTTP API；免费版无 Admin Panel 许可时，建用户回退 docker exec CLI。
**禁止** Orient-G↔Vikunja 密码实时同步；已存在用户不改口令。

共享拓扑（开发/生产 Orient-G 共用同一 Vikunja）安全闸：
- 权威开通源默认 prod；
- 非 prod 全量写入默认拒绝，须 --dry-run / --usernames / --allow-nonprod-write-to-shared-vikunja。
"""
from __future__ import annotations

import os
import re
import shlex
import subprocess
import tempfile
from dataclasses import dataclass, field
from enum import IntEnum
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence
from urllib.parse import urlparse

import httpx
from dotenv import dotenv_values

from backend.services.ephemeral_test_accounts import is_ephemeral_test_username
from backend.services.user_acl_store import (
    is_management_role,
    is_system_admin_role,
)

DEPARTMENT_FINANCE = "财务部"
DEFAULT_SHARED_PROJECT_TITLE = "财务部 · 共享看板"
DEFAULT_PASSWORD = "123456"
DEFAULT_EMAIL_DOMAIN = "orient-g.local"
DEFAULT_DOCKER_CONTAINER = "vikunja"

# Vikunja 项目权限：0 Viewer / 1 Read&Write / 2 Admin
class ProjectPermission(IntEnum):
    VIEWER = 0
    READ_WRITE = 1
    ADMIN = 2


@dataclass(frozen=True)
class ProvisionCandidate:
    username: str
    department: str
    is_department_lead: bool
    roles: tuple[str, ...]
    shared_permission: ProjectPermission
    create_personal: bool
    promote_instance_admin: bool
    reasons: tuple[str, ...]


@dataclass
class UserResult:
    username: str
    status: str  # created|exists|membership_ok|skipped|error|dry_run
    detail: str = ""
    shared_permission: int | None = None


@dataclass
class ProvisionSummary:
    results: list[UserResult] = field(default_factory=list)
    shared_project_id: int | None = None
    dry_run: bool = False

    @property
    def ok_count(self) -> int:
        return sum(1 for r in self.results if r.status not in {"error", "skipped"})

    @property
    def error_count(self) -> int:
        return sum(1 for r in self.results if r.status == "error")


@dataclass(frozen=True)
class ProvisionConfig:
    api_url: str
    admin_username: str = ""
    admin_password: str = ""
    api_token: str = ""
    default_password: str = DEFAULT_PASSWORD
    shared_project_title: str = DEFAULT_SHARED_PROJECT_TITLE
    create_personal_projects: bool = True
    email_domain: str = DEFAULT_EMAIL_DOMAIN
    docker_container: str = DEFAULT_DOCKER_CONTAINER
    shared_instance: bool = True
    source_label: str = "dev"  # prod|dev|other
    authoritative_source: str = "prod"
    exclude_ephemeral: bool = True
    timeout_s: float = 30.0
    sync_permissions: bool = False  # False=只升不降；True=强制对齐映射（可降级）
    database_url: str = ""

    @classmethod
    def from_env(cls, environ: dict[str, str] | None = None) -> "ProvisionConfig":
        env = environ if environ is not None else dict(os.environ)
        api = (env.get("VIKUNJA_API_URL") or env.get("VIKUNJA_PUBLIC_URL") or "").strip().rstrip("/")
        shared_raw = (env.get("VIKUNJA_SHARED_WITH_ORIENTG_ENVS") or "true").strip().lower()
        personal_raw = (env.get("VIKUNJA_CREATE_PERSONAL_PROJECTS") or "true").strip().lower()
        excl_raw = (env.get("VIKUNJA_PROVISION_EXCLUDE_EPHEMERAL") or "true").strip().lower()
        sync_raw = (env.get("VIKUNJA_PROVISION_SYNC_PERMISSIONS") or "false").strip().lower()
        return cls(
            api_url=api,
            admin_username=(env.get("VIKUNJA_ADMIN_USERNAME") or "").strip(),
            admin_password=env.get("VIKUNJA_ADMIN_PASSWORD") or "",
            api_token=(env.get("VIKUNJA_API_TOKEN") or "").strip(),
            default_password=env.get("VIKUNJA_PROVISION_DEFAULT_PASSWORD") or DEFAULT_PASSWORD,
            shared_project_title=(
                env.get("VIKUNJA_SHARED_PROJECT_TITLE") or DEFAULT_SHARED_PROJECT_TITLE
            ).strip()
            or DEFAULT_SHARED_PROJECT_TITLE,
            create_personal_projects=personal_raw not in {"0", "false", "no"},
            email_domain=(env.get("VIKUNJA_PROVISION_EMAIL_DOMAIN") or DEFAULT_EMAIL_DOMAIN).strip()
            or DEFAULT_EMAIL_DOMAIN,
            docker_container=(env.get("VIKUNJA_DOCKER_CONTAINER") or DEFAULT_DOCKER_CONTAINER).strip()
            or DEFAULT_DOCKER_CONTAINER,
            shared_instance=shared_raw not in {"0", "false", "no"},
            source_label=(env.get("ORIENTG_PROVISION_SOURCE_LABEL") or "dev").strip().lower() or "dev",
            authoritative_source=(
                env.get("VIKUNJA_PROVISION_AUTHORITATIVE_SOURCE") or "prod"
            ).strip().lower()
            or "prod",
            exclude_ephemeral=excl_raw not in {"0", "false", "no"},
            sync_permissions=sync_raw in {"1", "true", "yes"},
            database_url=(env.get("DATABASE_URL") or "").strip(),
        )


def project_root() -> Path:
    return Path(__file__).resolve().parents[2]


def load_project_dotenv(
    *,
    root: Path | None = None,
    environ: dict[str, str] | None = None,
    override: bool = False,
) -> dict[str, str]:
    """把仓库根 `.env`（及可选 `deploy/vikunja/.env`）合并进环境。

    pydantic Settings 读 `.env` 但**不会**灌进 `os.environ`；开通脚本必须显式加载，
    否则按 README「写根 .env」配置会静默缺 `VIKUNJA_*`。
    默认不覆盖已在进程环境中的键（与常见 dotenv 行为一致）。
    """
    base = root or project_root()
    target = environ if environ is not None else os.environ
    merged: dict[str, str] = {}
    for path in (base / ".env", base / "deploy" / "vikunja" / ".env"):
        if not path.is_file():
            continue
        raw = dotenv_values(path)
        for k, v in raw.items():
            if not k or v is None:
                continue
            if not override and k in target and str(target.get(k) or "").strip():
                continue
            merged[k] = str(v)
            target[k] = str(v)
    return merged


def mask_database_url(url: str) -> str:
    """脱敏 DATABASE_URL，仅保留 scheme/host/port/db 供运维确认。"""
    raw = (url or "").strip()
    if not raw:
        return "(missing DATABASE_URL)"
    try:
        u = urlparse(raw)
        host = u.hostname or "?"
        port = f":{u.port}" if u.port else ""
        db = (u.path or "").lstrip("/") or "?"
        return f"{u.scheme or 'db'}://***@{host}{port}/{db}"
    except Exception:  # noqa: BLE001
        return "(unparseable DATABASE_URL)"


def database_url_looks_nonprod(url: str) -> bool:
    """启发式：本地/测试库不可仅靠 source_label=prod 放行全量写入。"""
    raw = (url or "").strip()
    if not raw:
        return True
    try:
        u = urlparse(raw)
    except Exception:  # noqa: BLE001
        return True
    host = (u.hostname or "").strip().lower()
    db = (u.path or "").lstrip("/").lower()
    if host in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}:
        return True
    markers = ("dev", "test", "local", "staging", "stage", "tmp")
    return any(m in host for m in markers) or any(m in db for m in markers)


class ProvisionSafetyError(RuntimeError):
    """共享 Vikunja 写入闸拒绝。"""


def resolve_shared_permission(
    *,
    department: str,
    is_department_lead: bool,
    roles: Sequence[str],
) -> ProjectPermission | None:
    """返回共享项目权限；不在开通范围则 None。

    优先级：系统 admin / 财务 lead → Admin(2)；财务 member → R&W(1)；管理层 → Viewer(0)。
    全局 admin：纳入开通（运维需要 Vikunja 访问）；尽量 Admin 项目权限；
    实例级 is_admin 仅在 Admin API 可用时尝试，否则文档说明。
    """
    roles_l = [str(r).strip() for r in (roles or []) if str(r).strip()]
    in_finance = (department or "").strip() == DEPARTMENT_FINANCE
    is_admin = is_system_admin_role(roles_l)
    is_mgmt = is_management_role(roles_l)

    if not (in_finance or is_mgmt or is_admin):
        return None

    if is_admin or (in_finance and bool(is_department_lead)):
        return ProjectPermission.ADMIN
    if in_finance:
        return ProjectPermission.READ_WRITE
    # 仅管理层（非财务）
    return ProjectPermission.VIEWER


def _department_rows(user: dict[str, Any]) -> list[tuple[str, bool]]:
    """多部门：优先 `departments` 列表；否则回退单字段 department。"""
    raw = user.get("departments")
    rows: list[tuple[str, bool]] = []
    if isinstance(raw, (list, tuple)):
        for item in raw:
            if isinstance(item, dict):
                dept = str(item.get("department") or item.get("department_id") or "").strip()
                lead = bool(item.get("is_department_lead"))
            else:
                dept = str(item or "").strip()
                lead = False
            if dept:
                rows.append((dept, lead))
    if rows:
        return rows
    department = str(user.get("department") or "").strip()
    if department:
        return [(department, bool(user.get("is_department_lead")))]
    return [("", bool(user.get("is_department_lead")))]


def select_candidates(
    users: Iterable[dict[str, Any]],
    *,
    usernames: Sequence[str] | None = None,
    exclude_ephemeral: bool = True,
    create_personal: bool = True,
) -> list[ProvisionCandidate]:
    allow = {u.strip().lower() for u in (usernames or []) if str(u).strip()} or None
    out: list[ProvisionCandidate] = []
    for u in users:
        if not bool(u.get("is_active", True)):
            continue
        username = str(u.get("username") or "").strip()
        if not username:
            continue
        if allow is not None and username.lower() not in allow:
            continue
        if exclude_ephemeral and is_ephemeral_test_username(username):
            continue
        roles = tuple(str(r).strip() for r in (u.get("roles") or []) if str(r).strip())
        dept_rows = _department_rows(u)
        best: ProjectPermission | None = None
        pick_dept = ""
        pick_lead = False
        for department, is_lead in dept_rows:
            perm = resolve_shared_permission(
                department=department, is_department_lead=is_lead, roles=roles
            )
            if perm is None:
                continue
            if best is None or int(perm) > int(best):
                best = perm
                pick_dept = department
                pick_lead = is_lead
        # 无部门行时仍可能靠管理层/admin 命中
        if best is None and not dept_rows:
            best = resolve_shared_permission(
                department="", is_department_lead=False, roles=roles
            )
        if best is None:
            continue
        reasons: list[str] = []
        if any(d == DEPARTMENT_FINANCE for d, _ in dept_rows):
            reasons.append("finance")
            if any(d == DEPARTMENT_FINANCE and lead for d, lead in dept_rows):
                reasons.append("finance_lead")
        if is_management_role(list(roles)):
            reasons.append("management")
        if is_system_admin_role(list(roles)):
            reasons.append("system_admin")
        out.append(
            ProvisionCandidate(
                username=username,
                department=pick_dept or next((d for d, _ in dept_rows if d), ""),
                is_department_lead=pick_lead,
                roles=roles,
                shared_permission=best,
                create_personal=create_personal and not is_system_admin_role(list(roles)),
                promote_instance_admin=is_system_admin_role(list(roles)),
                reasons=tuple(reasons),
            )
        )
    out.sort(key=lambda c: c.username.lower())
    return out


def assert_shared_write_allowed(
    *,
    cfg: ProvisionConfig,
    dry_run: bool,
    usernames: Sequence[str] | None,
    allow_nonprod_write: bool,
    confirm_prod_db: bool = False,
) -> None:
    """开发/生产共用同一 Vikunja 时的写入闸。"""
    if dry_run or not cfg.shared_instance:
        return
    source = (cfg.source_label or "").strip().lower()
    auth = (cfg.authoritative_source or "prod").strip().lower()
    has_whitelist = bool([u for u in (usernames or []) if str(u).strip()])
    db_url = (cfg.database_url or "").strip()
    masked = mask_database_url(db_url)
    looks_nonprod = database_url_looks_nonprod(db_url)

    if source == auth:
        # 标签自称权威仍不够：本地/测试库不得全量灌共享 Vikunja
        if looks_nonprod and not has_whitelist and not allow_nonprod_write:
            raise ProvisionSafetyError(
                "共享 Vikunja 拓扑：ORIENTG_PROVISION_SOURCE_LABEL 虽为权威源 "
                f"({source!r})，但 DATABASE_URL={masked} 看起来像非生产库。"
                "禁止仅靠标签放行全量写入。请改连生产库，或使用 --usernames / "
                "--allow-nonprod-write-to-shared-vikunja（危险）。"
            )
        if not has_whitelist and not confirm_prod_db and not allow_nonprod_write:
            raise ProvisionSafetyError(
                "权威源全量写入须显式确认数据库："
                f"当前 {masked}。请加 --confirm-prod-db（确认已连生产 Orient-G），"
                "或改用 --usernames 白名单。"
            )
        return
    # 非权威源写入共享实例
    if has_whitelist or allow_nonprod_write:
        return
    raise ProvisionSafetyError(
        "共享 Vikunja 拓扑：当前 Orient-G 源 "
        f"ORIENTG_PROVISION_SOURCE_LABEL={source!r} 不是权威源 "
        f"({auth!r})。禁止默认全量写入以免测号污染/同名冲突。"
        "请使用 --dry-run、--usernames 白名单，或显式 "
        "--allow-nonprod-write-to-shared-vikunja（危险）。"
        f"当前 DATABASE_URL={masked}。"
        "权威开通请对生产 Orient-G 库执行本脚本。"
    )


def _email_for(username: str, domain: str) -> str:
    safe = re.sub(r"[^a-zA-Z0-9._+-]+", ".", username).strip(".") or "user"
    return f"{safe}@{domain}"


class VikunjaClient:
    """Vikunja HTTP + 可选 docker CLI 回退。"""

    def __init__(
        self,
        cfg: ProvisionConfig,
        *,
        http: httpx.Client | None = None,
        runner: Callable[..., subprocess.CompletedProcess[str]] | None = None,
    ) -> None:
        self.cfg = cfg
        self._http = http
        self._runner = runner or subprocess.run
        self._token: str | None = (cfg.api_token or None)
        self._owns_http = http is None

    def __enter__(self) -> "VikunjaClient":
        if self._http is None:
            self._http = httpx.Client(timeout=self.cfg.timeout_s)
        return self

    def __exit__(self, *args: object) -> None:
        if self._owns_http and self._http is not None:
            self._http.close()

    @property
    def http(self) -> httpx.Client:
        if self._http is None:
            self._http = httpx.Client(timeout=self.cfg.timeout_s)
            self._owns_http = True
        return self._http

    def _headers(self) -> dict[str, str]:
        if not self._token:
            raise RuntimeError("Vikunja 未认证：请配置 VIKUNJA_API_TOKEN 或管理员账号密码")
        return {"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"}

    def _url(self, path: str) -> str:
        base = self.cfg.api_url.rstrip("/")
        if not base:
            raise RuntimeError("缺少 VIKUNJA_API_URL / VIKUNJA_PUBLIC_URL")
        return f"{base}{path}"

    def ensure_auth(self) -> None:
        if self._token:
            return
        if not self.cfg.admin_username or not self.cfg.admin_password:
            raise RuntimeError(
                "请配置 VIKUNJA_API_TOKEN，或 VIKUNJA_ADMIN_USERNAME + VIKUNJA_ADMIN_PASSWORD"
            )
        resp = self.http.post(
            self._url("/api/v1/login"),
            json={"username": self.cfg.admin_username, "password": self.cfg.admin_password},
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"Vikunja 登录失败 HTTP {resp.status_code}: {resp.text[:300]}")
        data = resp.json()
        token = str(data.get("token") or "").strip()
        if not token:
            raise RuntimeError("Vikunja 登录响应无 token")
        self._token = token

    def list_projects(self) -> list[dict[str, Any]]:
        self.ensure_auth()
        resp = self.http.get(self._url("/api/v1/projects"), headers=self._headers())
        if resp.status_code >= 400:
            raise RuntimeError(f"列出项目失败 HTTP {resp.status_code}: {resp.text[:300]}")
        data = resp.json()
        return data if isinstance(data, list) else []

    def find_project_by_title(self, title: str) -> dict[str, Any] | None:
        want = title.strip()
        for p in self.list_projects():
            if str(p.get("title") or "").strip() == want:
                return p
        return None

    def create_project(self, title: str, *, description: str = "") -> dict[str, Any]:
        self.ensure_auth()
        body: dict[str, Any] = {"title": title}
        if description:
            body["description"] = description
        resp = self.http.put(self._url("/api/v1/projects"), headers=self._headers(), json=body)
        if resp.status_code >= 400:
            raise RuntimeError(f"创建项目失败 HTTP {resp.status_code}: {resp.text[:300]}")
        return resp.json()

    def ensure_shared_project(self) -> dict[str, Any]:
        existing = self.find_project_by_title(self.cfg.shared_project_title)
        if existing:
            return existing
        return self.create_project(
            self.cfg.shared_project_title,
            description="团队协作进本板；个人执行进个人板。（Orient-G D4 开通脚本）",
        )

    def list_project_users(self, project_id: int) -> list[dict[str, Any]]:
        self.ensure_auth()
        resp = self.http.get(
            self._url(f"/api/v1/projects/{project_id}/users"), headers=self._headers()
        )
        if resp.status_code >= 400:
            raise RuntimeError(
                f"列出项目成员失败 HTTP {resp.status_code}: {resp.text[:300]}"
            )
        data = resp.json()
        return data if isinstance(data, list) else []

    def ensure_project_membership(
        self,
        project_id: int,
        username: str,
        permission: ProjectPermission,
        *,
        sync_permissions: bool | None = None,
    ) -> str:
        """幂等加入/更新项目权限。返回 created|updated|unchanged|kept_higher。

        默认只升不降（保留人工提权）；`sync_permissions=True` 时强制对齐映射值。
        """
        self.ensure_auth()
        do_sync = self.cfg.sync_permissions if sync_permissions is None else bool(sync_permissions)
        members = self.list_project_users(project_id)
        current = None
        for m in members:
            if str(m.get("username") or "").strip().lower() == username.lower():
                current = m
                break
        if current is not None:
            cur_perm = int(current.get("permission") if current.get("permission") is not None else 0)
            want = int(permission)
            if cur_perm == want:
                return "unchanged"
            if cur_perm > want and not do_sync:
                return "kept_higher"
            resp = self.http.post(
                self._url(f"/api/v1/projects/{project_id}/users/{username}"),
                headers=self._headers(),
                json={"username": username, "permission": want},
            )
            if resp.status_code >= 400:
                raise RuntimeError(
                    f"更新项目权限失败 {username}: HTTP {resp.status_code}: {resp.text[:300]}"
                )
            return "updated"
        resp = self.http.put(
            self._url(f"/api/v1/projects/{project_id}/users"),
            headers=self._headers(),
            json={"username": username, "permission": int(permission)},
        )
        if resp.status_code >= 400:
            raise RuntimeError(
                f"加入项目失败 {username}: HTTP {resp.status_code}: {resp.text[:300]}"
            )
        return "created"

    def try_admin_create_user(
        self, username: str, password: str, email: str, *, is_admin: bool = False
    ) -> str | None:
        """尝试 Admin API 建用户。返回 created|exists；不可用返回 None（回退 CLI）。"""
        self.ensure_auth()
        body: dict[str, Any] = {
            "username": username,
            "password": password,
            "email": email,
            "skip_email_confirm": True,
        }
        if is_admin:
            body["is_admin"] = True
        resp = self.http.post(
            self._url("/api/v1/admin/users"), headers=self._headers(), json=body
        )
        if resp.status_code == 404:
            return None
        if resp.status_code in {200, 201}:
            return "created"
        text = (resp.text or "").lower()
        if resp.status_code in {400, 409, 412} and (
            "already" in text or "exist" in text or "taken" in text or "duplicate" in text
        ):
            return "exists"
        # 部分版本用户名冲突文案不同：再查 CLI/列表
        if resp.status_code >= 400:
            raise RuntimeError(
                f"Admin API 建用户失败 {username}: HTTP {resp.status_code}: {resp.text[:300]}"
            )
        return "created"

    def http_user_exists_via_login(self, username: str, password: str) -> bool:
        """用登录探测用户是否已存在（不改密；失败不抛）。"""
        try:
            resp = self.http.post(
                self._url("/api/v1/login"),
                json={"username": username, "password": password},
            )
        except Exception:  # noqa: BLE001 — 探测失败视为未知/不存在
            return False
        if resp.status_code >= 400:
            return False
        try:
            token = str((resp.json() or {}).get("token") or "").strip()
        except Exception:  # noqa: BLE001
            return False
        return bool(token)

    def cli_user_list(self) -> list[str]:
        try:
            proc = self._runner(
                [
                    "docker",
                    "exec",
                    self.cfg.docker_container,
                    "/app/vikunja/vikunja",
                    "user",
                    "list",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
        except FileNotFoundError as e:
            raise RuntimeError("本机无 docker CLI，无法 user list（免费版建用户需在 Vikunja 主机执行）") from e
        except OSError as e:
            raise RuntimeError(f"docker exec user list 不可用: {e}") from e
        if proc.returncode != 0:
            raise RuntimeError(
                f"docker exec user list 失败 (rc={proc.returncode}): {(proc.stderr or proc.stdout)[:400]}"
            )
        names: list[str] = []
        for line in (proc.stdout or "").splitlines():
            # 典型表格/空白分隔：抓取像用户名的 token
            parts = [p for p in re.split(r"\s+", line.strip()) if p]
            if not parts:
                continue
            if parts[0].lower() in {"id", "userid", "user", "username"}:
                continue
            # 行格式常见：id username email ...
            if len(parts) >= 2 and parts[0].isdigit():
                names.append(parts[1])
            elif re.match(r"^[A-Za-z0-9._@+-]+$", parts[0]):
                names.append(parts[0])
        return names

    def cli_user_exists(self, username: str) -> bool:
        try:
            names = self.cli_user_list()
        except RuntimeError:
            return False
        return any(n.lower() == username.lower() for n in names)

    def cli_create_user(self, username: str, password: str, email: str) -> str:
        if self.cli_user_exists(username):
            return "exists"
        # 口令经临时 env-file 注入容器，避免 `docker … -p <password>` 出现在主机 ps argv。
        # 仍属本机运维短窗口；优先走 Admin HTTP API。
        env_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                prefix="vikunja_provision_",
                suffix=".env",
                delete=False,
            ) as fh:
                fh.write(f"VIKUNJA_PROVISION_PASS={password}\n")
                env_path = fh.name
            try:
                os.chmod(env_path, 0o600)
            except OSError:
                pass
            inner = (
                "/app/vikunja/vikunja user create "
                f"-u {shlex.quote(username)} -e {shlex.quote(email)} "
                '-p "$VIKUNJA_PROVISION_PASS"'
            )
            proc = self._runner(
                [
                    "docker",
                    "exec",
                    "--env-file",
                    env_path,
                    self.cfg.docker_container,
                    "sh",
                    "-c",
                    inner,
                ],
                capture_output=True,
                text=True,
                check=False,
            )
        except FileNotFoundError as e:
            raise RuntimeError(
                "本机无 docker CLI，无法建用户；请在 Vikunja 主机创建后重跑以挂项目角色"
            ) from e
        except OSError as e:
            raise RuntimeError(f"docker exec user create 不可用: {e}") from e
        finally:
            if env_path:
                try:
                    os.unlink(env_path)
                except OSError:
                    pass
        out = f"{proc.stdout or ''}\n{proc.stderr or ''}".lower()
        if proc.returncode == 0:
            return "created"
        if "already" in out or "exist" in out or "taken" in out:
            return "exists"
        raise RuntimeError(
            f"CLI 建用户失败 {username} (rc={proc.returncode}): {(proc.stderr or proc.stdout)[:400]}"
        )

    def ensure_user(
        self, username: str, *, password: str, email: str, is_admin: bool = False
    ) -> str:
        """幂等确保用户存在。返回 created|exists。不重置已存在用户密码。"""
        api_result = None
        try:
            api_result = self.try_admin_create_user(
                username, password, email, is_admin=is_admin
            )
        except RuntimeError as e:
            # 密码过短等：优先 HTTP 登录探测，再 CLI
            if self.http_user_exists_via_login(username, password) or self.cli_user_exists(
                username
            ):
                return "exists"
            raise e
        if api_result is not None:
            return api_result
        # 免费版无 Admin Panel：已存在用户走登录探测，避免本机无 docker 时误失败
        if self.http_user_exists_via_login(username, password):
            return "exists"
        if self.cli_user_exists(username):
            return "exists"
        return self.cli_create_user(username, password, email)

    def ensure_personal_project(self, username: str, password: str) -> str:
        """以目标用户登录创建「个人 · {username}」。返回 created|exists|skipped。"""
        title = f"个人 · {username}"
        with httpx.Client(timeout=self.cfg.timeout_s) as client:
            login = client.post(
                self._url("/api/v1/login"),
                json={"username": username, "password": password},
            )
            if login.status_code >= 400:
                # 已存在用户且非默认口令：无法代建个人板
                return "skipped"
            token = str((login.json() or {}).get("token") or "").strip()
            if not token:
                return "skipped"
            headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
            projects = client.get(self._url("/api/v1/projects"), headers=headers)
            if projects.status_code >= 400:
                raise RuntimeError(
                    f"个人项目列表失败 {username}: HTTP {projects.status_code}"
                )
            plist = projects.json()
            for p in plist if isinstance(plist, list) else []:
                if str(p.get("title") or "").strip() == title:
                    return "exists"
            created = client.put(
                self._url("/api/v1/projects"),
                headers=headers,
                json={
                    "title": title,
                    "description": "个人执行清单（Orient-G D4）",
                },
            )
            if created.status_code >= 400:
                raise RuntimeError(
                    f"创建个人项目失败 {username}: HTTP {created.status_code}: {created.text[:300]}"
                )
            return "created"


def provision_users(
    users: Iterable[dict[str, Any]],
    cfg: ProvisionConfig,
    *,
    client: VikunjaClient | None = None,
    dry_run: bool = False,
    usernames: Sequence[str] | None = None,
    allow_nonprod_write: bool = False,
    confirm_prod_db: bool = False,
) -> ProvisionSummary:
    assert_shared_write_allowed(
        cfg=cfg,
        dry_run=dry_run,
        usernames=usernames,
        allow_nonprod_write=allow_nonprod_write,
        confirm_prod_db=confirm_prod_db,
    )
    candidates = select_candidates(
        users,
        usernames=usernames,
        exclude_ephemeral=cfg.exclude_ephemeral,
        create_personal=cfg.create_personal_projects,
    )
    summary = ProvisionSummary(dry_run=dry_run)
    if dry_run:
        for c in candidates:
            summary.results.append(
                UserResult(
                    username=c.username,
                    status="dry_run",
                    detail=(
                        f"would provision perm={int(c.shared_permission)} "
                        f"reasons={','.join(c.reasons)}"
                    ),
                    shared_permission=int(c.shared_permission),
                )
            )
        return summary

    own = client is None
    vk = client or VikunjaClient(cfg)
    try:
        if own:
            vk.__enter__()
        shared = vk.ensure_shared_project()
        pid = int(shared.get("id"))
        summary.shared_project_id = pid
        for c in candidates:
            try:
                email = _email_for(c.username, cfg.email_domain)
                user_state = vk.ensure_user(
                    c.username,
                    password=cfg.default_password,
                    email=email,
                    is_admin=c.promote_instance_admin,
                )
                mem = vk.ensure_project_membership(pid, c.username, c.shared_permission)
                personal = "n/a"
                if c.create_personal:
                    # 仅新建用户可用默认口令代建；已存在则尝试，失败标 skipped
                    personal = vk.ensure_personal_project(c.username, cfg.default_password)
                summary.results.append(
                    UserResult(
                        username=c.username,
                        status="ok",
                        detail=f"user={user_state}; membership={mem}; personal={personal}",
                        shared_permission=int(c.shared_permission),
                    )
                )
            except Exception as e:  # noqa: BLE001 — 按用户失败可见，继续其余
                summary.results.append(
                    UserResult(
                        username=c.username,
                        status="error",
                        detail=str(e),
                        shared_permission=int(c.shared_permission),
                    )
                )
    finally:
        if own:
            vk.__exit__(None, None, None)
    return summary


def format_summary(summary: ProvisionSummary) -> str:
    lines = [
        f"shared_project_id={summary.shared_project_id} dry_run={summary.dry_run}",
        f"total={len(summary.results)} okish={summary.ok_count} errors={summary.error_count}",
    ]
    for r in summary.results:
        perm = "" if r.shared_permission is None else f" perm={r.shared_permission}"
        lines.append(f"  [{r.status}] {r.username}{perm}: {r.detail}")
    return "\n".join(lines)


def load_orientg_users() -> list[dict[str, Any]]:
    """加载 Orient-G 用户，并补齐多部门行（避免 list_users 后写覆盖丢财务身份）。"""
    from sqlalchemy import text

    from backend.database import get_db
    from backend.services.user_acl_store import list_users

    users = list_users()
    with get_db() as db:
        dept_rows = db.execute(
            text(
                """
                SELECT username, department_id, is_department_lead
                FROM user_department_roles
                """
            )
        ).fetchall()
    by_user: dict[str, list[dict[str, Any]]] = {}
    for r in dept_rows:
        uname = str(r[0] or "").strip()
        if not uname:
            continue
        by_user.setdefault(uname, []).append(
            {
                "department": str(r[1] or "").strip(),
                "is_department_lead": bool(r[2]),
            }
        )
    for u in users:
        deps = by_user.get(str(u.get("username") or ""), [])
        if not deps:
            continue
        u["departments"] = deps
        fin = next((d for d in deps if d.get("department") == DEPARTMENT_FINANCE), None)
        if fin:
            u["department"] = fin["department"]
            u["is_department_lead"] = bool(fin["is_department_lead"])
    return users
