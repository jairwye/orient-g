"""1.2.4.a 汇报状态机与 submit ACL。

约定：临时户 `wr_owner_*` / `wr_other_*` / `wr_mgmt_*` 必须 module teardown，不得污染生产公共库。
"""

from __future__ import annotations

import re
import uuid

import jwt
import pytest

from backend.config import settings
from backend.services import kb_documents as kb_docs
from backend.services.dev_users import ensure_department_test_user
from backend.services.knowledge_acl import compute_acl_scope, load_fixtures
from backend.services.user_acl_store import ROLE_MANAGEMENT
from backend.services.work_report_orchestrator import (
    WorkReportError,
    _is_finalize_cta_line,
    _is_meta_discourse_line,
    compose_canonical_body_md,
    delete_index_by_doc_id,
    delete_report,
    ensure_work_report_index_table,
    filter_basic_finance_ops_body,
    finalize,
    finalize_quality_gaps,
    get_report,
    list_open_cross_period_hints,
    list_reports,
    polish_work_report_body,
    purge_orphan_work_report_index,
    rebuild_dept_weekly_open_cross_checklist,
    save_draft,
    submit,
    synthesize_dept_weekly_from_members,
    synthesize_personal_monthly_from_weeklies,
    synthesize_personal_weekly_from_dailies,
    format_period_zh,
    default_display_title,
)
from backend.tests.work_report_ephemeral_cleanup import (
    assert_production_public_clean_of_ephemeral,
    cleanup_ephemeral_owners,
    tenant_id,
)

OWNER = f"wr_owner_{uuid.uuid4().hex[:8]}"
OTHER = f"wr_other_{uuid.uuid4().hex[:8]}"
MGMT = f"wr_mgmt_{uuid.uuid4().hex[:8]}"
OWNER_PWD = "WrOwner!2026"
OTHER_PWD = "WrOther!2026"
MGMT_PWD = "WrMgmt!2026"
DEPT = "财务部"


@pytest.fixture(scope="module", autouse=True)
def _setup_users_and_table():
    ensure_work_report_index_table()
    ensure_department_test_user(
        OWNER, password=OWNER_PWD, department=DEPT, roles=[], is_department_lead=True
    )
    ensure_department_test_user(OTHER, password=OTHER_PWD, department=DEPT, roles=[])
    ensure_department_test_user(
        MGMT, password=MGMT_PWD, department="总裁办", roles=[ROLE_MANAGEMENT]
    )
    yield
    cleanup_ephemeral_owners([OWNER, OTHER, MGMT])
    assert_production_public_clean_of_ephemeral()


def _tid() -> str:
    return tenant_id()


def _mgmt_token() -> str:
    return jwt.encode({"sub": MGMT}, settings.auth_secret, algorithm="HS256")


def test_public_card_includes_stable_folder_id():
    from backend.services.work_report_orchestrator import public_card
    from backend.services.work_report_folders import (
        resolve_folder_id_for_report_kind,
        stable_daily_folder_id,
        stable_dept_period_folder_id,
        stable_period_folder_id,
    )
    from backend.services.user_acl_store import get_user

    daily = public_card(
        {
            "report_id": "r1",
            "doc_id": "d1",
            "owner_username": "fin_pro01_member01",
            "report_kind": "personal_daily",
            "period": "2026-11-03",
            "status": "finalized",
            "title": "日报",
        }
    )
    assert daily["folder_id"] == stable_daily_folder_id("fin_pro01_member01")
    weekly = public_card(
        {
            "report_id": "r2",
            "doc_id": "d2",
            "owner_username": "fin_pro01_member01",
            "report_kind": "personal_weekly",
            "period": "2026-W45",
            "status": "finalized",
            "title": "周报",
        }
    )
    # personal_weekly 恒为个人周月报（员工与负责人相同）
    expected_period = resolve_folder_id_for_report_kind(
        get_user("fin_pro01_member01"), "fin_pro01_member01", "personal_weekly"
    )
    assert weekly["folder_id"] == expected_period
    assert expected_period == stable_period_folder_id("fin_pro01_member01")

    # dept_weekly → 部门周月报（有部门时）
    user = get_user("fin_pro01_member01") or {}
    dept = str(user.get("department") or "").strip()
    dept_card = public_card(
        {
            "report_id": "r3",
            "doc_id": "d3",
            "owner_username": "fin_pro01_member01",
            "report_kind": "dept_weekly",
            "period": "2026-W45",
            "status": "draft",
            "title": "部门周报",
        }
    )
    if dept:
        assert dept_card["folder_id"] == stable_dept_period_folder_id(dept)
    else:
        assert dept_card["folder_id"] == stable_period_folder_id("fin_pro01_member01")


_BODY_OK = compose_canonical_body_md(
    progress="完成对账",
    risk="无",
    cross="明日重点：跟进税务回函",
    notes="无",
)


def test_compose_and_quality_gaps():
    body = compose_canonical_body_md(
        progress="做了 A", risk="无", cross="下期重点：对账复核"
    )
    assert "## 本期进展" in body
    assert (
        finalize_quality_gaps(
            period="2026-10-29", body_md=body, report_kind="personal_daily"
        )
        == []
    )
    assert finalize_quality_gaps(
        period="", body_md=body, report_kind="personal_daily"
    )
    assert any(
        "进展" in g
        for g in finalize_quality_gaps(
            period="2026-10-29",
            body_md="## 本期进展\n（待补录）\n",
            report_kind="personal_daily",
        )
    )
    assert any(
        "进展" in g and "无" in g
        for g in finalize_quality_gaps(
            period="2026-10-29",
            body_md=compose_canonical_body_md(
                progress="无", risk="无", cross="明日重点：报税"
            ),
            report_kind="personal_daily",
        )
    )
    assert any(
        "跨期" in g
        for g in finalize_quality_gaps(
            period="2026-10-29",
            body_md=compose_canonical_body_md(progress="做了 A", risk="无", cross="无"),
            report_kind="personal_daily",
        )
    )


def test_polish_strips_doc_chunk_and_filler():
    raw = compose_canonical_body_md(
        progress="简单说一下完成对账\n[doc_chunk id=1]\n- 完成对账",
        risk="无",
        cross="明日重点：复核凭证",
        notes="无",
    )
    out = polish_work_report_body(raw)
    assert "doc_chunk" not in out
    assert "完成对账" in out
    assert "明日重点" in out


def test_polish_strips_synth_source_crumbs_from_weekly_seed():
    """周报合成种子里的 ### period·title / 孤立日期 / 个人日报来源行须洗掉。"""
    raw = """## 本期进展
-
2026

### 2026-11-10 · 个人日报2026
11-10 ·个人日报2026
11-10
退伙协议及相关分配、变更决议文档：非在职合伙人签字全部收集完成
汇报助理：完成功能要求与基础 UI

## 问题与风险
2026-11-10 ·个人日报2026
11-10
无

## 跨期/待办
### 2026-11-10 ·个人日报2026
-
2026
11-10 ·个人日报2026
退伙协议：本周内邀约在职合伙人签署

## 备注
2026-11-10 ·个人日报2026
无
"""
    out = polish_work_report_body(raw)
    assert "###" not in out
    assert "个人日报" not in out
    assert not re.search(r"(?m)^\s*-?\s*2026\s*$", out)
    assert not re.search(r"(?m)^\s*-?\s*11-10\s*$", out)
    assert "11-10 ·" not in out
    assert "退伙协议" in out
    assert "汇报助理" in out
    assert "在职合伙人签署" in out


def test_polish_strips_live_seed_labels_with_spaced_titles():
    """live 种子：### 2026-11-11 · 个人日报 2026-11-11 / 裸 11-11 / 个人日报 2026。"""
    raw = """## 本期进展
### 2026-11-11 · 个人日报 2026-11-11
2026-11-11 · 个人日报 2026
个人日报 2026
11-11
- 退伙协议及相关分配、变更决议文档：非在职合伙人签字全部收集完成
### 2026-11-10 · 个人日报 2026-11-10
- 汇报助理：完成功能要求与基础 UI

## 问题与风险
2026-11-11 · 个人日报 2026-11-11
11-11
暂无

## 跨期/待办
### 2026-11-11 · 个人日报 2026-11-11
- 退伙协议：本周内邀约在职合伙人签署

## 备注
无
"""
    out = polish_work_report_body(raw)
    assert "###" not in out
    assert "个人日报" not in out
    assert not re.search(r"(?m)^\s*-?\s*11-11\s*$", out)
    assert "2026-11-11 ·" not in out
    assert "退伙协议" in out
    assert "汇报助理" in out


def test_finalize_polishes_synth_source_crumbs():
    tid = _tid()
    noisy = """## 本期进展
### 2026-11-10 ·个人日报2026
11-10
完成竞品半年报汇析

## 问题与风险
无

## 跨期/待办
明日重点：推进海南事项

## 备注
无
"""
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W46",
        title="含噪声周报",
        body_md=noisy,
    )
    fin = finalize(tid, OWNER, draft["report_id"])
    body = str(fin.get("body_md") or "")
    assert "###" not in body
    assert "个人日报" not in body
    assert "竞品半年报" in body


def test_personal_daily_draft_to_finalize_skips_feishu(monkeypatch):
    """未配置飞书镜像凭证时 finalize 应 skipped（与本机 .env 是否已配 FEISHU_APP_* 无关）。"""
    monkeypatch.setattr(settings, "feishu_app_id", None, raising=False)
    monkeypatch.setattr(settings, "feishu_app_secret", None, raising=False)
    tid = _tid()
    period = "2026-10-29"
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period=period,
        title="今日日报",
        body_md=_BODY_OK,
    )
    assert draft["status"] == "draft"
    assert draft["report_kind"] == "personal_daily"
    assert draft.get("doc_id")

    fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["status"] == "finalized"
    assert fin["feishu_sync_status"] == "skipped"
    assert fin.get("finalized_at")

    with pytest.raises(WorkReportError) as ei:
        submit(tid, OWNER, draft["report_id"])
    assert ei.value.code == "submit_not_applicable"


def test_finalize_rejects_incomplete_sections():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-10-28",
        title="缺节日报",
        body_md="## 本期进展\n（待补录）\n\n## 问题与风险\n（待补录）\n",
    )
    with pytest.raises(WorkReportError) as ei:
        finalize(tid, OWNER, draft["report_id"])
    assert ei.value.code == "quality_gate"


def test_personal_monthly_draft_supported():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_monthly",
        period="2026-10",
        title="十月月报",
        body_md=compose_canonical_body_md(
            progress="结账", risk="无", cross="下月重点：年终对账", notes="无"
        ),
    )
    assert draft["status"] == "draft"
    assert draft["report_kind"] == "personal_monthly"
    fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["status"] == "finalized"


def test_dept_weekly_submit_opens_allow_management():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="dept_weekly",
        period="2026-W44",
        title="财务部周报",
        body_md=compose_canonical_body_md(
            progress="汇总", risk="无", cross="下周重点：跨组对账", notes="无"
        ),
        department_id=DEPT,
    )
    fin = finalize(tid, OWNER, draft["report_id"])
    assert fin["status"] == "finalized"
    doc_id = str(fin.get("doc_id") or "")
    assert doc_id

    # 负责人「周月报」夹已 share→management：定稿后管理层即可经 KB 看到文档；
    # submit 仍负责状态机 submitted + 显式 allow_management（幂等）。
    with pytest.raises(WorkReportError) as ei:
        submit(tid, OTHER, draft["report_id"])
    assert ei.value.code == "forbidden"

    sub = submit(tid, OWNER, draft["report_id"])
    assert sub["status"] == "submitted"
    assert sub.get("submitted_by") == OWNER

    acl = kb_docs.get_special_doc_acl(tid, doc_id)
    assert acl.get("allow_management") is True

    scope_after = compute_acl_scope(_mgmt_token(), fixtures=load_fixtures())
    assert doc_id in set(scope_after.get("allowed_doc_ids") or [])

    mgmt_items = list_reports(tid, MGMT, status="submitted")
    assert any(x.get("report_id") == draft["report_id"] for x in mgmt_items)

    other_items = list_reports(tid, OTHER)
    assert all(x.get("report_id") != draft["report_id"] for x in other_items)


def test_cannot_submit_before_finalize():
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="dept_weekly",
        period="2026-W45",
        title="未定稿周报",
        body_md="draft only",
        department_id=DEPT,
    )
    with pytest.raises(WorkReportError) as ei:
        submit(tid, OWNER, draft["report_id"])
    assert ei.value.code == "not_finalized"
    assert get_report(tid, draft["report_id"])["status"] == "draft"


def test_save_draft_rejects_unknown_kind():
    with pytest.raises(WorkReportError) as ei:
        save_draft(
            _tid(),
            OWNER,
            report_kind="annual_crazy",
            period="2026",
            title="x",
            body_md="y",
        )
    assert ei.value.code == "invalid_report_kind"


_BODY_DAILY = """## 本期进展
完成对账

## 问题与风险
无

## 跨期/待办
跟进税务咨询

## 备注
无
"""


def test_list_open_cross_period_hints_from_draft():
    tid = _tid()
    save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-10-20",
        title="含跨期日报",
        body_md=_BODY_DAILY,
    )
    # 固定「次日」避免日历漂移；日报仅 period < today 才进跨期提醒
    from datetime import datetime

    hints = list_open_cross_period_hints(
        tid, OWNER, limit=5, now=datetime(2026, 10, 21, 9, 0, 0)
    )
    assert any("税务" in (h.get("snippet") or "") for h in hints)


def test_list_open_cross_period_hints_skips_current_iso_week():
    """仍在 W46 内时，不得用已定稿 W46 周报跨期项做提醒；W47 起才可。"""
    from datetime import datetime

    from backend.services.work_report_orchestrator import is_cross_period_hint_eligible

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
    assert is_cross_period_hint_eligible(
        "personal_weekly", "2026-W46", now=still_in_w46
    ) is False
    hints_in_week = list_open_cross_period_hints(
        tid, OWNER, limit=5, now=still_in_w46
    )
    assert not any("竞品财报" in (h.get("snippet") or "") for h in hints_in_week)

    next_week = datetime(2026, 11, 16, 9, 0, 0)  # Mon W47
    assert is_cross_period_hint_eligible(
        "personal_weekly", "2026-W46", now=next_week
    ) is True
    hints_next = list_open_cross_period_hints(tid, OWNER, limit=5, now=next_week)
    assert any("竞品财报" in (h.get("snippet") or "") for h in hints_next)


def test_cross_period_hint_eligible_daily_monthly_boundaries():
    from datetime import datetime

    from backend.services.work_report_orchestrator import is_cross_period_hint_eligible

    now = datetime(2026, 11, 12, 10, 0, 0)
    assert is_cross_period_hint_eligible("personal_daily", "2026-11-11", now=now) is True
    assert is_cross_period_hint_eligible("personal_daily", "2026-11-12", now=now) is False
    assert is_cross_period_hint_eligible("personal_monthly", "2026-10", now=now) is True
    assert is_cross_period_hint_eligible("personal_monthly", "2026-11", now=now) is False
    assert is_cross_period_hint_eligible("dept_weekly", "2026-W45", now=now) is True
    assert is_cross_period_hint_eligible("dept_weekly", "2026-W46", now=now) is False


def test_synthesize_personal_weekly_from_finalized_dailies():
    tid = _tid()
    # 用固定日期落在同一 ISO 周：2026-10-26 是周一 → 2026-W44
    d1 = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-10-26",
        title="周一日报",
        body_md=_BODY_DAILY.replace("跟进税务咨询", "明日重点：凭证复核"),
    )
    finalize(tid, OWNER, d1["report_id"])
    d2 = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-10-27",
        title="周二日报",
        body_md=_BODY_DAILY.replace("完成对账", "资金周报").replace(
            "跟进税务咨询", "明日重点：资金表定稿"
        ),
    )
    finalize(tid, OWNER, d2["report_id"])

    out = synthesize_personal_weekly_from_dailies(tid, OWNER, period="2026-W44")
    assert out["report"]["report_kind"] == "personal_weekly"
    assert out["report"]["status"] == "draft"
    assert out["source_count"] >= 2
    assert out["empty"] is False
    assert out["report"]["title"] == "个人周报 · 2026年10月第4周"
    assert "W44" not in (out["report"].get("title") or "")
    body = out["report"].get("body_md") or ""
    assert "完成对账" in body or "资金周报" in body
    # 落库种子须已 polish：禁止 ### 来源小标题 / 个人日报日期堆砌进 draft/KB
    assert "###" not in body
    assert "个人日报" not in body
    seed = out.get("seed_body_md") or ""
    assert seed  # Hermes 仍可读带来源标签的种子
    assert "###" in seed or "周一日报" in seed or "周二日报" in seed


def test_format_period_zh_and_default_display_title():
    """展示名用中文周次；内部 period 仍可为 YYYY-Www。"""
    assert format_period_zh("2026-W46") == "2026年11月第2周"
    assert format_period_zh("2026-W45") == "2026年11月第1周"
    assert format_period_zh("2026-W44") == "2026年10月第4周"
    assert format_period_zh("2026-11-11") == "2026年11月11日"
    assert format_period_zh("2026-11") == "2026年11月"
    assert default_display_title("personal_weekly", "2026-W46") == "个人周报 · 2026年11月第2周"
    assert default_display_title("dept_weekly", "2026-W46", department_id="财务部") == (
        "财务部周报 · 2026年11月第2周"
    )
    assert default_display_title("personal_daily", "2026-11-11") == "个人日报 · 2026年11月11日"
    assert default_display_title("personal_monthly", "2026-11") == "个人月报 · 2026年11月"


def test_synthesize_personal_monthly_from_finalized_weeklies():
    """个人月报初稿：聚合落在目标月内的已定稿 personal_weekly。"""
    tid = _tid()
    # 2026-W44 = Oct 26–Nov 1 → 与 2026-10 重叠；2026-W43 = Oct 19–25 → 整周在 10 月
    w43 = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W43",
        title="W43周报",
        body_md=_BODY_DAILY.replace("完成对账", "十月中旬结账").replace(
            "跟进税务咨询", "下周重点：资金表"
        ),
    )
    finalize(tid, OWNER, w43["report_id"])
    w44 = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W44",
        title="W44周报",
        body_md=_BODY_DAILY.replace("完成对账", "竞品半年报汇析").replace(
            "跟进税务咨询", "下周重点：月报初稿"
        ),
    )
    finalize(tid, OWNER, w44["report_id"])
    # 明确落在 11 月的周报不应进入 10 月月报
    w46 = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W46",
        title="W46周报",
        body_md=_BODY_DAILY.replace("完成对账", "十一月专项"),
    )
    finalize(tid, OWNER, w46["report_id"])

    out = synthesize_personal_monthly_from_weeklies(tid, OWNER, period="2026-10")
    assert out["report"]["report_kind"] == "personal_monthly"
    assert out["report"]["period"] == "2026-10"
    assert out["report"]["status"] == "draft"
    assert out["empty"] is False
    assert out["source_count"] >= 2
    body = out["report"].get("body_md") or ""
    assert "十月中旬结账" in body or "竞品半年报汇析" in body
    assert "十一月专项" not in body
    assert out["fallback"] is False


def test_polish_strips_dept_per_person_source_labels():
    """部门周报按人分块标签（username · period · 个人周报）须从确认稿/落库稿洗掉。"""
    raw = """## 本期进展
### example_lead · 2026-W46 · 个人周报 2026
example_lead · 2026-W46 · 个人周报
2026-11-11 · 个人日报 2026
- 负责人推进海南跨境资金专项口径对齐
### fin_pro01_member01 · 2026-W46 · 个人周报
fin_pro01_member01 · 2026-W46 · 成员周报
- 完成银行收付与日常凭证录入
- 同步海南跨境资金专项材料

## 问题与风险
无

## 跨期/待办
### example_lead · 2026-W46 · 个人周报
- 下周重点：管理层材料

## 备注
无
"""
    out = polish_work_report_body(raw)
    assert "###" not in out
    assert "example_lead ·" not in out
    assert "fin_pro01_member01" not in out
    assert "个人日报" not in out
    assert "个人周报" not in out
    assert "成员周报" not in out
    assert "海南跨境资金专项" in out


def test_synthesize_dept_weekly_from_member_weeklies():
    tid = _tid()
    # OTHER 成员已定稿个人周报；OWNER 为负责人汇总
    member = save_draft(
        tid,
        OTHER,
        report_kind="personal_weekly",
        period="2026-W46",
        title="成员周报",
        body_md=_BODY_DAILY.replace("跟进税务咨询", "下周重点：费用分摊"),
        department_id=DEPT,
    )
    finalize(tid, OTHER, member["report_id"])

    out = synthesize_dept_weekly_from_members(tid, OWNER, period="2026-W46", department_id=DEPT)
    assert out["report"]["report_kind"] == "dept_weekly"
    assert out["report"]["status"] == "draft"
    assert out["empty"] is False
    assert out["source_count"] >= 1
    assert out["report"]["title"] == "财务部周报 · 2026年11月第2周"
    assert "W46" not in (out["report"].get("title") or "")
    body = out["report"].get("body_md") or ""
    # 落库稿：团队事实要点；禁止按人分块标签 / 来源碎屑
    assert "完成对账" in body or "费用分摊" in body
    assert "###" not in body
    assert OTHER not in body
    assert "成员周报" not in body
    assert re.search(rf"(?m)^\s*{re.escape(OTHER)}\s*[·•]", body) is None
    seed = out.get("seed_body_md") or ""
    assert seed  # Hermes 仍可读带来源标签的种子
    assert OTHER in seed or "成员周报" in seed or "###" in seed


def test_synthesize_dept_weekly_lead_mainline_merges_member_and_filters_basic():
    """lead 周报为主线；成员同主题合并进落库稿；基础琐事可轻量下沉；种子仍可带分块。"""
    tid = _tid()
    period = "2026-W48"
    lead_weekly = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period=period,
        title="负责人周报",
        body_md=compose_canonical_body_md(
            progress="推进海南跨境资金专项口径对齐\n完成银行收付与日常凭证录入",
            risk="无",
            cross="下周重点：管理层专项汇报",
            notes="无",
        ),
        department_id=DEPT,
    )
    finalize(tid, OWNER, lead_weekly["report_id"])
    member = save_draft(
        tid,
        OTHER,
        report_kind="personal_weekly",
        period=period,
        title="成员周报",
        body_md=compose_canonical_body_md(
            progress="同步海南跨境资金专项材料\n日常对账流水核对",
            risk="无",
            cross="下周重点：费用分摊表",
            notes="无",
        ),
        department_id=DEPT,
    )
    finalize(tid, OTHER, member["report_id"])

    out = synthesize_dept_weekly_from_members(tid, OWNER, period=period, department_id=DEPT)
    assert out["empty"] is False
    assert out["source_count"] >= 2
    body = out["report"].get("body_md") or ""
    assert "海南跨境资金专项" in body
    assert OTHER not in body
    assert "example_lead ·" not in body and f"{OWNER} ·" not in body
    assert "###" not in body
    # deterministic 轻量辅助：日常基础事项不下沉进落库主叙事（权威仍交给 Hermes）
    assert "日常凭证录入" not in body
    assert "日常对账流水" not in body
    seed = out.get("seed_body_md") or ""
    assert OWNER in seed or "负责人" in seed or "###" in seed


def test_synthesize_dept_weekly_includes_lead_dailies_with_member_weeklies():
    """产品：众人已定稿周报 + 负责人本人本周已定稿日报一并进入部门周报初稿。"""
    tid = _tid()
    period = "2026-W47"
    member = save_draft(
        tid,
        OTHER,
        report_kind="personal_weekly",
        period=period,
        title="成员周报W47",
        body_md=_BODY_DAILY.replace("完成对账", "成员费用分摊定稿"),
        department_id=DEPT,
    )
    finalize(tid, OTHER, member["report_id"])
    lead_daily = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-16",  # ISO week 2026-W47
        title="负责人日报",
        body_md=_BODY_DAILY.replace("完成对账", "负责人主持周会并审阅汇总口径"),
        department_id=DEPT,
    )
    finalize(tid, OWNER, lead_daily["report_id"])

    out = synthesize_dept_weekly_from_members(tid, OWNER, period=period, department_id=DEPT)
    assert out["empty"] is False
    assert out["source_count"] >= 2
    assert "lead_daily" in str(out.get("source_kind") or "")
    body = out["report"].get("body_md") or ""
    assert "成员费用分摊定稿" in body
    assert "负责人主持周会" in body
    assert OTHER not in body
    assert "###" not in body


def test_synthesize_dept_weekly_forbidden_for_non_lead():
    tid = _tid()
    with pytest.raises(WorkReportError) as ei:
        synthesize_dept_weekly_from_members(tid, OTHER, period="2026-W46", department_id=DEPT)
    assert ei.value.code == "forbidden"


def test_filter_basic_finance_ops_removes_routine_keeps_substantive():
    """部门周报：下沉银行收付/日常凭证等基础事项，保留异常/专项等实质进展。"""
    before = """## 本期进展
- 完成银行收付与日常凭证录入
- 推进海南跨境资金专项口径对齐
- 日常对账流水核对
- 银行收付异常差异排查并闭环

## 问题与风险
无

## 跨期/待办
- 下周重点：专项汇报材料

## 备注
（待补录）
"""
    out = filter_basic_finance_ops_body(before)
    assert out["removed_count"] >= 2
    after = out["after_body_md"]
    assert "海南跨境资金专项" in after
    assert "异常差异排查" in after
    assert "日常凭证录入" not in after
    assert "日常对账流水" not in after
    assert out["before_body_md"] == before
    assert any("银行收付" in x or "日常凭证" in x for x in out["removed_items"])


def test_filter_basic_finance_ops_noop_when_no_match():
    body = """## 本期进展
- 完成竞品财报口径对表

## 问题与风险
无

## 跨期/待办
- 下周重点：管理层材料

## 备注
无
"""
    out = filter_basic_finance_ops_body(body)
    assert out["removed_count"] == 0
    assert "竞品财报" in out["after_body_md"]


def test_polish_strips_meta_discourse_from_notes():
    """备注/正文不得保留过滤对照、风格评估、重组说明；四节内定稿 CTA 也不进 body_md。"""
    raw = compose_canonical_body_md(
        progress="完成竞品半年报汇析",
        risk="无",
        cross="下期重点：专项汇报材料",
        notes=(
            "（已下沉日常基础事项 3 条，详见过滤对照）\n"
            "- 基础事项已下沉 2 条\n"
            "- 各条均为结果导向，无需改写\n"
            "- 素材已按负责人主线合并，请确认后点击定稿\n"
            "重组说明：成员同主题已归并，软主题保留。\n"
            "请确认后点击「定稿」或回复「定稿」"
        ),
    )
    out = polish_work_report_body(raw)
    assert "过滤对照" not in out
    assert "基础事项已下沉" not in out
    assert "无需改写" not in out
    assert "素材已按" not in out
    assert "重组说明" not in out
    assert "请确认后点击" not in out
    assert "完成竞品半年报汇析" in out


def test_meta_discourse_whitelists_finalize_cta():
    """短定稿 CTA 白名单：非元话语；重组说明/风格评估/素材已按仍剥。"""
    assert _is_finalize_cta_line("请确认后点击「定稿」或回复「定稿」") is True
    assert _is_finalize_cta_line("请确认后点击定稿") is True
    assert _is_finalize_cta_line("请确认；无误请点「定稿」，或回复「定稿」。") is True
    assert _is_meta_discourse_line("请确认后点击「定稿」或回复「定稿」") is False
    assert _is_meta_discourse_line("请确认后点击定稿") is False
    assert _is_meta_discourse_line("重组说明：成员同主题已归并，软主题保留。") is True
    assert _is_meta_discourse_line("风格评估：各条均为结果导向，无需改写。") is True
    assert _is_meta_discourse_line("素材已按负责人主线合并，请确认后点击定稿") is True


def test_meta_discourse_strips_zijian_and_daibu_coaching():
    """自检/待补量化/不影响定稿旁白须剥；空节占位（待补录）不算元话语。"""
    assert _is_meta_discourse_line(
        "待补量化数据（不影响定稿，可后续补充）：现金流异常项数量"
    )
    assert _is_meta_discourse_line("自检：四节齐备；风险条均带影响表述。")
    assert _is_meta_discourse_line("待补充：异常项数/金额")
    assert _is_meta_discourse_line("缺量化，请补数后再润色")
    assert not _is_meta_discourse_line("（待补录）")
    assert not _is_meta_discourse_line("下期重点：跟进税务回函")


def test_polish_strips_ziji_daibu_from_notes():
    """确认稿备注里的自检/待补不得进 polish 后 body。"""
    dirty = compose_canonical_body_md(
        progress="- 项目现金流周滚测完成，异常项输出清单",
        risk="无",
        cross="- 下期重点：管理层专项汇报",
        notes=(
            "- 待补量化数据（不影响定稿，可后续补充）：现金流异常项数量\n"
            "自检：四节齐备；风险条均带影响表述。"
        ),
    )
    out = polish_work_report_body(dirty)
    assert "项目现金流周滚测" in out
    assert "待补量化" not in out
    assert "不影响定稿" not in out
    assert "可后续补充" not in out
    assert "自检：" not in out
    # 备注剥空后落「无」
    note = out.split("## 备注", 1)[-1].split("## ", 1)[0]
    assert "无" in note
    assert "待补录" not in note


def test_meta_discourse_strips_polish_receipt_and_section_ready_narration():
    """润色操作回执 / 三节齐备 / 无备注节 等过程旁白须剥；业务「文档齐备」不误伤。"""
    assert _is_meta_discourse_line(
        "已按建议润色整份（采纳结果导向表述与下期重点改写）；「润色要点」那条已从跨期节删除，无备注节。"
    )
    assert _is_meta_discourse_line(
        "三节齐备、跨期条目均为下期重点，无本期内未结口吻，可点「定稿」"
    )
    assert _is_meta_discourse_line("四节齐备，自检通过。确认稿如下：")
    assert _is_meta_discourse_line("润色要点：进展改为结果导向，备注节已删除")
    assert _is_meta_discourse_line("无备注节")
    assert _is_meta_discourse_line(
        "**定稿前可补充（不强制）** 税务回函的阻塞方——补充后稿子更实；不补充也可定稿。"
    )
    assert _is_meta_discourse_line("这是周报确认稿，可直接点定稿或回复「定稿」。")
    assert _is_meta_discourse_line("这是周报确认稿")
    assert _is_meta_discourse_line("可直接点定稿")
    assert not _is_meta_discourse_line(
        "退伙协议及相关分配、变更决议文档齐备：非在职合伙人签字全部收集完成"
    )
    assert not _is_meta_discourse_line("下期重点：竞品财报拆解列为跨期未结项")
    assert not _is_meta_discourse_line(
        "税务回函：下周三前跟进（负责人：example_lead）"
    )
    assert _is_meta_discourse_line(
        "补充说明：未提供异常项数/金额，保持原表述。"
    )
    assert _is_meta_discourse_line(
        "补充说明：用户未补充量化，各节保持原表述。"
    )
    assert _is_meta_discourse_line("未提供异常项，保持原表述")


def test_polish_strips_supplement_narration_from_notes():
    """「补充说明：未提供异常项…保持原表述」过程旁白不得进 polish 后 body。"""
    dirty = compose_canonical_body_md(
        progress="- 推进竞品半年报汇析",
        risk="- 无",
        cross="- 税务回函：下周三前跟进（负责人：fin_pro01_member02）",
        notes="补充说明：未提供异常项数/金额，保持原表述。",
    )
    out = polish_work_report_body(dirty)
    assert "税务回函" in out
    assert "补充说明" not in out
    assert "未提供异常项" not in out
    assert "保持原表述" not in out


def test_polish_strips_polish_receipt_from_cross_section():
    """跨期节末尾润色回执/齐备旁白不得进 polish 后 body。"""
    dirty = compose_canonical_body_md(
        progress="- 竞品半年报口径对齐完成，KR跟踪台账更新至本期口径",
        risk="- 应付对账差异项未结，延迟将影响账务关闭节奏",
        cross=(
            "- 退伙协议在职合伙人签署：下周一前完成邀约，决定协议最终生效\n"
            "- 税务回函：下周三前完成跟进\n"
            "- 已按建议润色整份（采纳结果导向表述与下期重点改写）；「润色要点」那条已从跨期节删除，无备注节。\n"
            "- 三节齐备、跨期条目均为下期重点，无本期内未结口吻，可点「定稿」\n"
            "润色要点：进展条目改为结果导向表述，备注节已删除，未写入自检或待补旁白。"
        ),
        notes="无",
    )
    out = polish_work_report_body(dirty)
    assert "竞品半年报口径对齐" in out
    assert "退伙协议" in out
    assert "税务回函" in out
    assert "已按建议润色" not in out
    assert "润色要点" not in out
    assert "三节齐备" not in out
    assert "无备注节" not in out
    assert "可点「定稿」" not in out


def test_polish_strips_same_period_bubble_meta_from_body():
    """查阅旁白「同周期已定稿…仍为草稿」不得进 body_md / save_draft。"""
    dirty = compose_canonical_body_md(
        progress="- 完成竞品半年报口径核对",
        risk="无",
        cross="- 下期重点：签署",
        notes="无\n同周期已定稿：个人周报（11-11）、个人日报（11-10、11-11）。这份部门周报仍为草稿，可点「定稿」或继续修改。",
    )
    assert _is_meta_discourse_line(
        "同周期已定稿：个人周报（11-11）、个人日报（11-10、11-11）。"
    )
    assert _is_meta_discourse_line("这份部门周报仍为草稿，可点「定稿」或继续修改。")
    out = polish_work_report_body(dirty)
    assert "竞品半年报口径核对" in out
    assert "同周期已定稿" not in out
    assert "仍为草稿" not in out
    assert "可点「定稿」" not in out


def test_polish_keeps_soft_theme_headings_demoted_to_bold():
    """软主题 ### / **主题** 保留为粗体；来源碎屑 ### 仍剥。"""
    raw = """## 本期进展
### 退伙协议与合伙企业治理
- 非在职合伙人签字全部收集完成
**财务与资金计划**
- 确定往来账平账口径
### 2026-11-11 · 个人日报 2026-11-11
- 不应保留来源标签
### example_lead · 2026-W46 · 个人周报
- 按人分块须剥

## 问题与风险
无

## 跨期/待办
- 下期重点：在职合伙人签署

## 备注
无
"""
    out = polish_work_report_body(raw)
    assert "**退伙协议与合伙企业治理**" in out
    assert "**财务与资金计划**" in out
    assert "非在职合伙人签字" in out
    assert "###" not in out
    assert "个人日报" not in out
    assert "example_lead" not in out


def test_polish_demotes_misleveled_h2_soft_themes():
    """误升为 ## 的软主题须降为 **主题**，不得与四节同级。"""
    raw = """## 本期进展
## 退伙协议与合伙企业治理
- 非在职合伙人签字全部收集完成
## 财务与资金计划
- 确定往来账平账口径

## 问题与风险
无

## 跨期/待办
- 下期重点：在职合伙人签署

## 备注
无
"""
    out = polish_work_report_body(raw)
    assert re.search(r"^## 本期进展$", out, flags=re.M)
    assert re.search(r"^## 问题与风险$", out, flags=re.M)
    assert "**退伙协议与合伙企业治理**" in out
    assert "**财务与资金计划**" in out
    assert not re.search(r"^## 退伙协议", out, flags=re.M)
    assert not re.search(r"^## 财务与资金计划", out, flags=re.M)
    theme_lines = [
        ln.strip()
        for ln in out.splitlines()
        if "退伙协议" in ln or "财务与资金" in ln
    ]
    assert theme_lines == [
        "**退伙协议与合伙企业治理**",
        "**财务与资金计划**",
    ]


def test_polish_repairs_asymmetric_soft_theme_bold():
    """残缺 *foo** / **foo* 须规范化为对称 **foo**，且不得被当成 bullet。"""
    raw = """## 本期进展
*退伙协议与合伙企业治理**
- 非在职合伙人签字全部收集完成
**资金与账务口径*
- 确定往来账平账口径
部门周报2026-W46草稿

## 问题与风险
无

## 跨期/待办
- 下期重点：在职合伙人签署

## 备注
无
"""
    out = polish_work_report_body(raw)
    assert "**退伙协议与合伙企业治理**" in out
    assert "**资金与账务口径**" in out
    theme_lines = [ln.strip() for ln in out.splitlines() if "退伙协议" in ln or "资金与账务" in ln]
    assert theme_lines == [
        "**退伙协议与合伙企业治理**",
        "**资金与账务口径**",
    ]
    assert "部门周报2026-W46草稿" not in out
    assert "W46" not in out


def test_sanitize_display_title_scrubs_iso_week_draft_dirt():
    """展示标题禁 W46 / 部门周报2026-W46草稿；回落中文周期默认标题。"""
    from backend.services.work_report_orchestrator import sanitize_display_title

    assert sanitize_display_title(
        "部门周报2026-W46草稿",
        "dept_weekly",
        "2026-W46",
        department_id="财务部",
    ) == "财务部周报 · 2026年11月第2周"
    assert sanitize_display_title(
        "W46周报",
        "personal_weekly",
        "2026-W46",
    ) == "个人周报 · 2026年11月第2周"
    assert sanitize_display_title(
        "财务部周报 · 2026年11月第2周",
        "dept_weekly",
        "2026-W46",
        department_id="财务部",
    ) == "财务部周报 · 2026年11月第2周"


def test_rebuild_dept_weekly_open_cross_checklist_from_member_materials():
    """润色/继续改前：重建跨期清单须带来源成员，且不改写已有部门周报草稿。"""
    tid = _tid()
    period = "2026-W50"
    lead_weekly = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period=period,
        title="负责人周报",
        body_md=compose_canonical_body_md(
            progress="推进专项口径",
            risk="无",
            cross="下周重点：管理层专项汇报",
            notes="无",
        ),
        department_id=DEPT,
    )
    finalize(tid, OWNER, lead_weekly["report_id"])
    member = save_draft(
        tid,
        OTHER,
        report_kind="personal_weekly",
        period=period,
        title="成员周报",
        body_md=compose_canonical_body_md(
            progress="同步专项材料",
            risk="无",
            cross="- 跟进税务回函\n- 应付对账差异闭环",
            notes="无",
        ),
        department_id=DEPT,
    )
    finalize(tid, OTHER, member["report_id"])
    existing = save_draft(
        tid,
        OWNER,
        report_kind="dept_weekly",
        period=period,
        title="财务部周报脏稿",
        body_md=compose_canonical_body_md(
            progress="- 旧进展",
            risk="无",
            cross="- 税务回函（负责人：待业务确认）",
            notes="补充说明：未提供异常项，保持原表述。",
        ),
        department_id=DEPT,
    )
    before_body = str(existing.get("body_md") or "")
    before_id = str(existing.get("report_id") or "")

    out = rebuild_dept_weekly_open_cross_checklist(
        tid, OWNER, period=period, department_id=DEPT
    )
    checklist = out.get("open_cross_checklist") or []
    assert checklist, "须返回跨期硬清单"
    tax_rows = [
        r
        for r in checklist
        if isinstance(r, dict) and "税务回函" in str(r.get("item") or "")
    ]
    assert tax_rows, "须含税务回函"
    assert str(tax_rows[0].get("username") or "").strip() == OTHER
    assert str(tax_rows[0].get("display") or "").strip()
    # 重建不得改写已有部门周报草稿
    after = get_report(tid, before_id)
    assert after is not None
    assert str(after.get("body_md") or "") == before_body


def test_synthesize_dept_weekly_open_cross_checklist_includes_member_items():
    """部门周报跨期清单须含成员未结（税务回函/应付对账），不得只剩 lead。"""
    tid = _tid()
    period = "2026-W49"
    lead_weekly = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period=period,
        title="负责人周报",
        body_md=compose_canonical_body_md(
            progress="推进海南跨境资金专项口径对齐",
            risk="无",
            cross="下周重点：管理层专项汇报",
            notes="无",
        ),
        department_id=DEPT,
    )
    finalize(tid, OWNER, lead_weekly["report_id"])
    member = save_draft(
        tid,
        OTHER,
        report_kind="personal_weekly",
        period=period,
        title="成员周报",
        body_md=compose_canonical_body_md(
            progress="同步海南跨境资金专项材料",
            risk="无",
            cross="- 跟进税务回函\n- 应付对账差异闭环",
            notes="无",
        ),
        department_id=DEPT,
    )
    finalize(tid, OTHER, member["report_id"])

    out = synthesize_dept_weekly_from_members(tid, OWNER, period=period, department_id=DEPT)
    checklist = out.get("open_cross_checklist") or []
    assert checklist, "须返回跨期硬清单"
    blob_parts: list[str] = []
    for row in checklist:
        assert isinstance(row, dict), "open_cross_checklist 条目须为 {item,username,display}"
        blob_parts.append(str(row.get("item") or ""))
        # 跨期条须带来源成员 username/display
        assert str(row.get("username") or "").strip()
        assert str(row.get("display") or "").strip()
        if "税务回函" in str(row.get("item") or "") or "应付对账" in str(
            row.get("item") or ""
        ):
            assert str(row.get("username") or "").strip() == OTHER
    blob = "\n".join(blob_parts)
    assert "税务回函" in blob
    assert "应付对账" in blob
    body = out["report"].get("body_md") or ""
    # 落库稿 deterministic 亦应保留成员跨期事实（非仅 lead 三条）
    assert "税务回函" in body
    assert "应付对账" in body
    assert "海南跨境资金专项" in body


def test_filter_basic_finance_ops_does_not_write_meta_into_notes():
    """过滤基础事项的对照说明不得写入备注正文。"""
    before = """## 本期进展
- 完成银行收付与日常凭证录入
- 推进海南跨境资金专项口径对齐

## 问题与风险
无

## 跨期/待办
- 下周重点：专项汇报材料

## 备注
无
"""
    out = filter_basic_finance_ops_body(before)
    assert out["removed_count"] >= 1
    after = out["after_body_md"]
    assert "过滤对照" not in after
    assert "已下沉日常基础事项" not in after
    assert "海南跨境资金专项" in after


def test_weekly_cross_rejects_intra_week_open_todos():
    """周报跨期不得以本周内仍待完成口吻写当期未结；须改下期表述。"""
    bad = compose_canonical_body_md(
        progress="完成竞品半年报汇析",
        risk="无",
        cross="- 本周四（11/13）前完成在职合伙人签署邀约",
        notes="无",
    )
    gaps = finalize_quality_gaps(
        period="2026-W46", body_md=bad, report_kind="personal_weekly"
    )
    assert any("跨期" in g and ("本周" in g or "下期" in g) for g in gaps)

    gaps_dept = finalize_quality_gaps(
        period="2026-W46", body_md=bad, report_kind="dept_weekly"
    )
    assert any("跨期" in g for g in gaps_dept)

    good = compose_canonical_body_md(
        progress="完成竞品半年报汇析",
        risk="无",
        cross="- 下期重点：下周一前完成在职合伙人签署邀约",
        notes="无",
    )
    assert (
        finalize_quality_gaps(
            period="2026-W46", body_md=good, report_kind="personal_weekly"
        )
        == []
    )
    # 日报允许「本周五前」类当期待办
    assert (
        finalize_quality_gaps(
            period="2026-11-12",
            body_md=compose_canonical_body_md(
                progress="完成对账",
                risk="无",
                cross="- 本周五前跟进税务回函",
            ),
            report_kind="personal_daily",
        )
        == []
    )


def test_kb_delete_removes_work_report_index_and_list():
    """KB 文档删除后 work_report_index 同步移除，「我的汇报」不再列出。"""
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-03",
        title="example_lead 日报 2026-11-03",
        body_md=_BODY_OK,
    )
    doc_id = str(draft.get("doc_id") or "")
    report_id = str(draft["report_id"])
    assert doc_id
    assert get_report(tid, report_id)
    assert any(x.get("report_id") == report_id for x in list_reports(tid, OWNER))

    assert kb_docs.delete_user_document(tid, OWNER, doc_id) is True
    assert get_report(tid, report_id) is None
    assert all(x.get("report_id") != report_id for x in list_reports(tid, OWNER))


def test_delete_report_removes_kb_and_index():
    """编排器 delete_report：本人可删；KB 文档 + index 一并消失。"""
    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W45",
        title="delete me weekly",
        body_md=_BODY_OK,
    )
    doc_id = str(draft.get("doc_id") or "")
    report_id = str(draft["report_id"])
    assert doc_id
    out = delete_report(tid, OWNER, report_id)
    assert out["ok"] is True
    assert out["report_id"] == report_id
    assert get_report(tid, report_id) is None
    assert all(x.get("report_id") != report_id for x in list_reports(tid, OWNER))
    assert kb_docs.get_document_owner(tid, doc_id) is None

    with pytest.raises(WorkReportError) as ei:
        delete_report(tid, OWNER, report_id)
    assert ei.value.code == "not_found"


def test_list_and_purge_hide_orphan_index_when_kb_row_gone():
    """遗留孤儿：KB 行已不在但 index 仍在时，list 不展示并可 purge。"""
    from sqlalchemy import text

    from backend.database import get_db

    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-02",
        title="orphan daily",
        body_md=_BODY_OK,
    )
    doc_id = str(draft.get("doc_id") or "")
    report_id = str(draft["report_id"])
    assert doc_id

    # 模拟旧路径：只删 KB，不走 delete_index_by_doc_id
    with get_db() as db:
        db.execute(text("DELETE FROM kb_user_document_chunks WHERE doc_id=:d"), {"d": doc_id})
        db.execute(
            text("DELETE FROM kb_user_documents WHERE tenant_id=:t AND doc_id=:d"),
            {"t": tid, "d": doc_id},
        )

    # index 仍在，但 list 应过滤孤儿
    assert get_report(tid, report_id) is not None
    assert all(x.get("report_id") != report_id for x in list_reports(tid, OWNER))

    n = purge_orphan_work_report_index(tid)
    assert n >= 1
    assert get_report(tid, report_id) is None
    assert delete_index_by_doc_id(tid, doc_id) == 0


def test_delete_report_removes_kb_even_when_doc_owner_mismatched():
    """汇报本人删除时：即便 KB owner 错配，也必须删/解绑文档，避免夹内残留。"""
    from sqlalchemy import text

    from backend.database import get_db
    from backend.services.kb_folders import list_folder_user_doc_ids
    from backend.services.work_report_folders import folder_id_for_report_kind

    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_weekly",
        period="2026-W44",
        title="owner-mismatch weekly",
        body_md=_BODY_OK,
    )
    doc_id = str(draft.get("doc_id") or "")
    report_id = str(draft["report_id"])
    assert doc_id
    folder_id = folder_id_for_report_kind(tid, OWNER, "personal_weekly")
    assert doc_id in list_folder_user_doc_ids(tid, folder_id=folder_id)

    # 模拟历史错配：index 仍属 OWNER，但 KB 行 owner 被改成他人
    with get_db() as db:
        db.execute(
            text(
                """
                UPDATE kb_user_documents
                SET owner_username=:o
                WHERE tenant_id=:t AND doc_id=:d
                """
            ),
            {"o": OTHER, "t": tid, "d": doc_id},
        )
    assert kb_docs.get_document_owner(tid, doc_id) == OTHER

    out = delete_report(tid, OWNER, report_id)
    assert out["ok"] is True
    assert get_report(tid, report_id) is None
    assert kb_docs.get_document_owner(tid, doc_id) is None
    assert doc_id not in list_folder_user_doc_ids(tid, folder_id=folder_id)


def test_purge_unindexed_work_report_kb_docs_removes_folder_orphans():
    """反向孤儿：KB 仍在汇报夹内但 index 已无 doc_id 引用 → 可列出并清理。"""
    from sqlalchemy import text

    from backend.database import get_db
    from backend.services.kb_folders import list_folder_user_doc_ids
    from backend.services.work_report_folders import folder_id_for_report_kind
    from backend.services.work_report_orchestrator import (
        list_unindexed_work_report_folder_docs,
        purge_unindexed_work_report_kb_docs,
    )

    tid = _tid()
    draft = save_draft(
        tid,
        OWNER,
        report_kind="personal_daily",
        period="2026-11-01",
        title="reverse-orphan daily",
        body_md=_BODY_OK,
    )
    doc_id = str(draft.get("doc_id") or "")
    report_id = str(draft["report_id"])
    assert doc_id
    folder_id = folder_id_for_report_kind(tid, OWNER, "personal_daily")

    # 模拟「只删 index、未删 KB」：我的汇报消失，夹内仍有同名稿
    with get_db() as db:
        db.execute(
            text("DELETE FROM work_report_index WHERE tenant_id=:t AND report_id=:r"),
            {"t": tid, "r": report_id},
        )
    assert get_report(tid, report_id) is None
    assert kb_docs.get_document_owner(tid, doc_id) == OWNER
    assert doc_id in list_folder_user_doc_ids(tid, folder_id=folder_id)

    listed = list_unindexed_work_report_folder_docs(tid, folder_ids=[folder_id])
    assert any(x.get("doc_id") == doc_id for x in listed)

    n = purge_unindexed_work_report_kb_docs(tid, folder_ids=[folder_id])
    assert n >= 1
    assert kb_docs.get_document_owner(tid, doc_id) is None
    assert doc_id not in list_folder_user_doc_ids(tid, folder_id=folder_id)


def test_purge_ephemeral_docs_in_shared_dept_period_keeps_real_owner():
    """部门周月报夹内 ephemeral 残留可硬删；真实负责人稿保留；删除同步 index。"""
    from backend.services.kb_folders import list_folder_user_doc_ids
    from backend.services.work_report_folders import stable_dept_period_folder_id
    from backend.services.work_report_orchestrator import (
        purge_ephemeral_docs_in_shared_dept_period_folders,
    )
    from backend.tests.work_report_ephemeral_cleanup import is_ephemeral_wr_username

    tid = _tid()
    dept_fid = stable_dept_period_folder_id(DEPT)
    assert is_ephemeral_wr_username(OWNER)

    eph = save_draft(
        tid,
        OWNER,
        report_kind="dept_weekly",
        period="2026-W46",
        title="ephemeral dept weekly leftover",
        body_md=_BODY_OK,
        department_id=DEPT,
    )
    eph_doc = str(eph.get("doc_id") or "")
    eph_rid = str(eph["report_id"])
    assert eph_doc
    in_folder = list_folder_user_doc_ids(tid, folder_id=dept_fid)
    assert eph_doc in in_folder
    # 白名单含夹内全部现有稿（含本 ephemeral）→ 不得误删
    n_keep = purge_ephemeral_docs_in_shared_dept_period_folders(
        tid, department_ids=[DEPT], keep_doc_ids=in_folder
    )
    assert n_keep == 0
    assert kb_docs.get_document_owner(tid, eph_doc) == OWNER
    assert get_report(tid, eph_rid) is not None

    # 仅对本 ephemeral 开删；保留夹内其它稿（含真实负责人）
    others = [d for d in in_folder if d != eph_doc]
    n = purge_ephemeral_docs_in_shared_dept_period_folders(
        tid, department_ids=[DEPT], keep_doc_ids=others
    )
    assert n >= 1
    assert kb_docs.get_document_owner(tid, eph_doc) is None
    assert get_report(tid, eph_rid) is None
    assert eph_doc not in list_folder_user_doc_ids(tid, folder_id=dept_fid)
