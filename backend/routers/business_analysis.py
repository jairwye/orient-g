"""经营分析 API（薄路由，解析与聚合在 services/business_source_parser.py）。

数据源为财务后台上传的「网页经营分析数据源.xlsx」（`{UPLOAD_DIR}` 下单文件）。
读接口：`_require_view_business_dashboard`；上传：`_require_admin`。
"""
from __future__ import annotations

import logging
import os
import uuid

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse

from backend.routers.settings import _require_admin, _require_view_business_dashboard
from backend.services.business_source_parser import (
    MAX_SOURCE_BYTES,
    build_overview,
    build_profit_drivers,
    build_project_accounting,
    build_project_detail,
    invalidate,
    load_source_cached,
    load_treemap_exclude,
    missing_required_sheets,
    source_path,
)

logger = logging.getLogger(__name__)

router = APIRouter()

_NO_CACHE = {"Cache-Control": "no-store, no-cache"}


def _data(request: Request) -> dict:
    _require_view_business_dashboard(request)
    return load_source_cached()


@router.get("/overview")
def overview(request: Request):
    return JSONResponse(content=build_overview(_data(request)), headers=_NO_CACHE)


@router.get("/profit-drivers")
def profit_drivers(request: Request):
    src = _data(request)
    return JSONResponse(
        content=build_profit_drivers(src, treemap_exclude=load_treemap_exclude()),
        headers=_NO_CACHE,
    )


@router.get("/project-accounting")
def project_accounting(request: Request):
    return JSONResponse(content=build_project_accounting(_data(request)), headers=_NO_CACHE)


@router.get("/project-detail")
def project_detail(request: Request, project: str = Query(..., min_length=1, max_length=200)):
    return JSONResponse(content=build_project_detail(_data(request), project), headers=_NO_CACHE)


@router.post("/upload")
async def upload_source(request: Request, file: UploadFile = File(...)):
    """上传经营分析数据源 Excel；校验通过后原子替换 uploads 下的数据源文件。仅管理员可调。"""
    username = _require_admin(request)
    if not file.filename or not file.filename.lower().endswith(".xlsx"):
        raise HTTPException(status_code=400, detail="请上传 .xlsx 文件（不支持旧版 .xls）")
    content = await file.read(MAX_SOURCE_BYTES + 1)
    if len(content) > MAX_SOURCE_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"上传文件过大（上限 {MAX_SOURCE_BYTES // (1024 * 1024)}MB）",
        )

    dest = source_path()
    dest.parent.mkdir(parents=True, exist_ok=True)
    # 临时文件须保留 .xlsx 后缀（openpyxl 按扩展名判断格式），且每次唯一以免并发上传互相覆盖
    tmp = dest.with_name(f".uploading-{uuid.uuid4().hex}.xlsx")
    tmp.write_bytes(content)
    try:
        try:
            missing = missing_required_sheets(tmp)
        except Exception:
            raise HTTPException(status_code=400, detail="文件无法解析为 Excel 工作簿")
        if missing:
            raise HTTPException(status_code=400, detail=f"缺少必需工作表：{'、'.join(missing)}")
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)
    invalidate(dest)
    logger.info("经营分析数据源已更新 by=%s bytes=%d", username, len(content))
    return {"ok": True, "message": "已保存，经营数据页将从此文件读取。"}
