"""经营分析（/api/business-analysis/*）：鉴权、上传校验、解析健壮性。

fixture 全部为虚构的最小工作簿，不含真实主体/项目名称与金额。
"""
from __future__ import annotations

import io
import json
from datetime import datetime
from pathlib import Path

import jwt
import openpyxl
import pytest
from fastapi.testclient import TestClient

from backend.config import settings
from backend.main import app
from backend.routers import settings as settings_router
from backend.services import business_source_parser as parser

client = TestClient(app)

NET_PROFIT = "四、净利润（净亏损以“-”号填列）"

USERS = [
    {"username": "ba_admin", "roles": ["admin"], "department": ""},
    {"username": "ba_viewer", "roles": [], "department": settings_router.DEPARTMENT_FINANCE},
    {"username": "ba_nobody", "roles": [], "department": ""},
]


def _headers(username: str) -> dict[str, str]:
    token = jwt.encode({"sub": username}, settings.auth_secret, algorithm="HS256")
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def env(monkeypatch, tmp_path: Path) -> Path:
    monkeypatch.setattr(settings_router, "_load_settings", lambda: {"users": USERS})
    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    parser._cache.clear()
    return tmp_path


def _month_ends(year: int, last_month: int) -> list[datetime]:
    return [datetime(year, m, 28) for m in range(1, last_month + 1)]


def _workbook_bytes(*, with_funds: bool = True, cur_last_month: int = 6, drop_sheet: str | None = None) -> bytes:
    """2025 全年 + 2026 年 1~cur_last_month 月的最小数据源。"""
    months = _month_ends(2025, 12) + _month_ends(2026, cur_last_month)
    wb = openpyxl.Workbook()
    wb.remove(wb.active)

    ws = wb.create_sheet("利润表")
    ws.append(["项目", *months])
    ws.append(["一、营业收入", *[100.0] * len(months)])
    ws.append([NET_PROFIT, *[10.0] * len(months)])

    ws = wb.create_sheet("现金流量表")
    ws.append(["项目", *months])
    ws.append(["经营活动产生的现金流量净额", *[5.0] * len(months)])

    ws = wb.create_sheet("资金")
    ws.append(["日期", "归属", "", "", "余额", "", "", "融资日期", "融资余额"])
    if with_funds:
        ws.append([datetime(2026, cur_last_month, 30), "国内", None, None, 1000.0, None, None, None, None])

    ws = wb.create_sheet("流水")
    ws.append(["日期", "入账归属", "来源归属", "二级科目", "", "", "项目名称", "", "流水", "含税收入", "渠道费", "不含税收入"])
    for d in months:
        ws.append([d, "国内", "国内", "游戏", None, None, "项目A", None, 50.0, 40.0, 5.0, 35.0])

    ws = wb.create_sheet("利润构成")
    ws.append(["项目", *months])
    for name in ("净利润", "生产经营", "项目核算", "端游", "手游",
                 "不参与核算项目", "专项X", "专项Y",
                 "中后台序列", "序列甲", "序列乙",
                 "非生产经营", "其他收益甲"):
        ws.append([name, *[1.0] * len(months)])

    ws = wb.create_sheet("项目列表")
    ws.append(["编码", "名称", "分类", "归属"])
    ws.append(["P1", "项目A", "手游", "手游老IP"])
    ws.append(["P2", "项目B", "手游", "手游老IP"])

    ws = wb.create_sheet("项目核算")
    ws.append(["项目"])
    ws.append(["", "流水/收入/利润…"])
    for name in ("项目A", "项目B"):
        ws.append([name, *[3.0] * 36, *[2.0] * 24])

    if drop_sheet:
        del wb[drop_sheet]
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# 鉴权
# ---------------------------------------------------------------------------

def test_read_routes_require_login(env):
    for path in ("overview", "profit-drivers", "project-accounting"):
        assert client.get(f"/api/business-analysis/{path}").status_code == 401


def test_read_routes_forbidden_without_dashboard_permission(env):
    res = client.get("/api/business-analysis/overview", headers=_headers("ba_nobody"))
    assert res.status_code == 403


def test_upload_forbidden_for_viewer(env):
    res = client.post(
        "/api/business-analysis/upload",
        headers=_headers("ba_viewer"),
        files={"file": ("网页经营分析数据源.xlsx", _workbook_bytes(), "application/octet-stream")},
    )
    assert res.status_code == 403
    assert not (env / parser.SOURCE_FILENAME).exists()


# ---------------------------------------------------------------------------
# 数据源缺失 / 损坏：不得 500
# ---------------------------------------------------------------------------

def test_routes_ok_when_source_missing(env):
    h = _headers("ba_viewer")
    for path in ("overview", "profit-drivers", "project-accounting", "project-detail?project=项目A"):
        res = client.get(f"/api/business-analysis/{path}", headers=h)
        assert res.status_code == 200, (path, res.text)


def test_routes_ok_when_source_is_corrupt(env):
    (env / parser.SOURCE_FILENAME).write_bytes(b"not a workbook")
    res = client.get("/api/business-analysis/overview", headers=_headers("ba_viewer"))
    assert res.status_code == 200, res.text


# ---------------------------------------------------------------------------
# 上传
# ---------------------------------------------------------------------------

def _upload(name: str, content: bytes):
    return client.post(
        "/api/business-analysis/upload",
        headers=_headers("ba_admin"),
        files={"file": (name, content, "application/octet-stream")},
    )


def test_upload_rejects_legacy_xls(env):
    res = _upload("data.xls", _workbook_bytes())
    assert res.status_code == 400


def test_upload_rejects_non_workbook_and_keeps_previous_file(env):
    target = env / parser.SOURCE_FILENAME
    target.write_bytes(_workbook_bytes())
    before = target.read_bytes()

    res = _upload("data.xlsx", b"garbage")
    assert res.status_code == 400
    assert target.read_bytes() == before
    assert [p.name for p in env.iterdir()] == [parser.SOURCE_FILENAME]


def test_upload_rejects_workbook_missing_required_sheet(env):
    res = _upload("data.xlsx", _workbook_bytes(drop_sheet="利润表"))
    assert res.status_code == 400
    assert "利润表" in res.json()["detail"]
    assert list(env.iterdir()) == []


def test_upload_valid_workbook_then_overview_reads_it(env):
    res = _upload("任意名称.xlsx", _workbook_bytes())
    assert res.status_code == 200, res.text
    assert [p.name for p in env.iterdir()] == [parser.SOURCE_FILENAME]

    ov = client.get("/api/business-analysis/overview", headers=_headers("ba_viewer")).json()
    flow_card = next(c for c in ov["cards"] if c["key"] == "flow")
    profit_card = next(c for c in ov["cards"] if c["key"] == "profit")
    funds_card = next(c for c in ov["cards"] if c["key"] == "funds")
    assert flow_card["value"] == pytest.approx(round(50.0 * 6 / 10000, 2))
    assert flow_card["title"] == "流水 (本年累计)"
    assert profit_card["title"] == "利润 (本年累计)"
    assert funds_card["title"] == "资金 (当前余额)"


# ---------------------------------------------------------------------------
# 解析口径
# ---------------------------------------------------------------------------

def _src_from(tmp_path: Path, **kw) -> dict:
    p = tmp_path / "src.xlsx"
    p.write_bytes(_workbook_bytes(**kw))
    return parser.load_source(p)


def test_report_month_falls_back_to_latest_statement_month(tmp_path):
    src = _src_from(tmp_path, with_funds=False, cur_last_month=6)
    ov = parser.build_overview(src)
    assert ov["monthlyFlow"]["reportMonth"] == 6
    assert ov["monthlyFlow"]["currentYear"][5] is not None
    assert ov["monthlyFlow"]["currentYear"][6] is None


def _all_names(node: dict) -> set[str]:
    out = {node["name"]}
    for c in node.get("children") or []:
        out |= _all_names(c)
    return out


def test_treemap_group_children_come_from_profit_structure(tmp_path):
    src = _src_from(tmp_path)
    tm = parser.build_profit_drivers(src)["treemap"]

    def find(node, name):
        if node["name"] == name:
            return node
        for c in node.get("children") or []:
            hit = find(c, name)
            if hit:
                return hit
        return None

    assert [c["name"] for c in find(tm, "不参与核算项目")["children"]] == ["专项X", "专项Y"]
    assert [c["name"] for c in find(tm, "中后台序列")["children"]] == ["序列甲", "序列乙"]
    assert [c["name"] for c in find(tm, "非生产经营")["children"]] == ["其他收益甲"]
    assert {"项目A", "项目B"} <= _all_names(tm)


def test_treemap_exclude_projects_only_hides_leaves(tmp_path):
    src = _src_from(tmp_path)
    full = parser.build_profit_drivers(src)["treemap"]
    hidden = parser.build_profit_drivers(src, treemap_exclude={"项目B"})["treemap"]
    assert "项目B" in _all_names(full)
    assert "项目B" not in _all_names(hidden)
    assert hidden["size"] == full["size"]


def test_treemap_exclude_config_is_read_from_upload_dir(env):
    (env / parser.TREEMAP_CONFIG_FILENAME).write_text(
        json.dumps({"exclude_projects": ["项目B", " "]}, ensure_ascii=False), encoding="utf-8"
    )
    assert parser.load_treemap_exclude() == {"项目B"}


def test_project_detail_on_empty_source():
    payload = parser.build_project_detail(parser.empty_source(), "项目A")
    assert payload["project"] == "项目A"
    assert len(payload["accounting"]["labels"]) == 12

# ---------------------------------------------------------------------------
# 项目核算：收入同比（2026 年无上年流水，同比增减额图第一列改取收入变动额）
# ---------------------------------------------------------------------------

def _scaled_project_src(tmp_path: Path) -> dict:
    """项目A：本年收入 100万/月、上年收入 40万/月；报告期 1~6 月（元）。"""
    src = _src_from(tmp_path, cur_last_month=6)
    pa = src["project_accounting"]["项目A"]
    pa["收入"] = [1_000_000.0] * 12
    pa["上年收入"] = [400_000.0] * 12
    pa["流水"] = [2_000_000.0] * 12
    pa["利润"] = [300_000.0] * 12
    pa["上年利润"] = [100_000.0] * 12
    return src


def test_project_accounting_projects_expose_income_yoy(tmp_path):
    payload = parser.build_project_accounting(_scaled_project_src(tmp_path))
    proj = next(p for p in payload["projects"] if p["name"] == "项目A")
    # 截至报告月（6 月）累计，单位万元
    assert proj["income"] == pytest.approx(600.0)
    assert proj["incomeLastYear"] == pytest.approx(240.0)
    assert proj["incomeYoy"] == pytest.approx(360.0)
    # 旧字段保持不变
    assert proj["flowYoy"] == pytest.approx(round((2_000_000.0 * 6 - 300.0) / 10000, 2))
    assert proj["profitYoy"] == pytest.approx(round((300_000.0 - 100_000.0) * 6 / 10000, 2))


def test_income_delta_by_project_aligned_with_flow_delta(tmp_path):
    payload = parser.build_project_accounting(_scaled_project_src(tmp_path))
    inc = payload["incomeDeltaByProject"]
    assert inc["labels"] == payload["flowDeltaByProject"]["labels"]
    assert len(inc["delta"]) == len(inc["labels"])
    by_name = {p["name"]: p["incomeYoy"] for p in payload["projects"]}
    assert inc["delta"] == [by_name[n] for n in inc["labels"]]
    assert by_name["项目A"] == pytest.approx(360.0)


def test_project_accounting_reports_period_years(tmp_path):
    payload = parser.build_project_accounting(_src_from(tmp_path))
    assert payload["period"] == {"currentYear": "2026", "previousYear": "2025"}


def test_project_accounting_legacy_fields_still_present(tmp_path):
    payload = parser.build_project_accounting(_src_from(tmp_path))
    for key in ("flowDeltaByProject", "profitDeltaByProject", "projectRatios", "flowByProject", "cards"):
        assert key in payload
    assert payload["cards"][0]["incomeYoy"] is not None


def test_project_accounting_empty_source_has_income_delta_and_period():
    payload = parser.build_project_accounting(parser.empty_source())
    assert payload["incomeDeltaByProject"] == {"labels": [], "delta": []}
    assert payload["period"] == {"currentYear": "", "previousYear": ""}


def test_project_accounting_route_returns_income_delta(env):
    assert _upload("x.xlsx", _workbook_bytes()).status_code == 200
    body = client.get("/api/business-analysis/project-accounting", headers=_headers("ba_viewer")).json()
    assert "incomeDeltaByProject" in body and body["period"]["currentYear"] == "2026"
