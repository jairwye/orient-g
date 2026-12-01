"""跨期 hints：周期结束后才提醒（Asia/Shanghai 墙钟）。"""

from __future__ import annotations

import uuid
from datetime import datetime

import pytest

from backend.services.dev_users import ensure_department_test_user
from backend.services.work_report_orchestrator import (
    ensure_work_report_index_table,
    finalize,
    is_cross_period_hint_eligible,
    list_open_cross_period_hints,
    save_draft,
)
from backend.tests.work_report_ephemeral_cleanup import (
    cleanup_ephemeral_owners,
    tenant_id,
)

OWNER = f"wr_xph_{uuid.uuid4().hex[:8]}"
OWNER_PWD = "WrXph!2026"
DEPT = "财务部"


@pytest.fixture(scope="module", autouse=True)
def _ephemeral_users():
    ensure_work_report_index_table()
    ensure_department_test_user(
        OWNER, password=OWNER_PWD, department=DEPT, roles=[], is_department_lead=True
    )
    yield
    cleanup_ephemeral_owners([OWNER])


def _tid() -> str:
    return tenant_id()


_BODY_DAILY = """## 本期进展
完成对账

## 问题与风险
无

## 跨期/待办
跟进税务咨询

## 备注
无
"""


def test_list_open_cross_period_hints_from_prior_daily():
    tid = _tid()
    save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-10-20",
        title="含跨期日报",
        body_md=_BODY_DAILY,
    )
    hints = list_open_cross_period_hints(
        tid, OWNER, limit=5, now=datetime(2026, 10, 21, 9, 0, 0)
    )
    assert any("税务" in (h.get("snippet") or "") for h in hints)


def test_list_open_cross_period_hints_skips_current_iso_week():
    """仍在 W46 内时，不得用已定稿 W46 周报跨期项做提醒；W47 起才可。"""
    tid = _tid()
    weekly_body = """## 本期进展
周进度

## 问题与风险
无

## 跨期/待办
跟进竞品财报拆解

## 备注
无
"""
    row = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W46",
        title="个人周报 · W46",
        body_md=weekly_body,
    )
    finalize(tid, OWNER, row["report_id"])

    still_in_w46 = datetime(2026, 11, 12, 15, 0, 0)  # Thu，仍属 W46
    assert (
        is_cross_period_hint_eligible("personal_weekly", "2026-W46", now=still_in_w46)
        is False
    )
    hints_in_week = list_open_cross_period_hints(tid, OWNER, limit=5, now=still_in_w46)
    assert not any("竞品财报" in (h.get("snippet") or "") for h in hints_in_week)

    next_week = datetime(2026, 11, 16, 9, 0, 0)  # Mon W47
    assert (
        is_cross_period_hint_eligible("personal_weekly", "2026-W46", now=next_week)
        is True
    )
    hints_next = list_open_cross_period_hints(tid, OWNER, limit=5, now=next_week)
    assert any("竞品财报" in (h.get("snippet") or "") for h in hints_next)


def test_cross_period_hint_eligible_daily_monthly_boundaries():
    now = datetime(2026, 11, 12, 10, 0, 0)
    assert is_cross_period_hint_eligible("personal_daily", "2026-11-11", now=now) is True
    assert is_cross_period_hint_eligible("personal_daily", "2026-11-12", now=now) is False
    assert is_cross_period_hint_eligible("personal_monthly", "2026-10", now=now) is True
    assert is_cross_period_hint_eligible("personal_monthly", "2026-11", now=now) is False
    assert is_cross_period_hint_eligible("dept_weekly", "2026-W45", now=now) is True
    assert is_cross_period_hint_eligible("dept_weekly", "2026-W46", now=now) is False
