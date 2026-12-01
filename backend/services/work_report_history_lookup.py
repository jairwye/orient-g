"""
汇报助理历史查阅：work_report_index / period 优先于 folder RAG。

Dated query（如「10月29的日报写了些啥」）必须以 index 命中为权威；
RAG 仅可补充 matching doc_ids；无命中则诚实说没有该日定稿日报，
禁止把其它日 chunk（如质量门「完成对账」）冒充目标日。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import Any

_ISO_DAY_RE = re.compile(r"(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)")
_CN_DAY_RE = re.compile(r"(?:(\d{4})\s*年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?")
_ISO_WEEK_RE = re.compile(r"(?<!\d)(\d{4})-W(\d{2})(?!\d)", re.IGNORECASE)
_ISO_MONTH_RE = re.compile(r"(?<!\d)(\d{4})-(\d{2})(?!\d)")
_CN_MONTH_RE = re.compile(r"(?:(\d{4})\s*年)?\s*(\d{1,2})\s*月(?!\s*\d)")


def extract_requested_report_period(
    text: str | None,
    *,
    default_year: int | None = None,
) -> str | None:
    """从用户问句解析目标 period（日优先；否则周/月）。无明确日期则 None。"""
    t = (text or "").strip()
    if not t:
        return None
    m = _ISO_DAY_RE.search(t)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    m = _CN_DAY_RE.search(t)
    if m:
        year = int(m.group(1) or 0) or int(default_year or date.today().year)
        mm = int(m.group(2))
        dd = int(m.group(3))
        if 1 <= mm <= 12 and 1 <= dd <= 31:
            return f"{year:04d}-{mm:02d}-{dd:02d}"
    m = _ISO_WEEK_RE.search(t)
    if m:
        return f"{m.group(1)}-W{m.group(2)}"
    # 避免把 YYYY-MM-DD 的前缀误判为月：仅当无日匹配时
    m = _ISO_MONTH_RE.search(t)
    if m and not _ISO_DAY_RE.search(t):
        # 排除像 2026-10 被 day 吃掉的情况已处理；仍可能误伤 2026-W44 的年？W 已先匹配
        return f"{m.group(1)}-{m.group(2)}"
    m = _CN_MONTH_RE.search(t)
    if m and not _CN_DAY_RE.search(t):
        year = int(m.group(1) or 0) or int(default_year or date.today().year)
        mm = int(m.group(2))
        if 1 <= mm <= 12:
            return f"{year:04d}-{mm:02d}"
    return None


def _period_aliases(period: str) -> set[str]:
    p = (period or "").strip()
    out = {p} if p else set()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", p)
    if m:
        y, mm, dd = m.group(1), m.group(2), m.group(3)
        out.add(f"{y}年{int(mm)}月{int(dd)}日")
        out.add(f"{int(mm)}月{int(dd)}日")
        out.add(f"{int(mm)}月{int(dd)}")
        out.add(f"{mm}-{dd}")
        out.add(f"{y}/{mm}/{dd}")
    return {x for x in out if x}


def chunk_matches_requested_period(
    requested_period: str,
    *,
    title: str | None = None,
    excerpt: str | None = None,
    doc_period: str | None = None,
) -> bool:
    """证据片段须带有与目标 period 一致的标签，否则忽略。"""
    req = (requested_period or "").strip()
    if not req:
        return False
    if (doc_period or "").strip() == req:
        return True
    blob = f"{title or ''}\n{excerpt or ''}"
    if not blob.strip():
        return False
    aliases = _period_aliases(req)
    # 直接包含完整 period
    if req in blob:
        return True
    for a in aliases:
        if a and a in blob:
            return True
    return False


def resolve_period_matching_doc_ids(
    index_rows: list[dict[str, Any]] | None,
    requested_period: str,
    *,
    finalized_only: bool = True,
) -> set[str]:
    req = (requested_period or "").strip()
    if not req:
        return set()
    out: set[str] = set()
    for row in index_rows or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("period") or "").strip() != req:
            continue
        if finalized_only and str(row.get("status") or "").strip() != "finalized":
            continue
        did = str(row.get("doc_id") or "").strip()
        if did:
            out.add(did)
    return out


def filter_evidence_for_dated_history(
    *,
    requested_period: str,
    citations: list[dict[str, Any]] | None,
    evidence_excerpts: list[dict[str, Any]] | None,
    matching_doc_ids: set[str] | None,
    doc_period_by_id: dict[str, str] | None = None,
) -> dict[str, Any]:
    """
    有 matching_doc_ids → 仅保留这些 doc，且 chunk 须带 period 标签；
    无 matching → 清空证据，给出诚实权威说明。
    """
    req = (requested_period or "").strip()
    matched_ids = set(matching_doc_ids or set())
    period_map = doc_period_by_id or {}

    if not matched_ids:
        return {
            "citations": [],
            "evidence_excerpts": [],
            "period_matched": False,
            "authority_note": build_history_period_authority(
                requested_period=req,
                index_rows=[],
            ),
        }

    def _keep(item: dict[str, Any]) -> bool:
        did = str(item.get("doc_id") or "").strip()
        if did not in matched_ids:
            return False
        return chunk_matches_requested_period(
            req,
            title=str(item.get("title") or item.get("doc_title") or ""),
            excerpt=str(item.get("excerpt") or item.get("text") or ""),
            doc_period=period_map.get(did),
        )

    cites = [c for c in (citations or []) if isinstance(c, dict) and _keep(c)]
    excerpts = [e for e in (evidence_excerpts or []) if isinstance(e, dict) and _keep(e)]
    return {
        "citations": cites,
        "evidence_excerpts": excerpts,
        "period_matched": True,
        "authority_note": "",
    }


def build_history_period_authority(
    *,
    requested_period: str,
    index_rows: list[dict[str, Any]] | None,
) -> str:
    """
    注入 Hermes 的 period 权威说明（优先于 RAG）。
    无命中：明确没有该日定稿日报，并列出已有 period（不含其它日正文）。
    有命中：带上匹配稿摘要。
    """
    req = (requested_period or "").strip()
    rows = [r for r in (index_rows or []) if isinstance(r, dict)]
    hits = [
        r
        for r in rows
        if str(r.get("period") or "").strip() == req
        and str(r.get("status") or "").strip() == "finalized"
    ]
    if not hits:
        known = sorted(
            {
                str(r.get("period") or "").strip()
                for r in rows
                if str(r.get("period") or "").strip()
            }
        )
        known_s = "、".join(known[:12]) if known else "（本地索引为空）"
        return (
            f"【period 索引权威】目标 period={req}：没有该日定稿日报。"
            f"请直接如实告知用户「没有该日定稿日报」，禁止引用无关 chunk，禁止把其它 period 的正文冒充为本日。"
            f"本地已有 period：{known_s}。"
        )

    lines = [f"【period 索引权威】目标 period={req}：权威命中 {len(hits)} 篇定稿日报（优先于 RAG）。"]
    for r in hits[:3]:
        title = str(r.get("title") or r.get("report_id") or "").strip()
        body = str(r.get("body_md") or "").strip()
        preview = body[:800] if body else "（无正文）"
        lines.append(
            f"- report_id={r.get('report_id') or ''} doc_id={r.get('doc_id') or ''} "
            f"title={title}\n{preview}"
        )
    lines.append("作答须基于以上命中正文；RAG 仅可补充这些 doc_id 内且带 period 标签的片段。")
    return "\n".join(lines)


@dataclass(frozen=True)
class DatedHistoryPlan:
    requested_period: str
    matching_doc_ids: frozenset[str]
    authority_note: str
    skip_folder_prefetch: bool
    index_rows: tuple[dict[str, Any], ...] = ()


def plan_dated_history_retrieval(
    *,
    user_text: str,
    index_rows: list[dict[str, Any]] | None,
    default_year: int | None = None,
) -> DatedHistoryPlan | None:
    """若问句含明确 period，返回 index 权威计划；否则 None（非 dated）。"""
    req = extract_requested_report_period(user_text, default_year=default_year)
    if not req:
        return None
    rows = list(index_rows or [])
    matching = resolve_period_matching_doc_ids(rows, req, finalized_only=True)
    authority = build_history_period_authority(requested_period=req, index_rows=rows)
    return DatedHistoryPlan(
        requested_period=req,
        matching_doc_ids=frozenset(matching),
        authority_note=authority,
        # 无定稿命中：禁止 folder RAG，避免其它日「完成对账」污染
        skip_folder_prefetch=not bool(matching),
        index_rows=tuple(rows),
    )


def apply_dated_history_to_prefetch(
    *,
    user_text: str,
    index_rows: list[dict[str, Any]] | None,
    prefetch_result: dict[str, Any] | None,
    messages: list[dict[str, str]],
    default_year: int | None = None,
    plan: DatedHistoryPlan | None = None,
) -> tuple[list[dict[str, str]], dict[str, Any] | None, str | None]:
    """
    若问句含明确 period：注入权威 system，并过滤 prefetch 证据。
    返回 (messages, prefetch_result, requested_period)。
    """
    resolved = plan or plan_dated_history_retrieval(
        user_text=user_text,
        index_rows=index_rows,
        default_year=default_year,
    )
    if not resolved:
        return messages, prefetch_result, None

    req = resolved.requested_period
    matching = set(resolved.matching_doc_ids)
    authority = resolved.authority_note
    rows = list(index_rows if index_rows is not None else resolved.index_rows)
    period_map = {
        str(r.get("doc_id") or "").strip(): str(r.get("period") or "").strip()
        for r in rows
        if str(r.get("doc_id") or "").strip()
    }

    new_prefetch = dict(prefetch_result or {}) if prefetch_result else {}
    filtered = filter_evidence_for_dated_history(
        requested_period=req,
        citations=list(new_prefetch.get("citations") or []) if new_prefetch else [],
        evidence_excerpts=list(new_prefetch.get("evidence_excerpts") or [])
        if new_prefetch
        else [],
        matching_doc_ids=matching,
        doc_period_by_id=period_map,
    )
    if new_prefetch:
        new_prefetch["citations"] = filtered["citations"]
        new_prefetch["evidence_excerpts"] = filtered["evidence_excerpts"]
        if not matching:
            new_prefetch["reply"] = authority
            pack = new_prefetch.get("evidence_pack")
            if isinstance(pack, dict):
                new_prefetch["evidence_pack"] = {
                    **pack,
                    "facets": [],
                    "stripped_unmatched_period": True,
                }
    elif not matching:
        new_prefetch = {
            "ok": True,
            "reply": authority,
            "citations": [],
            "evidence_excerpts": [],
            "reason": "work_report_period_miss",
        }

    auth_msg = {"role": "system", "content": authority}
    out_messages = [auth_msg, *messages]
    return out_messages, new_prefetch if new_prefetch else prefetch_result, req
