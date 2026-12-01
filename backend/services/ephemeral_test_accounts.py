"""合成测试账号识别（可清）与合规保留账号（永不清）。

对照 docs/test-accounts.md：
- 标准测试户（admin / fin_pro01_* / rd_pro*_*）永不判定为 ephemeral
- 受保护业务管理户实名仅经环境变量 ORIENTG_PROTECTED_USERNAMES（逗号分隔）注入，勿写进公开仓
- `wr_*`、`finance_seed_*`、`finance_test_*`、`kb_incr_*`、含 `_e2e_` / `_pytest`、
  以及「标准户名 + _后缀」的进程内临时号可清
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from typing import Iterable


def _env_protected_usernames() -> frozenset[str]:
    raw = (os.environ.get("ORIENTG_PROTECTED_USERNAMES") or "").strip()
    if not raw:
        return frozenset()
    return frozenset(x.strip() for x in raw.split(",") if x.strip())


# docs/test-accounts.md §2 — 正式测试账号白名单（精确匹配；不含真实业务户实名）
_BASE_PROTECTED_TEST_USERNAMES: frozenset[str] = frozenset(
    {
        "admin",
        "fin_pro01_member01",
        "fin_pro01_member02",
        "fin_pro01_member03",
        "fin_pro01_lead01",
        "rd_pro01_member01",
        "rd_pro01_lead01",
        "rd_pro02_member01",
        "rd_pro03_member01",
        "rd_pro03_lead01",
    }
)


def protected_test_usernames() -> frozenset[str]:
    return _BASE_PROTECTED_TEST_USERNAMES | _env_protected_usernames()


class _ProtectedUsernameSet:
    """支持 `in` / 迭代 / frozenset 兼容；每次读取合并 env。"""

    def __contains__(self, item: object) -> bool:
        return str(item or "").strip() in protected_test_usernames()

    def __iter__(self) -> Iterator[str]:
        return iter(sorted(protected_test_usernames()))

    def __len__(self) -> int:
        return len(protected_test_usernames())

    def union(self, other: Iterable[str]) -> frozenset[str]:
        return protected_test_usernames().union(other)


# 兼容旧导入名
PROTECTED_TEST_USERNAMES = _ProtectedUsernameSet()

# 明确合成前缀（历史 + 现行）；`wr_` 覆盖 wr_fs_ / wr_xph_ / wr_hj_ 等全部 wr_* 临时号
EPHEMERAL_USERNAME_PREFIXES: tuple[str, ...] = (
    "wr_",
    "finance_seed_",
    "finance_bad_",
    "finance_test_",
    "kb_incr_",
)


def _protected_base_suffix_re() -> re.Pattern[str]:
    bases = sorted(u for u in _BASE_PROTECTED_TEST_USERNAMES if u != "admin")
    return re.compile(
        r"^(" + "|".join(re.escape(u) for u in bases) + r")_[A-Za-z0-9]{4,}$"
    )


def is_ephemeral_test_username(username: str) -> bool:
    """是否为可强制清理的合成测试账号。"""
    un = (username or "").strip()
    if not un or un in protected_test_usernames():
        return False
    if un.startswith(EPHEMERAL_USERNAME_PREFIXES):
        return True
    if "_e2e_" in un:
        return True
    # 常驻名 *_pytest / *pytest* 临时户（如 kb_incr_queue_pytest、mgmt_dept_fin_pytest）
    if "_pytest" in un or un.endswith("pytest"):
        return True
    if _protected_base_suffix_re().match(un):
        return True
    return False
