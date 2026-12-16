"""经营分析数据源解析器。

解析「网页经营分析数据源.xlsx」（多个 sheet），聚合为各模块图表数据。
数据源唯一来源为 `{UPLOAD_DIR}/网页经营分析数据源.xlsx`（财务后台上传），不落库。
仿 competitor 的 parser/store 分层：本模块只做「读文件 + 聚合」，路由薄。
"""
from __future__ import annotations

import json
import logging
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable, Optional

import openpyxl

from backend.config import settings

logger = logging.getLogger(__name__)

SOURCE_FILENAME = "网页经营分析数据源.xlsx"
# 上传校验与解析都依赖的工作表；其余 sheet 缺失时对应模块为空
REQUIRED_SHEETS = ("利润表", "现金流量表", "资金", "流水")
MAX_SOURCE_BYTES = 50 * 1024 * 1024
# 可选的运行时展示配置（与数据源同目录、不入库）：{"exclude_projects": ["项目名", ...]}
TREEMAP_CONFIG_FILENAME = "business_analysis_treemap.json"


def source_path() -> Path:
    return Path(settings.upload_dir) / SOURCE_FILENAME


def missing_required_sheets(path: Path) -> list[str]:
    """打开工作簿并返回缺失的必需 sheet；文件不是有效 xlsx 时抛异常。"""
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        return [s for s in REQUIRED_SHEETS if s not in wb.sheetnames]
    finally:
        wb.close()


def load_treemap_exclude() -> set[str]:
    """树状图中不展示为叶子的项目名（金额仍计入所属分组）。"""
    p = Path(settings.upload_dir) / TREEMAP_CONFIG_FILENAME
    if not p.exists():
        return set()
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        names = data.get("exclude_projects") or []
        return {str(n).strip() for n in names if str(n).strip()}
    except (OSError, ValueError, AttributeError) as e:
        logger.warning("经营分析树状图配置读取失败: %s", type(e).__name__)
        return set()


# ---------------------------------------------------------------------------
# 基础解析 helper
# ---------------------------------------------------------------------------

def _to_ym(v: Any) -> Optional[str]:
    """把日期值（datetime / Excel 序列号 / str）统一为 'YYYY-MM'。"""
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.strftime("%Y-%m")
    # 部分明细账日期列是 Excel 序列号（int），不处理会被静默丢弃
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        try:
            from openpyxl.utils.datetime import from_excel

            d = from_excel(v)
            if 1900 <= d.year <= 2100:
                return d.strftime("%Y-%m")
        except Exception:
            pass
        return None
    if isinstance(v, str):
        s = v.strip()
        for fmt in ("%Y/%m/%d", "%Y-%m-%d", "%Y/%m", "%Y-%m"):
            try:
                return datetime.strptime(s, fmt).strftime("%Y-%m")
            except ValueError:
                continue
    return None


def _to_num(v: Any) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _month_series(data: dict[str, dict[str, float]], subject: str, cur: str, prev: str) -> dict:
    """从「行=科目、列=月」的数据里，取某科目的本年/上年逐月序列（1~12 月）。"""
    subject_data = data.get(subject, {})
    cur_vals, prev_vals = [], []
    for i in range(1, 13):
        m = f"{i:02d}"
        cur_vals.append(subject_data.get(f"{cur}-{m}", 0.0))
        prev_vals.append(subject_data.get(f"{prev}-{m}", 0.0))
    return {"currentYear": cur_vals, "previousYear": prev_vals}


# ---------------------------------------------------------------------------
# 各 sheet 读取
# ---------------------------------------------------------------------------

def _read_statement_sheet(ws) -> tuple[dict, list]:
    """利润表/现金流量表：行=科目、列=月末。返回 ({科目: {月: 值}}, 月份列表)。"""
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return {}, []
    months: list[str] = []
    for c in rows[0][1:]:
        ym = _to_ym(c)
        if ym and ym not in months:
            months.append(ym)
    data: dict[str, dict[str, float]] = {}
    for r in rows[1:]:
        name = str(r[0]).strip() if r[0] is not None else ""
        if not name:
            continue
        d: dict[str, float] = {}
        for m, v in zip(months, r[1:]):
            n = _to_num(v)
            if n is not None:
                d[m] = n
        data[name] = d
    return data, months


def _read_funds_sheet(ws) -> dict:
    """资金：取最新时间点的余额（按归属分组）与融资余额（列7/8）。"""
    rows = list(ws.iter_rows(min_row=2, values_only=True))
    latest: Optional[datetime] = None
    fin_latest: Optional[datetime] = None
    for r in rows:
        v = r[0]
        if isinstance(v, datetime):
            if latest is None or v > latest:
                latest = v
        v7 = r[7] if len(r) > 7 else None
        if isinstance(v7, datetime):
            if fin_latest is None or v7 > fin_latest:
                fin_latest = v7

    total = 0.0
    by_guishu: dict[str, float] = {}
    for r in rows:
        if isinstance(r[0], datetime) and latest is not None and r[0] == latest:
            guishu = str(r[1]).strip() if r[1] else "其他"
            val = _to_num(r[4]) or 0.0
            total += val
            by_guishu[guishu] = by_guishu.get(guishu, 0.0) + val

    financing = 0.0
    for r in rows:
        v7 = r[7] if len(r) > 7 else None
        if isinstance(v7, datetime) and latest is not None and v7.year == latest.year and v7.month == latest.month:
            financing += (_to_num(r[8]) or 0.0) if len(r) > 8 else 0.0

    return {
        "latest": latest.strftime("%Y-%m-%d") if latest else "",
        "total": total,
        "byGuishu": by_guishu,
        "financing": financing,
    }


def _read_flow_sheet(ws) -> list[dict]:
    """流水：逐行读取，补算 year/month。"""
    result: list[dict] = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        ym = _to_ym(r[0])
        if ym is None:
            continue
        result.append(
            {
                "month": ym,
                "入账归属": str(r[1]).strip() if r[1] else "",
                "来源归属": str(r[2]).strip() if r[2] else "",
                "二级科目": str(r[3]).strip() if r[3] else "",
                "项目名称": str(r[6]).strip() if r[6] else "",
                "流水": _to_num(r[8]) or 0.0,
                "含税收入": _to_num(r[9]) or 0.0,
                "渠道费": _to_num(r[10]) or 0.0,
                "不含税收入": _to_num(r[11]) or 0.0,
            }
        )
    return result


def _read_dim_sheet(ws) -> dict:
    """项目列表/部门列表：第一列编码、第二列名称、第三列分类/性质。返回 {名称: 分类}。"""
    result: dict[str, str] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        name = str(r[1]).strip() if len(r) > 1 and r[1] else ""
        cls = str(r[2]).strip() if len(r) > 2 and r[2] else ""
        if name:
            result[name] = cls
    return result


def _read_kpi_sheet(ws) -> dict:
    """KPI：项目名 → {流水A, 流水B}。"""
    result: dict[str, dict[str, float]] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        name = str(r[0]).strip() if r[0] else ""
        if not name:
            continue
        result[name] = {
            "流水A": (_to_num(r[1]) or 0.0) if len(r) > 1 else 0.0,
            "流水B": (_to_num(r[2]) or 0.0) if len(r) > 2 else 0.0,
        }
    return result


def _read_subject_sheet(ws) -> dict:
    """科目列表：科目名称 → 损益分类（第 9 列「分类」）。"""
    result: dict[str, str] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        name = str(r[1]).strip() if len(r) > 1 and r[1] else ""
        cls = str(r[9]).strip() if len(r) > 9 and r[9] else ""
        if name:
            result[name] = cls
    return result


def _read_subject_code_sheet(ws) -> dict:
    """科目列表：科目编码 → 名称/全名/二级科目/分类/费用性质（明细账按编码对应）。"""
    result: dict[str, dict] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        code = str(r[0]).strip() if r[0] else ""
        if not code:
            continue
        result[code] = {
            "名称": str(r[1]).strip() if len(r) > 1 and r[1] else "",
            "全名": str(r[2]).strip() if len(r) > 2 and r[2] else "",
            "二级科目": str(r[4]).strip() if len(r) > 4 and r[4] else "",
            "分类": str(r[9]).strip() if len(r) > 9 and r[9] else "",
            "费用性质": str(r[11]).strip() if len(r) > 11 and r[11] else "",
        }
    return result


def _read_subject_nature_sheet(ws) -> dict:
    """科目列表：科目名称 → 费用性质（第 11 列：固定支出/变动支出）。"""
    result: dict[str, str] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        name = str(r[1]).strip() if len(r) > 1 and r[1] else ""
        nature = str(r[11]).strip() if len(r) > 11 and r[11] else ""
        if name:
            result[name] = nature
    return result


def _read_subject_l2_sheet(ws) -> dict:
    """科目列表：科目名称 → 二级科目（第 4 列）。"""
    result: dict[str, str] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        name = str(r[1]).strip() if len(r) > 1 and r[1] else ""
        l2 = str(r[4]).strip() if len(r) > 4 and r[4] else ""
        if name:
            result[name] = l2
    return result


def _read_project_guishu_sheet(ws) -> dict:
    """项目列表：项目名称 → 归属（第 4 列）。"""
    result: dict[str, str] = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        name = str(r[1]).strip() if len(r) > 1 and r[1] else ""
        g = str(r[3]).strip() if len(r) > 3 and r[3] else ""
        if name:
            result[name] = g
    return result


def _read_project_accounting_sheet(ws) -> dict:
    """项目核算 sheet：{项目名: {流水[12], 收入[12], 利润[12], 上年收入[12], 上年利润[12]}}。

    列结构：项目名 + 2026年每月(流水/收入/利润, 3列×12) + 2025年每月(收入/利润, 2列×12)。
    """
    result: dict[str, dict] = {}
    for r in ws.iter_rows(min_row=3, values_only=True):
        name = str(r[0]).strip() if r[0] else ""
        if not name:
            continue
        flow = [(_to_num(r[1 + m * 3]) or 0.0) for m in range(12)]
        income = [(_to_num(r[2 + m * 3]) or 0.0) for m in range(12)]
        profit = [(_to_num(r[3 + m * 3]) or 0.0) for m in range(12)]
        prev_income = [(_to_num(r[37 + m * 2]) or 0.0) for m in range(12)]
        prev_profit = [(_to_num(r[38 + m * 2]) or 0.0) for m in range(12)]
        result[name] = {
            "流水": flow, "收入": income, "利润": profit,
            "上年收入": prev_income, "上年利润": prev_profit,
        }
    return result


def _read_headcount_sheet(ws) -> list[dict]:
    """人员：部门/项目/日期/人数。"""
    result: list[dict] = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        dept = str(r[0]).strip() if r[0] else ""
        proj = str(r[1]).strip() if r[1] else ""
        ym = _to_ym(r[2]) if len(r) > 2 else None
        val = _to_num(r[3]) if len(r) > 3 else 0.0
        if ym:
            result.append({"部门": dept, "项目": proj, "日期": ym, "人数": val or 0.0})
    return result


def _read_ledger_sheet(ws) -> list[dict]:
    """明细账：科目名称/项目名称/部门名称/报表金额（流式，不设行数上限）。"""
    result: list[dict] = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        code = str(r[8]).strip() if len(r) > 8 and r[8] else ""
        subj = str(r[9]).strip() if len(r) > 9 and r[9] else ""
        proj = str(r[11]).strip() if len(r) > 11 and r[11] else ""
        dept = str(r[13]).strip() if len(r) > 13 and r[13] else ""
        ym = _to_ym(r[3]) if len(r) > 3 else None
        amt = _to_num(r[25]) if len(r) > 25 else 0.0
        result.append({"科目编码": code, "科目": subj, "项目": proj, "部门": dept, "月": ym, "金额": amt or 0.0})
    return result


# ---------------------------------------------------------------------------
# 加载与缓存
# ---------------------------------------------------------------------------

_cache: dict[str, tuple[int, int, dict]] = {}
# 串行化首次解析，避免并发请求同时整本读取明细账
_cache_lock = threading.Lock()


def empty_source() -> dict:
    return {
        "months": [], "current_year": "", "previous_year": "",
        "income": {}, "cashflow": {}, "funds": {}, "flow": [],
        "project_dim": {}, "dept_dim": {}, "subject_dim": {}, "subject_code": {},
        "subject_nature": {}, "subject_l2": {}, "project_accounting": {}, "project_guishu": {},
        "kpi": {}, "profit_structure": {}, "headcount": [], "ledger": [],
    }


def load_source(path: Optional[Path] = None) -> dict:
    """读取全部所需 sheet，返回中间数据源 dict；文件缺失或无法解析时返回空数据源。"""
    p = Path(path) if path else source_path()
    if not p.exists():
        logger.warning("经营分析数据源不存在: %s", p.name)
        return empty_source()

    try:
        wb = openpyxl.load_workbook(p, read_only=True, data_only=True)
    except Exception as e:
        logger.warning("经营分析数据源无法打开: %s", type(e).__name__)
        return empty_source()
    try:
        def sheet(name: str):
            return wb[name] if name in wb.sheetnames else None

        missing = [s for s in REQUIRED_SHEETS if sheet(s) is None]
        if missing:
            logger.warning("经营分析数据源缺少工作表: %s", "、".join(missing))
        ws_income = sheet("利润表")
        ws_cashflow = sheet("现金流量表")
        ws_funds = sheet("资金")
        ws_flow = sheet("流水")
        ws_project = sheet("项目列表")
        ws_dept = sheet("部门列表")
        ws_subject = sheet("科目列表")
        ws_pa = sheet("项目核算")
        ws_kpi = sheet("KPI")
        ws_ps = sheet("利润构成")
        ws_head = sheet("人员")
        ws_ledger = sheet("明细账")

        income, months = _read_statement_sheet(ws_income) if ws_income else ({}, [])
        cashflow, _ = _read_statement_sheet(ws_cashflow) if ws_cashflow else ({}, [])
        funds = _read_funds_sheet(ws_funds) if ws_funds else {}
        flow = _read_flow_sheet(ws_flow) if ws_flow else []
        project_dim = _read_dim_sheet(ws_project) if ws_project else {}
        dept_dim = _read_dim_sheet(ws_dept) if ws_dept else {}
        subject_dim = _read_subject_sheet(ws_subject) if ws_subject else {}
        subject_code = _read_subject_code_sheet(ws_subject) if ws_subject else {}
        subject_nature = _read_subject_nature_sheet(ws_subject) if ws_subject else {}
        subject_l2 = _read_subject_l2_sheet(ws_subject) if ws_subject else {}
        project_accounting = _read_project_accounting_sheet(ws_pa) if ws_pa else {}
        project_guishu = _read_project_guishu_sheet(ws_project) if ws_project else {}
        kpi = _read_kpi_sheet(ws_kpi) if ws_kpi else {}
        profit_structure, _ = _read_statement_sheet(ws_ps) if ws_ps else ({}, [])
        headcount = _read_headcount_sheet(ws_head) if ws_head else []
        ledger = _read_ledger_sheet(ws_ledger) if ws_ledger else []
    except Exception as e:
        logger.warning("经营分析数据源解析失败: %s", type(e).__name__)
        return empty_source()
    finally:
        wb.close()

    # 确定本年/上年：取所有月份最大年份
    cur_year = prev_year = ""
    if months:
        years = sorted({m[:4] for m in months})
        cur_year = years[-1]
        prev_year = years[-2] if len(years) >= 2 else ""

    return {
        "months": months,
        "current_year": cur_year,
        "previous_year": prev_year,
        "income": income,
        "cashflow": cashflow,
        "funds": funds,
        "flow": flow,
        "project_dim": project_dim,
        "dept_dim": dept_dim,
        "subject_dim": subject_dim,
        "subject_code": subject_code,
        "subject_nature": subject_nature,
        "subject_l2": subject_l2,
        "project_accounting": project_accounting,
        "project_guishu": project_guishu,
        "kpi": kpi,
        "profit_structure": profit_structure,
        "headcount": headcount,
        "ledger": ledger,
    }


def load_source_cached(path: Optional[Path] = None) -> dict:
    p = Path(path) if path else source_path()
    try:
        st = p.stat()
    except FileNotFoundError:
        logger.warning("经营分析数据源不存在: %s", p.name)
        return empty_source()
    key = str(p)
    with _cache_lock:
        cached = _cache.get(key)
        if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
            return cached[2]
        src = load_source(p)
        _cache[key] = (st.st_mtime_ns, st.st_size, src)
        return src


def invalidate(path: Optional[Path] = None) -> None:
    p = Path(path) if path else source_path()
    with _cache_lock:
        _cache.pop(str(p), None)


# ---------------------------------------------------------------------------
# 聚合
# ---------------------------------------------------------------------------

def _year_total(series: dict, year: str) -> float:
    """某年 1~12 月序列求和。"""
    return sum(v for k, v in series.items() if k.startswith(year)) if series else 0.0


def _year_total_until(series: dict, year: str, month: int) -> float:
    """某年 1~month 月序列求和。"""
    total = 0.0
    for k, v in series.items():
        if k.startswith(year) and len(k) >= 7:
            try:
                if int(k[5:7]) <= month:
                    total += v
            except ValueError:
                pass
    return total


def _report_month(src: dict) -> int:
    """报告期月份：优先取资金最新时点；无资金数据时取本年报表最新月份。"""
    latest = (src.get("funds") or {}).get("latest") or ""
    try:
        return int(latest.split("-")[1])
    except (ValueError, IndexError):
        pass
    cur = src.get("current_year", "")
    cur_months = [m for m in src.get("months", []) if cur and m.startswith(cur)]
    if cur_months:
        return int(max(cur_months)[5:7])
    return 12


# 数据源原值单位为「元」，网页统一以「万元」展示
_WAN = 10000


def _w(v: float) -> float:
    """元 → 万元，保留两位小数。"""
    return round(v / _WAN, 2)


def build_overview(src: dict) -> dict:
    """模块 1 经营总览。"""
    cur = src.get("current_year", "")
    prev = src.get("previous_year", "")
    income = src.get("income", {})
    cashflow = src.get("cashflow", {})
    funds = src.get("funds", {})
    flow = src.get("flow", [])

    report_month = _report_month(src)

    # 三卡片（元 → 万元）
    flow_total = _w(sum(row["流水"] for row in flow if row["month"].startswith(cur)))
    flow_last_year = _w(sum(row["流水"] for row in flow if row["month"].startswith(prev)))
    profit_total = _w(_year_total_until(income.get("四、净利润（净亏损以“-”号填列）", {}), cur, report_month))
    profit_last_year = _w(_year_total_until(income.get("四、净利润（净亏损以“-”号填列）", {}), prev, report_month))

    funds_total = _w(funds.get("total", 0.0))
    funds_overseas = _w(funds.get("byGuishu", {}).get("香港", 0.0))
    funds_financing = _w(funds.get("financing", 0.0))
    overseas_ratio = round(funds_overseas / funds_total * 100, 2) if funds_total else 0.0
    financing_ratio = round(funds_financing / funds_total * 100, 2) if funds_total else 0.0

    kpi_total = _w(sum(item["流水B"] for item in src.get("kpi", {}).values()))
    kpi_rate = round(flow_total / kpi_total * 100, 2) if kpi_total else None

    flow_yoy = round(flow_total - flow_last_year, 2)
    profit_yoy = round(profit_total - profit_last_year, 2)
    flow_yoy_rate = round(flow_yoy / flow_last_year * 100, 1) if flow_last_year else None
    profit_yoy_rate = round(profit_yoy / profit_last_year * 100, 1) if profit_last_year else None

    cards = [
        {"key": "flow", "title": "流水 (本年累计)", "value": flow_total, "lastYear": flow_last_year, "yoy": flow_yoy, "yoyRate": flow_yoy_rate, "kpi": kpi_total, "kpiRate": kpi_rate},
        {"key": "profit", "title": "利润 (本年累计)", "value": profit_total, "lastYear": profit_last_year, "yoy": profit_yoy, "yoyRate": profit_yoy_rate},
        {"key": "funds", "title": "资金 (当前余额)", "value": funds_total, "asOf": funds.get("latest", ""), "overseas": funds_overseas, "overseasRatio": overseas_ratio, "financing": funds_financing, "financingRatio": financing_ratio},
    ]

    # 三个月度同比图（元 → 万元）
    flow_by_month: dict[str, float] = {}
    for row in flow:
        flow_by_month[row["month"]] = flow_by_month.get(row["month"], 0.0) + row["流水"]

    def monthly_flow(year: str) -> list[float]:
        return [_w(flow_by_month.get(f"{year}-{i:02d}", 0.0)) for i in range(1, 13)]

    profit_series = _month_series(income, "四、净利润（净亏损以“-”号填列）", cur, prev)
    cash_series = _month_series(cashflow, "经营活动产生的现金流量净额", cur, prev)

    # 图表固定展示 12 个月；本年报告月之后留空（None/null），去年同期完整展示
    month_labels = [f"{i}月" for i in range(1, 13)]

    def current_year_series(values: list[float]) -> list[float | None]:
        return [v if i < report_month else None for i, v in enumerate(values)]

    return {
        "period": {"currentYear": cur, "previousYear": prev, "latestMonth": max(src.get("months", []) or [""]), "reportDate": funds.get("latest", "")},
        "cards": cards,
        "monthlyFlow": {"labels": month_labels, "reportMonth": report_month, "currentYear": current_year_series(monthly_flow(cur)), "previousYear": monthly_flow(prev)},
        "monthlyProfit": {"labels": month_labels, "reportMonth": report_month, "currentYear": current_year_series([_w(x) for x in profit_series["currentYear"]]), "previousYear": [_w(x) for x in profit_series["previousYear"]]},
        "monthlyOperatingCashflow": {"labels": month_labels, "reportMonth": report_month, "currentYear": current_year_series([_w(x) for x in cash_series["currentYear"]]), "previousYear": [_w(x) for x in cash_series["previousYear"]]},
    }


# 「利润构成」sheet 中的层级结构行；分组下的明细行按 sheet 顺序紧随其分组行之后
_PS_STRUCTURE_ROWS = frozenset({
    "净利润", "生产经营", "项目核算", "端游", "手游", "端游老IP", "老IP", "新项目", "自研项目",
    "不参与核算项目", "中后台序列", "非生产经营",
})


def build_profit_drivers(src: dict, treemap_exclude: Iterable[str] = ()) -> dict:
    """模块 2 利润驱动因素（瀑布图 + 树状图）。

    瀑布图：流水/渠道费/收入 来自流水 sheet（放在最前），成本/费用/损益/税费 来自利润表。
    treemap_exclude：不作为树状图叶子展示的项目名（金额仍计入所属分组）。
    """
    cur = src.get("current_year", "")
    prev = src.get("previous_year", "")
    income = src.get("income", {})
    flow = src.get("flow", [])
    report_month = _report_month(src)

    def yt(subject: str) -> float:
        return _year_total_until(income.get(subject, {}), cur, report_month)

    def yt_prev(subject: str) -> float:
        return _year_total_until(income.get(subject, {}), prev, report_month)

    flow_total = sum(r["流水"] for r in flow if r["month"].startswith(cur))
    channel_fee = sum(r["渠道费"] for r in flow if r["month"].startswith(cur))
    income_val = yt("一、营业收入")

    flow_total_prev = sum(r["流水"] for r in flow if r["month"].startswith(prev))
    channel_fee_prev = sum(r["渠道费"] for r in flow if r["month"].startswith(prev))
    income_val_prev = yt_prev("一、营业收入")

    cost = yt("减:营业成本")
    cost_prev = yt_prev("减:营业成本")
    tax_surcharge = yt("税金及附加")
    tax_surcharge_prev = yt_prev("税金及附加")
    sales = yt("销售费用")
    sales_prev = yt_prev("销售费用")
    admin = yt("管理费用")
    admin_prev = yt_prev("管理费用")
    rd = yt("研发费用")
    rd_prev = yt_prev("研发费用")
    finance = yt("财务费用")
    finance_prev = yt_prev("财务费用")
    other = (
        yt("加：其他收益")
        + yt("投资收益(损失以“-”号填列)")
        + yt("公允价值变动收益(损失以“-”号填列)")
        + yt("资产处置收益（损失以“-”号填列）")
        - yt("信用减值损失（损失以“-”号填列）")
        - yt("资产减值损失")
        + yt("加：营业外收入")
        - yt("减：营业外支出")
    )
    other_prev = (
        yt_prev("加：其他收益")
        + yt_prev("投资收益(损失以“-”号填列)")
        + yt_prev("公允价值变动收益(损失以“-”号填列)")
        + yt_prev("资产处置收益（损失以“-”号填列）")
        - yt_prev("信用减值损失（损失以“-”号填列）")
        - yt_prev("资产减值损失")
        + yt_prev("加：营业外收入")
        - yt_prev("减：营业外支出")
    )
    income_tax = yt("减：所得税费用")
    income_tax_prev = yt_prev("减：所得税费用")
    net_profit = yt("四、净利润（净亏损以“-”号填列）")
    net_profit_prev = yt_prev("四、净利润（净亏损以“-”号填列）")

    tax = tax_surcharge + income_tax
    tax_prev = tax_surcharge_prev + income_tax_prev

    income_base = income_val if income_val else 0.0
    flow_base = flow_total if flow_total else 0.0
    income_base_prev = income_val_prev if income_val_prev else 0.0
    flow_base_prev = flow_total_prev if flow_total_prev else 0.0

    def pct_of_income(v):
        return round(abs(v) / income_base * 100, 1) if income_base else None

    def pct_of_flow(v):
        return round(abs(v) / flow_base * 100, 1) if flow_base else None

    def pct_of_income_prev(v):
        return round(abs(v) / income_base_prev * 100, 1) if income_base_prev else None

    def pct_of_flow_prev(v):
        return round(abs(v) / flow_base_prev * 100, 1) if flow_base_prev else None

    items = [
        {"key": "flow", "label": "流水", "value": _w(flow_total), "lastYear": _w(flow_total_prev), "displayValue": _w(flow_total), "displayLastYear": _w(flow_total_prev), "pct": None, "pctLastYear": None, "kind": "start"},
        {"key": "channelFee", "label": "渠道费", "value": _w(-channel_fee), "lastYear": _w(-channel_fee_prev), "displayValue": _w(channel_fee), "displayLastYear": _w(channel_fee_prev), "pct": pct_of_flow(channel_fee), "pctLastYear": pct_of_flow_prev(channel_fee_prev), "kind": "delta"},
        {"key": "income", "label": "收入", "value": _w(income_val), "lastYear": _w(income_val_prev), "displayValue": _w(income_val), "displayLastYear": _w(income_val_prev), "pct": None, "pctLastYear": None, "kind": "subtotal"},
        {"key": "cost", "label": "营业成本", "value": _w(-cost), "lastYear": _w(-cost_prev), "displayValue": _w(cost), "displayLastYear": _w(cost_prev), "pct": pct_of_income(cost), "pctLastYear": pct_of_income_prev(cost_prev), "kind": "delta"},
        {"key": "salesExpense", "label": "销售费用", "value": _w(-sales), "lastYear": _w(-sales_prev), "displayValue": _w(sales), "displayLastYear": _w(sales_prev), "pct": pct_of_income(sales), "pctLastYear": pct_of_income_prev(sales_prev), "kind": "delta"},
        {"key": "adminExpense", "label": "管理费用", "value": _w(-admin), "lastYear": _w(-admin_prev), "displayValue": _w(admin), "displayLastYear": _w(admin_prev), "pct": pct_of_income(admin), "pctLastYear": pct_of_income_prev(admin_prev), "kind": "delta"},
        {"key": "rdExpense", "label": "研发费用", "value": _w(-rd), "lastYear": _w(-rd_prev), "displayValue": _w(rd), "displayLastYear": _w(rd_prev), "pct": pct_of_income(rd), "pctLastYear": pct_of_income_prev(rd_prev), "kind": "delta"},
        {"key": "financeExpense", "label": "财务费用", "value": _w(-finance), "lastYear": _w(-finance_prev), "displayValue": _w(finance), "displayLastYear": _w(finance_prev), "pct": pct_of_income(finance), "pctLastYear": pct_of_income_prev(finance_prev), "kind": "delta"},
        {"key": "otherPL", "label": "其他损益", "value": _w(other), "lastYear": _w(other_prev), "displayValue": _w(other), "displayLastYear": _w(other_prev), "pct": pct_of_income(other), "pctLastYear": pct_of_income_prev(other_prev), "kind": "delta"},
        {"key": "tax", "label": "税费", "value": _w(-tax), "lastYear": _w(-tax_prev), "displayValue": _w(tax), "displayLastYear": _w(tax_prev), "pct": pct_of_income(tax), "pctLastYear": pct_of_income_prev(tax_prev), "kind": "delta"},
        {"key": "netProfit", "label": "净利润", "value": _w(net_profit), "lastYear": _w(net_profit_prev), "displayValue": _w(net_profit), "displayLastYear": _w(net_profit_prev), "pct": pct_of_income(net_profit), "pctLastYear": pct_of_income_prev(net_profit_prev), "kind": "total"},
    ]

    # 树状图：父级取「利润构成」；端游老IP/手游 的具体项目取「项目核算」+「项目列表」归属
    ps = src.get("profit_structure", {})
    pa = src.get("project_accounting", {})
    guishu_map = src.get("project_guishu", {})

    def node(name: str) -> float:
        return _w(_year_total(ps.get(name, {}), cur))

    def proj_profit(name: str) -> float:
        """某项目的本年利润（元，来自项目核算 sheet，截至报告期）。"""
        return sum(pa.get(name, {}).get("利润", [])[:report_month])

    excluded = set(treemap_exclude)

    def guishu_projects(guishu: str) -> list[str]:
        return [n for n, g in guishu_map.items() if g == guishu and n in pa]

    def guishu_total(guishu: str) -> float:
        return sum(proj_profit(n) for n in guishu_projects(guishu))

    def project_leaves(guishu: str, limit: int | None = None) -> list[dict]:
        """某归属下的项目叶子（按利润绝对值降序），金额来自项目核算 sheet。"""
        names = [n for n in guishu_projects(guishu) if n not in excluded]
        names.sort(key=lambda n: -abs(proj_profit(n)))
        if limit:
            names = names[:limit]
        return [{"name": n, "size": _w(proj_profit(n))} for n in names]

    def group_leaves(group: str) -> list[dict]:
        """「利润构成」中某分组行之后、下一个结构行之前的明细行（名称取自数据源，代码不写死）。"""
        names = list(ps.keys())
        if group not in names:
            return []
        out = []
        for n in names[names.index(group) + 1:]:
            if n in _PS_STRUCTURE_ROWS:
                break
            out.append({"name": n, "size": node(n)})
        return out

    treemap = {
        "name": "净利润", "size": node("净利润"),
        "children": [
            {"name": "生产经营", "size": node("生产经营"), "children": [
                {"name": "项目核算", "size": node("项目核算"), "children": [
                    {"name": "端游", "size": node("端游"), "children": [
                        {"name": "端游老IP", "size": node("端游老IP") or _w(guishu_total("端游老IP")), "children": project_leaves("端游老IP")},
                    ]},
                    {"name": "手游", "size": node("手游"), "children": [
                        {"name": "手游老IP", "size": node("老IP") or _w(guishu_total("手游老IP")), "children": project_leaves("手游老IP")},
                        {"name": "手游新项目", "size": node("新项目") or _w(guishu_total("手游新项目")), "children": project_leaves("手游新项目", limit=6)},
                        {"name": "自研项目", "size": node("自研项目") or _w(guishu_total("自研项目")), "children": project_leaves("自研项目")},
                    ]},
                ]},
                {"name": "不参与核算项目", "size": node("不参与核算项目"), "children": group_leaves("不参与核算项目")},
                {"name": "中后台序列", "size": node("中后台序列"), "children": group_leaves("中后台序列")},
            ]},
            {"name": "非生产经营", "size": node("非生产经营"), "children": group_leaves("非生产经营")},
        ],
    }

    # 兜底：利润构成里取不到值的父节点（如整段已删），用子级加总
    def _fill_sizes(n: dict) -> float:
        children = n.get("children") or []
        child_sum = sum(_fill_sizes(c) for c in children)
        if not n.get("size"):
            n["size"] = round(child_sum, 2)
        return n["size"]

    _fill_sizes(treemap)

    return {"waterfall": {"items": items}, "treemap": treemap}


def build_project_accounting(src: dict) -> dict:
    """模块 3 项目核算：从「项目核算」sheet 取数。"""
    pa = src.get("project_accounting", {})
    project_dim = src.get("project_dim", {})
    project_guishu = src.get("project_guishu", {})
    kpi = src.get("kpi", {})

    SUMMARY = {"端游小计", "手游小计", "国内", "海外", "合计"}

    # 本年累计只取 1~报告月
    report_month = _report_month(src)

    def _period(months: list[float]) -> float:
        """截至报告期的累计（项目核算 sheet 里 10~12 月也填了数，不能直接全年求和）。"""
        return sum((months or [])[:report_month])

    # 去年同期分项目流水：从「流水」sheet 按上年、同报告月区间汇总；无上年数据时全为 0
    prev_year = src.get("previous_year", "")
    prev_flow_by_project: dict[str, float] = {}
    if prev_year:
        for fr in src.get("flow", []):
            if not fr["month"].startswith(prev_year):
                continue
            try:
                m = int(fr["month"].split("-")[1])
            except (ValueError, IndexError):
                continue
            if m > report_month:
                continue
            name = fr["项目名称"]
            prev_flow_by_project[name] = prev_flow_by_project.get(name, 0.0) + fr["流水"]

    # 各项目（排除汇总行）
    projects = []
    for name, d in pa.items():
        if name in SUMMARY:
            continue
        flow_total = _period(d["流水"])
        profit_total = _period(d["利润"])
        profit_prev_period = _period(d["上年利润"])  # 去年同期，供同比
        profit_prev = sum(d["上年利润"])  # 去年全年，供 3.4「去年全年」
        income_total = _period(d.get("收入", []))
        income_prev_period = _period(d.get("上年收入", []))  # 去年同期收入，供「收入同比增减额」
        kpi_b = kpi.get(name, {}).get("流水B", 0.0)
        kpi_rate = round(flow_total / kpi_b * 100, 2) if kpi_b else None
        flow_prev = prev_flow_by_project.get(name, 0.0)
        # 月度数据：取项目核算 sheet 的 12 个月原始值（报告月之后为 None）
        raw_flow = d.get("流水", [])
        raw_profit = d.get("利润", [])
        monthly_flow = [(_w(raw_flow[i]) if i < len(raw_flow) else None) for i in range(12)]
        monthly_profit = [(_w(raw_profit[i]) if i < len(raw_profit) else None) for i in range(12)]
        # 报告月之后的 11-12 月置 None（与前端 1.2 一致）
        for i in range(report_month, 12):
            monthly_flow[i] = None
            monthly_profit[i] = None
        projects.append({
            "name": name, "category": project_dim.get(name, ""), "guishu": project_guishu.get(name, ""),
            "flow": _w(flow_total), "flowLastYear": _w(flow_prev),
            "flowYoy": _w(flow_total - flow_prev),
            "income": _w(income_total), "incomeLastYear": _w(income_prev_period),
            "incomeYoy": _w(income_total - income_prev_period),
            "cost": 0.0, "other": 0.0,
            "profit": _w(profit_total), "profitLastYear": _w(profit_prev),
            "profitYoy": _w(profit_total - profit_prev_period),
            "kpiRate": kpi_rate,
            "monthlyFlow": monthly_flow,
            "monthlyProfit": monthly_profit,
        })
    projects.sort(key=lambda p: (p["category"] != "端游", p["category"] != "手游", -p["flow"]))

    # 三卡片：端游小计、手游小计、合计
    def _card(row_name, title):
        d = pa.get(row_name, {})
        f = _period(d.get("流水", []))
        inc = _period(d.get("收入", []))
        inc_prev = _period(d.get("上年收入", []))
        pf = _period(d.get("利润", []))
        pf_prev = _period(d.get("上年利润", []))
        pf_yoy = pf - pf_prev
        pf_yoy_rate = round(pf_yoy / pf_prev * 100, 2) if pf_prev else None
        inc_yoy = inc - inc_prev
        inc_yoy_rate = round(inc_yoy / inc_prev * 100, 2) if inc_prev else None
        if title == "全项目":
            subset = projects
        else:
            subset = [p for p in projects if p["category"] == title]
        # 达成率用「流水-B」（与总览卡片、3.5 项目达成率一致）；f 为元，故目标也保持元
        kpi_target = sum(kpi.get(p["name"], {}).get("流水B", 0.0) for p in subset)
        kpi_rate = round(f / kpi_target * 100, 2) if kpi_target else None
        flow_prev = sum(prev_flow_by_project.get(p["name"], 0.0) for p in subset)
        flow_yoy = f - flow_prev
        flow_yoy_rate = round(flow_yoy / flow_prev * 100, 2) if flow_prev else None
        return {
            "title": title,
            "flow": _w(f), "flowLastYear": _w(flow_prev), "flowYoy": _w(flow_yoy), "flowYoyRate": flow_yoy_rate,
            "income": _w(inc), "incomeLastYear": _w(inc_prev),
            "incomeYoy": _w(inc_yoy), "incomeYoyRate": inc_yoy_rate,
            "profit": _w(pf), "profitLastYear": _w(pf_prev), "profitYoy": _w(pf_yoy), "profitYoyRate": pf_yoy_rate,
            "profitMargin": round(pf / inc * 100, 2) if inc else None,
            "kpiRate": kpi_rate,
        }

    cards = [_card("端游小计", "端游"), _card("手游小计", "手游"), _card("合计", "全项目")]

    # 海外占比：以「流水」明细的入账归属为准。
    # 项目核算 sheet 的「国内/海外」汇总行与流水明细严重不符（算出海外占 96%），不采用。
    cur_year = src.get("current_year", "")
    domestic = sum(
        r["流水"] for r in src.get("flow", [])
        if r["month"].startswith(cur_year) and r["入账归属"] == "国内"
    )
    overseas = sum(
        r["流水"] for r in src.get("flow", [])
        if r["month"].startswith(cur_year) and r["入账归属"] == "海外"
    )

    # 3.3/3.5 合并：列出所有有数据的项目（按流水降序），前端用滚动条展示
    with_data = [p for p in projects if p["flow"] or p.get("profit") or kpi.get(p["name"], {}).get("流水A")]
    ranked = sorted(with_data, key=lambda p: p["flow"], reverse=True)
    flowByProject = {"labels": [p["name"] for p in ranked], "currentYear": [p["flow"] for p in ranked], "previousYear": [p["flowLastYear"] for p in ranked]}
    profitByProject = {
        "labels": [p["name"] for p in ranked],
        "currentYear": [p["profit"] for p in ranked],
        "previousYear": [_w(_period(pa.get(p["name"], {}).get("上年利润", []))) for p in ranked],
    }
    flowAchievement = {
        "labels": [p["name"] for p in ranked],
        "actual": [p["flow"] for p in ranked],
        # 目标取「流水-B」（全年 KPI）
        "target": [_w(kpi.get(p["name"], {}).get("流水B", 0.0)) for p in ranked],
    }
    # 3.4 利润达成：本年实际 / 去年同期（1-报告月）/ 去年全年
    def _prev_period(proj: str) -> float:
        months = pa.get(proj, {}).get("上年利润", [])
        return sum(months[:report_month])

    profit_ranked = sorted(with_data, key=lambda p: p["profit"], reverse=True)
    profitAchievement = {
        "labels": [p["name"] for p in profit_ranked],
        "actual": [p["profit"] for p in profit_ranked],
        "lastYearPeriod": [_w(_prev_period(p["name"])) for p in profit_ranked],
        "lastYearFull": [p["profitLastYear"] for p in profit_ranked],
    }

    flowDeltaByProject = {"labels": [p["name"] for p in ranked], "delta": [p["flowYoy"] for p in ranked]}
    profitDeltaByProject = {"labels": [p["name"] for p in ranked], "delta": [p["profitYoy"] for p in ranked]}
    # 收入变动额（数据源「项目核算」收入 − 上年收入，同期）：流水缺上年数据的年份，前端第一列改用它
    incomeDeltaByProject = {"labels": [p["name"] for p in ranked], "delta": [p["incomeYoy"] for p in ranked]}

    # 项目比率：利润率（利润/收入）、渠道费比例（渠道费/流水）
    channel_by_proj: dict[str, float] = {}
    for fr in src.get("flow", []):
        if fr["month"].startswith(src.get("current_year", "")):
            channel_by_proj[fr["项目名称"]] = channel_by_proj.get(fr["项目名称"], 0.0) + fr["渠道费"]

    pm_list: list[float | None] = []
    cr_list: list[float | None] = []
    for p in ranked:
        inc = _period(pa.get(p["name"], {}).get("收入", []))
        prof = _period(pa.get(p["name"], {}).get("利润", []))
        ch = channel_by_proj.get(p["name"], 0.0)
        fl = _period(pa.get(p["name"], {}).get("流水", []))
        pm_list.append(round(prof / inc * 100, 2) if inc else None)
        cr_list.append(round(ch / fl * 100, 2) if fl else None)

    projectRatios = {
        "labels": [p["name"] for p in ranked],
        "profitMargin": pm_list,
        "channelFeeRatio": cr_list,
    }
    flowProfitScatter = [{"name": p["name"], "category": p["category"], "flow": p["flow"], "profit": p["profit"]} for p in projects]

    # 月度趋势：各项目逐月流水
    monthly_series = [
        {"name": name, "data": [_w(v) for v in d["流水"][:report_month]]}
        for name, d in pa.items() if name not in SUMMARY
    ]

    return {
        "cards": cards,
        "overseasRatio": {
            "domestic": _w(domestic), "overseas": _w(overseas),
            "overseasRatioPct": round(overseas / (domestic + overseas) * 100, 2) if (domestic + overseas) else 0.0,
        },
        "projects": projects,
        "flowByProject": flowByProject,
        "profitByProject": profitByProject,
        "flowAchievement": flowAchievement,
        "profitAchievement": profitAchievement,
        "projectRatios": projectRatios,
        "flowDeltaByProject": flowDeltaByProject,
        "profitDeltaByProject": profitDeltaByProject,
        "incomeDeltaByProject": incomeDeltaByProject,
        "period": {"currentYear": src.get("current_year", ""), "previousYear": src.get("previous_year", "")},
        "flowProfitScatter": flowProfitScatter,
        "monthlyTrend": {"labels": [f"{i}月" for i in range(1, report_month + 1)], "series": monthly_series},
        "accountingTable": {"headers": ["项目", "分类", "流水", "利润", "KPI达成率"], "rows": [[p["name"], p["category"], p["flow"], p["profit"], p["kpiRate"]] for p in projects]},
    }


def build_project_detail(
    src: dict,
    project_name: str,
    _year: Optional[str] = None,
    _with_comparison: bool = True,
) -> dict:
    """模块 4 的 4.1-4.5：某项目的月度趋势、人数/流水、项目核算按月、固定/变动费用、关键指标。

    _year / _with_comparison 为内部递归参数：按指定年份重算一套科目数组，供 4.2/4.5 的上年同期使用。
    """
    cur = src.get("current_year", "")
    if _year:
        cur = _year
    if not cur.isdigit():
        _with_comparison = False
    flow = src.get("flow", [])
    ledger = src.get("ledger", [])
    subject_dim = src.get("subject_dim", {})
    subject_code = src.get("subject_code", {})
    subject_nature = src.get("subject_nature", {})
    subject_l2 = src.get("subject_l2", {})
    project_set = {project_name}

    # 明细账里可能有报告期之后的数据，统一按 1~报告月 截断
    report_month = _report_month(src)

    EXPENSE = {"主营成本", "人工成本", "直接费用", "公摊费用", "项目承担"}
    INCOME = {"主营收入", "含税收入", "不含税收入", "流水"}
    INCOME_EXTRA = {"其他收益", "投资收益", "营业外收入"}
    LOSS_EXTRA = {"营业外支出", "资产减值损失", "计提坏账", "资产处置损益", "公允价值变动损益", "净敞口套期损益", "以前年度损益调整", "打击外挂"}

    labels = [f"{i}月" for i in range(1, report_month + 1)]

    monthly_flow = [0.0] * report_month
    monthly_channel = [0.0] * report_month
    has_flow = [False] * report_month
    for r in flow:
        if r["项目名称"] in project_set and r["month"].startswith(cur):
            m = int(r["month"][5:7])
            if 1 <= m <= report_month:
                monthly_flow[m - 1] += r["流水"]
                monthly_channel[m - 1] += r["渠道费"]
                has_flow[m - 1] = True

    monthly_headcount = [0.0] * report_month
    has_headcount = [False] * report_month
    for h in src.get("headcount", []):
        if h["项目"] in project_set and h["日期"].startswith(cur):
            m = int(h["日期"][5:7])
            if 1 <= m <= report_month:
                monthly_headcount[m - 1] += h["人数"]
                has_headcount[m - 1] = True

    monthly_profit = [0.0] * report_month
    month_cat: dict[str, list] = {c: [0.0] * report_month for c in (EXPENSE | INCOME | INCOME_EXTRA | LOSS_EXTRA)}
    month_l2: dict[str, list] = {}
    month_l3: dict[str, list] = {}
    other_l2: dict[str, list] = {}
    other_l3: dict[str, list] = {}
    direct_month = [0.0] * report_month
    indirect_month = [0.0] * report_month
    fixed_month = [0.0] * report_month
    variable_month = [0.0] * report_month
    # 4.4 固定/变动费用：按「费用性质 + 科目列表分类」逐月累计
    nature_cat: dict[tuple[str, str], list] = {}
    # 4.4 分类下再按二级科目拆分
    nature_l2: dict[tuple[str, str, str], list] = {}

    for r in ledger:
        if r["项目"] not in project_set:
            continue
        ym = r["月"]
        if not ym or not ym.startswith(cur):
            continue
        m = int(ym[5:7])
        if not (1 <= m <= report_month):
            continue
        # 明细账科目编码对应「科目列表」中的编码，分类/费用性质以科目列表为准
        code = r.get("科目编码", "")
        meta = subject_code.get(code, {})
        cls = meta.get("分类") or subject_dim.get(r["科目"], "")
        amt = r["金额"]
        sign = 0
        if cls in EXPENSE:
            sign = -1
        elif cls in INCOME:
            sign = 1
        elif cls in INCOME_EXTRA or cls in LOSS_EXTRA:
            if cls == "计提坏账":
                # 明细账已按方向记账：正数为计提、需转负；负数为冲回、需转正
                sign = 1
            else:
                # 「打击外挂」等分类同时含收入与支出科目，按科目全名判断正负
                full = meta.get("全名", "")
                if full.startswith(("营业外收入", "其他收益", "投资收益")):
                    sign = 1
                elif full.startswith(("营业外支出", "资产减值损失")):
                    sign = -1
                else:
                    sign = 1 if cls in INCOME_EXTRA else -1
        else:
            continue
        monthly_profit[m - 1] += sign * amt
        month_cat[cls][m - 1] += amt
        # 二级科目名称同样以科目列表中该编码的「二级科目」为准
        l2 = meta.get("二级科目") or subject_l2.get(r["科目"], "") or "其他"
        key = cls + "|" + l2
        if key not in month_l2:
            month_l2[key] = [0.0] * report_month
        month_l2[key][m - 1] += amt
        # 三级：二级科目下的部门
        dept = r.get("部门", "") or "其他"
        key3 = key + "|" + dept
        if key3 not in month_l3:
            month_l3[key3] = [0.0] * report_month
        month_l3[key3][m - 1] += amt
        # 其他损益单独累计已带正负号的金额，供二级/部门展示
        if cls in INCOME_EXTRA or cls in LOSS_EXTRA:
            if l2 not in other_l2:
                other_l2[l2] = [0.0] * report_month
            other_l2[l2][m - 1] += sign * amt
            o3 = l2 + "|" + dept
            if o3 not in other_l3:
                other_l3[o3] = [0.0] * report_month
            other_l3[o3][m - 1] += sign * amt
        if cls == "直接费用":
            direct_month[m - 1] += amt
        elif cls in ("公摊费用", "项目承担"):
            indirect_month[m - 1] += amt
        if cls in EXPENSE:
            nature = meta.get("费用性质") or subject_nature.get(r["科目"], "")
            if nature in ("固定支出", "变动支出"):
                if nature == "固定支出":
                    fixed_month[m - 1] += amt
                else:
                    variable_month[m - 1] += amt
                nkey = (nature, cls)
                if nkey not in nature_cat:
                    nature_cat[nkey] = [0.0] * report_month
                nature_cat[nkey][m - 1] += amt
                nkey2 = (nature, cls, l2)
                if nkey2 not in nature_l2:
                    nature_l2[nkey2] = [0.0] * report_month
                nature_l2[nkey2][m - 1] += amt

    def _sum_month(cats):
        return [sum(month_cat[c][i] for c in cats) for i in range(report_month)]

    income_month = month_cat["主营收入"]
    tax_month = [v * 0.06 * 0.12 for v in income_month]
    cost_month = _sum_month(EXPENSE)
    # 其他损益按科目方向（收入正/支出负）累计，避免同一分类下收支相抵出错
    other_month = [sum(arr[i] for arr in other_l2.values()) for i in range(report_month)]
    profit_month = [income_month[i] - tax_month[i] - cost_month[i] + other_month[i] for i in range(report_month)]
    # 项目利润 = 主营收入 - 税金及附加 - 营业成本 - 人工成本 - 直接费用 - 公摊费用 + 其他损益 - 项目承担
    # 按明细账原始金额（元）精确计算，最后才换算万元，避免逐项四舍五入累积误差
    project_profit = [_w(v) for v in profit_month]

    def _pad12(vals: list) -> list:
        """补齐到 12 个月，报告月之后为 None。"""
        return list(vals) + [None] * (12 - len(vals))

    def _total(data: list) -> Optional[float]:
        vals = [v for v in data if v is not None]
        return sum(vals) if vals else None

    def _dept_nodes(l2_key: str) -> list:
        """某二级科目下按部门拆分的三级节点（按本年累计降序）。"""
        prefix = l2_key + "|"
        nodes = []
        for k3, d3 in month_l3.items():
            if k3.startswith(prefix):
                data = _pad12([_w(v) for v in d3])
                nodes.append({"name": k3[len(prefix):], "data": data, "total": _total(data)})
        nodes.sort(key=lambda x: (x["total"] is None, -(x["total"] or 0)))
        return nodes

    def _l2_children(cls):
        children = []
        for key, data in month_l2.items():
            if not key.startswith(cls + "|"):
                continue
            node_data = _pad12([_w(v) for v in data])
            node = {
                "name": key.split("|", 1)[1],
                "data": node_data,
                "total": _total(node_data),
                "children": _dept_nodes(key),
            }
            children.append(node)
        if cls == "项目承担":
            children.sort(key=lambda x: x["name"])
        else:
            children.sort(key=lambda x: (x["total"] is None, -(x["total"] or 0)))
        return children

    def _other_children():
        """其他损益的二级科目（已带正负号），其下再按部门拆分。"""
        children = []
        for name, data in other_l2.items():
            node_data = _pad12([_w(v) for v in data])
            depts = []
            prefix = name + "|"
            for k3, d3 in other_l3.items():
                if k3.startswith(prefix):
                    d = _pad12([_w(v) for v in d3])
                    depts.append({"name": k3[len(prefix):], "data": d, "total": _total(d)})
            depts.sort(key=lambda x: (x["total"] is None, -(x["total"] or 0)))
            children.append({
                "name": name,
                "data": node_data,
                "total": _total(node_data),
                "children": depts,
            })
        children.sort(key=lambda x: (x["total"] is None, -(x["total"] or 0)))
        return children

    def _nature_children(nature: str) -> list:
        """4.4 某费用性质下的科目列表分类，其下再按二级科目拆分。"""
        nodes = []
        for (nat, cls), data in nature_cat.items():
            if nat != nature:
                continue
            if cls in ("直接费用", "主营成本"):
                # 直接费用、主营成本的二级科目上提一级，替代原分类行
                for (n2, c2, l2), arr in nature_l2.items():
                    if n2 != nature or c2 != cls:
                        continue
                    sub_data = _pad12([_w(v) for v in arr])
                    nodes.append({"name": l2, "data": sub_data, "total": _total(sub_data)})
                continue
            node_data = _pad12([_w(v) for v in data])
            subs = []
            # 公摊费用、项目承担不再向下拆分二级科目
            if cls not in ("公摊费用", "项目承担"):
                for (n2, c2, l2), arr in nature_l2.items():
                    if n2 != nature or c2 != cls:
                        continue
                    sub_data = _pad12([_w(v) for v in arr])
                    subs.append({"name": l2, "data": sub_data, "total": _total(sub_data)})
            subs.sort(key=lambda x: (x["total"] is None, -(x["total"] or 0)))
            nodes.append({"name": cls, "data": node_data, "total": _total(node_data), "children": subs})
        nodes.sort(key=lambda x: (x["total"] is None, -(x["total"] or 0)))
        return nodes

    # 人均收入/人均利润（万元/人）、渠道费比例（%）
    per_capita_income = [
        (_w(income_month[i]) * 1.06 / monthly_headcount[i]) if monthly_headcount[i] else None
        for i in range(report_month)
    ]
    per_capita_profit = [
        (_w(profit_month[i]) / monthly_headcount[i]) if monthly_headcount[i] else None
        for i in range(report_month)
    ]
    channel_ratio = [
        (monthly_channel[i] / monthly_flow[i] * 100) if monthly_flow[i] else None
        for i in range(report_month)
    ]

    # 扩展到 12 个月（report_month 之后为 None）
    full_labels = [f"{i}月" for i in range(1, 13)]
    full_flow = [(_w(monthly_flow[i]) if i < len(monthly_flow) else None) for i in range(12)]
    full_profit = [(_w(profit_month[i]) if i < len(profit_month) else None) for i in range(12)]

    # 4.3 人数/流水：人数取自「人员」sheet、流水取自「流水」sheet，横轴 12 个月
    full_headcount = [
        (round(monthly_headcount[i], 1) if i < report_month and has_headcount[i] else None)
        for i in range(12)
    ]
    full_sheet_flow = [
        (_w(monthly_flow[i]) if i < report_month and has_flow[i] else None)
        for i in range(12)
    ]

    # 月度流水/利润以「项目核算」sheet 为准（与模块 3 的 3.3/3.4 同源）
    pa_row = src.get("project_accounting", {}).get(project_name)
    if pa_row:
        raw_flow = pa_row.get("流水", [])
        raw_profit = pa_row.get("利润", [])
        for i in range(12):
            if i < report_month and i < len(raw_flow):
                full_flow[i] = _w(raw_flow[i])
            if i < report_month and i < len(raw_profit):
                full_profit[i] = _w(raw_profit[i])

    def _flatten_rows(rows: list, path: tuple = ()) -> dict:
        """把科目树展开为 {路径: 月度数组}，用于按同名同层级对齐上年数据。"""
        out = {}
        for row in rows:
            p = path + (row["name"],)
            out[p] = row["data"]
            if row.get("children"):
                out.update(_flatten_rows(row["children"], p))
        return out

    # 4.2/4.5 的上年同期：用同一套口径把上年重算一遍，再按科目路径对齐
    prev_payload = None
    prev_map: dict = {}
    has_prev_ledger = False
    if _with_comparison:
        prev_year = str(int(cur) - 1)
        has_prev_ledger = any(
            r["项目"] in project_set and r.get("月", "").startswith(prev_year) for r in ledger
        )
        has_prev_flow = any(
            r["项目名称"] in project_set and r["month"].startswith(prev_year) for r in flow
        )
        has_prev_head = any(
            h["项目"] in project_set and h["日期"].startswith(prev_year)
            for h in src.get("headcount", [])
        )
        if has_prev_ledger or has_prev_flow or has_prev_head:
            prev_payload = build_project_detail(
                src, project_name, _year=prev_year, _with_comparison=False
            )
            keep_names = set()
            if has_prev_ledger:
                keep_names |= {
                    "主营收入", "税金及附加", "营业成本", "人工成本",
                    "直接费用", "公摊费用", "其他损益", "项目承担", "项目利润",
                }
            if has_prev_flow:
                keep_names.add("流水")
            if has_prev_head:
                keep_names.add("人数")
            for top in prev_payload["accounting"]["rows"]:
                if top["name"] in keep_names:
                    prev_map.update(_flatten_rows([top]))

    def _metrics(
        name: str,
        data: list,
        total: Optional[float],
        prev_arr: Optional[list],
        decimals: Optional[int] = None,
        unit: Optional[str] = None,
    ) -> dict:
        cur_val = data[report_month - 1] if report_month - 1 < len(data) else None
        prev_month_val = data[report_month - 2] if report_month >= 2 else None
        last_val = prev_arr[report_month - 1] if prev_arr else None
        last_cum = (
            _total([v for v in prev_arr[:report_month] if v is not None])
            if prev_arr and total is not None else None
        )
        return {
            "name": name,
            "decimals": decimals,
            "unit": unit,
            "cum": total,
            "lastCum": last_cum,
            "cumDelta": (total - last_cum) if total is not None and last_cum is not None else None,
            "cumYoy": ((total - last_cum) / abs(last_cum) * 100) if total is not None and last_cum else None,
            "cur": cur_val,
            "last": last_val,
            "curDelta": (cur_val - last_val) if cur_val is not None and last_val is not None else None,
            "curYoy": ((cur_val - last_val) / abs(last_val) * 100) if cur_val is not None and last_val else None,
            "prev": prev_month_val,
            "momDelta": (cur_val - prev_month_val) if cur_val is not None and prev_month_val is not None else None,
            "momRate": ((cur_val - prev_month_val) / abs(prev_month_val) * 100) if cur_val is not None and prev_month_val else None,
            "children": [],
        }

    def _cmp_rows(rows: list, path: tuple = ()) -> list:
        out = []
        for row in rows:
            p = path + (row["name"],)
            node = _metrics(
                row["name"], row["data"], row.get("total"), prev_map.get(p),
                row.get("decimals"), row.get("unit"),
            )
            node["children"] = _cmp_rows(row.get("children") or [], p)
            out.append(node)
        return out

    payload = {
        "project": project_name,
        "currentYear": src.get("current_year", ""),
        "labels": full_labels,
        "monthlyTrend": {"labels": full_labels, "flow": full_flow, "profit": full_profit},
        "peopleFlow": {"labels": full_labels, "headcount": full_headcount, "flow": full_sheet_flow},
        "accounting": {
            "labels": full_labels,
            "rows": [
                {
                    "name": "人数",
                    "data": full_headcount,
                    "decimals": 1,
                    "children": [
                        {"name": "人均收入", "data": _pad12(per_capita_income)},
                        {"name": "人均利润", "data": _pad12(per_capita_profit)},
                    ],
                },
                {
                    "name": "流水",
                    "data": full_sheet_flow,
                    "total": _total(full_sheet_flow),
                    "children": [
                        {"name": "渠道费比例", "data": _pad12(channel_ratio), "unit": "%"},
                    ],
                },
                {"name": "主营收入", "data": _pad12([_w(v) for v in income_month]), "total": _total(_pad12([_w(v) for v in income_month])), "children": _l2_children("主营收入")},
                {"name": "税金及附加", "data": _pad12([_w(v) for v in tax_month]), "total": _total(_pad12([_w(v) for v in tax_month]))},
                {"name": "营业成本", "data": _pad12([_w(v) for v in month_cat["主营成本"]]), "total": _total(_pad12([_w(v) for v in month_cat["主营成本"]])), "children": _l2_children("主营成本")},
                {"name": "人工成本", "data": _pad12([_w(v) for v in month_cat["人工成本"]]), "total": _total(_pad12([_w(v) for v in month_cat["人工成本"]])), "children": _l2_children("人工成本")},
                {"name": "直接费用", "data": _pad12([_w(v) for v in direct_month]), "total": _total(_pad12([_w(v) for v in direct_month])), "children": _l2_children("直接费用")},
                {"name": "公摊费用", "data": _pad12([_w(v) for v in month_cat["公摊费用"]]), "total": _total(_pad12([_w(v) for v in month_cat["公摊费用"]]))},
                {"name": "其他损益", "data": _pad12([_w(v) for v in other_month]), "total": _total(_pad12([_w(v) for v in other_month])), "children": _other_children()},
                {"name": "项目承担", "data": _pad12([_w(v) for v in month_cat["项目承担"]]), "total": _total(_pad12([_w(v) for v in month_cat["项目承担"]])), "children": _l2_children("项目承担")},
                {"name": "项目利润", "data": _pad12(project_profit), "total": _total(_pad12(project_profit))},
            ],
        },
        "fixedVariable": {
            "labels": full_labels,
            "rows": [
                {
                    "name": nature,
                    "data": _pad12([_w(v) for v in arr]),
                    "total": _total(_pad12([_w(v) for v in arr])),
                    "children": _nature_children(nature),
                }
                for nature, arr in (("固定支出", fixed_month), ("变动支出", variable_month))
            ],
        },
    }
    payload["comparison"] = {
        "labels": full_labels,
        "rows": _cmp_rows(payload["accounting"]["rows"]),
    }

    # 4.5 成本费用卡片（固定支出 + 变动支出）的上年同期
    def _fv_cost(rows: list) -> list:
        fixed = next((r for r in rows if r["name"] == "固定支出"), None)
        variable = next((r for r in rows if r["name"] == "变动支出"), None)
        arr = []
        for i in range(12):
            f = fixed["data"][i] if fixed else None
            v = variable["data"][i] if variable else None
            arr.append(None if f is None and v is None else round((f or 0) + (v or 0), 2))
        return arr

    cost_cur = _fv_cost(payload["fixedVariable"]["rows"])
    cost_prev = (
        _fv_cost(prev_payload["fixedVariable"]["rows"])
        if prev_payload is not None and has_prev_ledger else None
    )
    payload["costComparison"] = _metrics("成本费用", cost_cur, _total(cost_cur), cost_prev)
    return payload
