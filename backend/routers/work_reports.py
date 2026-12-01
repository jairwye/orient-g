"""财务汇报 HTTP API（1.2.4.a）：draft / finalize / submit / list。"""

from __future__ import annotations

import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from backend.config import settings
from backend.services.knowledge_acl import load_fixtures
from backend.services.work_report_folders import bootstrap_work_report_assistant
from backend.services.work_report_orchestrator import (
    WorkReportError,
    delete_index_by_doc_id,
    delete_report,
    filter_basic_finance_ops_body,
    finalize,
    get_report,
    is_orphan_work_report,
    list_open_cross_period_hints,
    list_reports,
    public_card,
    rebuild_dept_weekly_open_cross_checklist,
    retry_feishu_sync,
    save_draft,
    submit,
    synthesize_dept_weekly_from_members,
    synthesize_personal_monthly_from_weeklies,
    synthesize_personal_weekly_from_dailies,
)

router = APIRouter()
ALGORITHM = "HS256"


def _get_token_from_request(request: Request) -> str | None:
    auth = request.headers.get("Authorization") or ""
    if auth.startswith("Bearer "):
        t = auth[7:].strip()
        if t:
            return t
    return request.headers.get("X-Auth-Token") or None


def _get_username_from_request(request: Request) -> str | None:
    token = _get_token_from_request(request)
    if not token:
        return None
    try:
        payload = jwt.decode(token, settings.auth_secret, algorithms=[ALGORITHM])
        return (payload.get("sub") or "").strip() or None
    except Exception:
        return None


def _tenant() -> str:
    return (load_fixtures().get("tenant_id") or "tenant1").strip() or "tenant1"


def _http_error(exc: WorkReportError) -> HTTPException:
    code = exc.code
    status = 400
    if code in {"not_found"}:
        status = 404
    elif code in {"forbidden", "not_owner"}:
        status = 403
    return HTTPException(status_code=status, detail={"code": code, "message": exc.message})


class SaveDraftBody(BaseModel):
    report_kind: str
    period: str = ""
    title: str = ""
    body_md: str = ""
    report_id: str | None = None
    department_id: str | None = None


class ReportIdBody(BaseModel):
    report_id: str = Field(..., min_length=1)


class SynthesizePeriodBody(BaseModel):
    period: str = ""
    department_id: str | None = None


class FilterBasicFinanceBody(BaseModel):
    """部门周报过滤基础事项：可只预览，或 apply 写回 draft。"""

    body_md: str = ""
    report_id: str | None = None
    apply: bool = False


@router.post("/draft")
def api_save_draft(request: Request, body: SaveDraftBody):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        row = save_draft(
            _tenant(),
            un,
            report_kind=body.report_kind,
            period=body.period,
            title=body.title,
            body_md=body.body_md,
            report_id=body.report_id,
            department_id=body.department_id,
        )
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, "report": row, "card": public_card(row)}


@router.post("/finalize")
def api_finalize(request: Request, body: ReportIdBody):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        row = finalize(_tenant(), un, body.report_id)
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, "report": row, "card": public_card(row)}


@router.post("/submit")
def api_submit(request: Request, body: ReportIdBody):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        row = submit(_tenant(), un, body.report_id)
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, "report": row, "card": public_card(row)}


@router.post("/feishu-retry")
def api_feishu_retry(request: Request, body: ReportIdBody):
    """1.2.4.b：定稿后飞书镜像失败可重试；草稿拒绝。"""
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        row = retry_feishu_sync(_tenant(), un, body.report_id)
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, "report": row, "card": public_card(row)}


@router.get("/list")
def api_list(
    request: Request,
    report_kind: str | None = None,
    status: str | None = None,
    period: str | None = None,
    limit: int = 50,
):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    items = list_reports(
        _tenant(),
        un,
        report_kind=report_kind,
        status=status,
        period=period,
        limit=limit,
    )
    return {"items": items}


@router.get("/hints/cross-period")
def api_cross_period_hints(request: Request, limit: int = 5):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    hints = list_open_cross_period_hints(_tenant(), un, limit=limit)
    return {"items": hints}


@router.post("/hints/dept-weekly-open-cross")
def api_rebuild_dept_weekly_open_cross(request: Request, body: SynthesizePeriodBody):
    """部门周报润色/继续改前：从同周期素材重建跨期硬清单（不改写草稿）。"""
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        out = rebuild_dept_weekly_open_cross_checklist(
            _tenant(),
            un,
            period=body.period or None,
            department_id=body.department_id,
        )
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, **out}


@router.get("/assistant/bootstrap")
def api_assistant_bootstrap(request: Request):
    """
    进入汇报助理：ensure 汇报目录 + ACL，返回 RAG folder scope。
    员工：`{name}日报`/`{name}周月报`；负责人：`{name}日报`/`{department}周月报`（+ 成员周月报）。
    前端据此 prefetch；落库仍走本路由 HTTP（非 MCP）。
    """
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        return bootstrap_work_report_assistant(_tenant(), un)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail={"code": "bootstrap_failed", "message": str(e) or "bootstrap failed"},
        ) from e


@router.post("/synthesize/personal-weekly")
def api_synthesize_personal_weekly(request: Request, body: SynthesizePeriodBody):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        out = synthesize_personal_weekly_from_dailies(
            _tenant(), un, period=body.period or None
        )
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, **out}


@router.post("/synthesize/personal-monthly")
def api_synthesize_personal_monthly(request: Request, body: SynthesizePeriodBody):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        out = synthesize_personal_monthly_from_weeklies(
            _tenant(), un, period=body.period or None
        )
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, **out}


@router.post("/synthesize/dept-weekly")
def api_synthesize_dept_weekly(request: Request, body: SynthesizePeriodBody):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        out = synthesize_dept_weekly_from_members(
            _tenant(),
            un,
            period=body.period or None,
            department_id=body.department_id,
        )
    except WorkReportError as e:
        raise _http_error(e) from e
    return {"ok": True, **out}


@router.post("/filter/basic-finance-ops")
def api_filter_basic_finance_ops(request: Request, body: FilterBasicFinanceBody):
    """预览/采用：过滤银行收付、日常凭证等过基础事项；返回 before/after 对照。"""
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    tid = _tenant()
    src_body = (body.body_md or "").strip()
    row = None
    if body.report_id:
        row = get_report(tid, body.report_id)
        if not row:
            raise HTTPException(status_code=404, detail="not found")
        if row.get("owner_username") != un:
            raise HTTPException(
                status_code=403,
                detail={"code": "forbidden", "message": "仅本人可过滤本汇报草稿"},
            )
        if not src_body:
            src_body = str(row.get("body_md") or "")
    if not src_body.strip():
        raise HTTPException(
            status_code=400,
            detail={"code": "body_required", "message": "需要 body_md 或已有 report_id 正文"},
        )
    filtered = filter_basic_finance_ops_body(src_body)
    applied_report = None
    card = None
    if body.apply and body.report_id and row:
        try:
            applied_report = save_draft(
                tid,
                un,
                report_kind=str(row.get("report_kind") or "dept_weekly"),
                period=str(row.get("period") or ""),
                title=str(row.get("title") or ""),
                body_md=filtered["after_body_md"],
                report_id=body.report_id,
                department_id=row.get("department_id"),
            )
            card = public_card(applied_report)
        except WorkReportError as e:
            raise _http_error(e) from e
    return {
        "ok": True,
        **filtered,
        "report": applied_report,
        "card": card,
        "applied": bool(applied_report),
    }


@router.delete("/{report_id}")
def api_delete(report_id: str, request: Request):
    """删除本人汇报（同步删 KB 文档 + work_report_index）。"""
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    try:
        out = delete_report(_tenant(), un, report_id)
    except WorkReportError as e:
        raise _http_error(e) from e
    return out


@router.get("/{report_id}")
def api_get(report_id: str, request: Request):
    un = _get_username_from_request(request)
    if not un:
        raise HTTPException(status_code=401, detail="not authenticated")
    row = get_report(_tenant(), report_id)
    if not row:
        raise HTTPException(status_code=404, detail="not found")
    # KB 已删的孤儿 index：不暴露预览，并顺带清理
    if is_orphan_work_report(row):
        did = str(row.get("doc_id") or "").strip()
        if did:
            delete_index_by_doc_id(_tenant(), did)
        raise HTTPException(status_code=404, detail="not found")
    from backend.services.user_acl_store import get_user, is_management_role

    if row.get("owner_username") != un:
        user = get_user(un) or {}
        if not (
            is_management_role(user.get("roles") or [])
            and row.get("status") == "submitted"
        ):
            raise HTTPException(status_code=403, detail="forbidden")
    return {"report": row, "card": public_card(row)}
