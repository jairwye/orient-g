"""从 Orient-G 用户表开通 Vikunja 账号 / 项目角色（1.2.4.d · D4）。

用法（项目根；脚本会加载仓库根 `.env` 与可选 `deploy/vikunja/.env`）：

  # 生产 Orient-G → 共享 Vikunja（权威全量，幂等）
  set ORIENTG_PROVISION_SOURCE_LABEL=prod
  python scripts/provision_vikunja_users.py --confirm-prod-db

  # 开发库：默认禁止全量写入共享实例；先 dry-run
  set ORIENTG_PROVISION_SOURCE_LABEL=dev
  python scripts/provision_vikunja_users.py --dry-run

  # 开发库：仅白名单写入共享实例
  python scripts/provision_vikunja_users.py --usernames fin_pro01_lead01,fin_pro01_member01

说明见 deploy/vikunja/README.md「D4」。
"""
from __future__ import annotations

import argparse
import sys
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Provision Vikunja users from Orient-G (finance + management + admin)"
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="只打印将开通的用户，不调用 Vikunja",
    )
    parser.add_argument(
        "--usernames",
        default="",
        help="逗号分隔白名单；开发侧写入共享 Vikunja 时推荐使用",
    )
    parser.add_argument(
        "--source-label",
        default="",
        help="覆盖 ORIENTG_PROVISION_SOURCE_LABEL（prod|dev|…）",
    )
    parser.add_argument(
        "--allow-nonprod-write-to-shared-vikunja",
        action="store_true",
        help="危险：允许非权威（非 prod）源对共享 Vikunja 做全量写入",
    )
    parser.add_argument(
        "--confirm-prod-db",
        action="store_true",
        help="确认当前 DATABASE_URL 已指向生产 Orient-G（权威全量写入必填）",
    )
    parser.add_argument(
        "--sync-permissions",
        action="store_true",
        help="强制把共享项目权限对齐映射（可降级）；默认只升不降",
    )
    parser.add_argument(
        "--include-ephemeral",
        action="store_true",
        help="不过滤 ephemeral 测号（默认过滤）",
    )
    args = parser.parse_args(argv)

    from backend.services.vikunja_provision import (
        ProvisionConfig,
        ProvisionSafetyError,
        format_summary,
        load_orientg_users,
        load_project_dotenv,
        mask_database_url,
        provision_users,
    )

    load_project_dotenv(root=ROOT)
    cfg = ProvisionConfig.from_env()
    if args.source_label.strip():
        cfg = replace(cfg, source_label=args.source_label.strip().lower())
    if args.include_ephemeral:
        cfg = replace(cfg, exclude_ephemeral=False)
    if args.sync_permissions:
        cfg = replace(cfg, sync_permissions=True)

    usernames = [x.strip() for x in (args.usernames or "").split(",") if x.strip()]

    print(
        f"[vikunja-provision] api={cfg.api_url or '(missing)'} "
        f"source={cfg.source_label} shared={cfg.shared_instance} "
        f"authoritative={cfg.authoritative_source} dry_run={args.dry_run} "
        f"db={mask_database_url(cfg.database_url)}"
    )
    if not args.dry_run and not cfg.api_url:
        print("ERROR: 请设置 VIKUNJA_API_URL 或 VIKUNJA_PUBLIC_URL（仓库根 .env）", file=sys.stderr)
        return 2

    try:
        users = load_orientg_users()
        summary = provision_users(
            users,
            cfg,
            dry_run=bool(args.dry_run),
            usernames=usernames or None,
            allow_nonprod_write=bool(args.allow_nonprod_write_to_shared_vikunja),
            confirm_prod_db=bool(args.confirm_prod_db),
        )
    except ProvisionSafetyError as e:
        print(f"SAFETY BLOCK: {e}", file=sys.stderr)
        return 3
    except Exception as e:  # noqa: BLE001
        print(f"ERROR: {e}", file=sys.stderr)
        return 1

    print(format_summary(summary))
    if summary.error_count:
        print(
            f"\n完成但有 {summary.error_count} 个用户失败（见上）。"
            "新用户默认口令见 VIKUNJA_PROVISION_DEFAULT_PASSWORD（默认 123456）；"
            "建议首次登录后修改。已存在用户不会改密。"
        )
        return 4
    if not args.dry_run:
        print(
            "\n完成。新用户默认口令与 Orient-G 管理重置默认一致（可经环境变量覆盖）；"
            "无 Orient-G↔Vikunja 密码同步；请通知用户首次登录后修改。"
            "CLI 建用户回退仅限本机运维短窗口；优先 Admin HTTP API。"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
