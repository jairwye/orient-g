"""经营分析 API（薄路由，解析与聚合在 services/business_source_parser.py）。

三个端点对应第一期三个模块，数据源为「网页经营分析数据源.xlsx」。
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

from backend.config import settings
from backend.routers.settings import _require_admin, _require_view_business_dashboard
from backend.services.business_source_parser import (
    SOURCE_FILENAME,
    build_overview,
    build_profit_drivers,
    build_project_accounting,
    build_project_detail,
    invalidate,
    load_source_cached,
)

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
    return JSONResponse(content=build_profit_drivers(_data(request)), headers=_NO_CACHE)


@router.get("/project-accounting")
def project_accounting(request: Request):
    return JSONResponse(content=build_project_accounting(_data(request)), headers=_NO_CACHE)


@router.get("/project-detail")
def project_detail(request: Request, project: str):
    return JSONResponse(content=build_project_detail(_data(request), project), headers=_NO_CACHE)


@router.post("/upload")
async def upload_source(request: Request, file: UploadFile = File(...)):
    """上传经营分析数据源 Excel，覆盖 uploads 下的数据源文件。仅管理员可调。"""
    _require_admin(request)
    if not file.filename or not file.filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="请上传 .xlsx 或 .xls 文件")
    path = Path(settings.upload_dir) / SOURCE_FILENAME
    path.parent.mkdir(parents=True, exist_ok=True)
    content = await file.read()
    path.write_bytes(content)
    invalidate(path)
    return {"ok": True, "message": "已保存，经营数据页将从此文件读取。"}
