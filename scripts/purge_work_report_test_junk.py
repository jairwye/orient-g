"""清扫汇报/KB/飞书镜像夹测试残留（测完必清）。

用法：
  python scripts/purge_work_report_test_junk.py
  python scripts/purge_work_report_test_junk.py --prune-member-seeds
  python scripts/purge_work_report_test_junk.py --feishu-only
  python scripts/purge_work_report_test_junk.py --feishu-dry-run

默认：ephemeral 户/夹 + 部门周月报夹残留 + 标准户冒烟标题 + 卸挂公共库污染
+ 飞书 FEISHU_DOC_FOLDER_TOKEN 夹内孤儿/fixture（保留 index 挂接的非冒烟 document_id）。
--prune-member-seeds：fin_pro01_member* 日/周各留最新一份非冒烟稿。
--feishu-only / --feishu-dry-run：只扫飞书夹。
不删受保护户（含 ORIENTG_PROTECTED_USERNAMES）非冒烟业务稿；不改密码。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.tests.work_report_ephemeral_cleanup import (  # noqa: E402
    assert_production_public_clean_of_ephemeral,
    purge_all_ephemeral_wr_junk,
    purge_feishu_mirror_folder_junk,
    tenant_id,
)


def main() -> int:
    ap = argparse.ArgumentParser(description="Purge work-report / KB / Feishu mirror junk")
    ap.add_argument(
        "--prune-member-seeds",
        action="store_true",
        help="fin_pro01_member* keep latest daily+weekly each",
    )
    ap.add_argument(
        "--feishu-only",
        action="store_true",
        help="only purge Feishu mirror folder orphans",
    )
    ap.add_argument(
        "--feishu-dry-run",
        action="store_true",
        help="list Feishu purge targets without deleting",
    )
    ap.add_argument("--tid", default="", help="tenant_id override")
    args = ap.parse_args()
    tid = (args.tid or tenant_id()).strip() or "tenant1"
    if args.feishu_only or args.feishu_dry_run:
        fs = purge_feishu_mirror_folder_junk(tid=tid, dry_run=bool(args.feishu_dry_run))
        print(json.dumps({"tenant_id": tid, "feishu": fs}, ensure_ascii=False, indent=2))
        return 0 if int(fs.get("failed") or 0) == 0 else 1
    stats = purge_all_ephemeral_wr_junk(tid=tid, prune_member_seeds=bool(args.prune_member_seeds))
    print(json.dumps({"tenant_id": tid, "stats": stats}, ensure_ascii=False, indent=2))
    assert_production_public_clean_of_ephemeral(tid=tid)
    print("OK: production public clean of ephemeral folders")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())