"""
飞书云文档同步：tenant_access_token、create / update by document_id。

用途：
- 流程文档（process_doc）出站同步
- 1.2.4.b 汇报定稿镜像（仅 finalized；草稿禁止调用）

需配置 FEISHU_APP_ID、FEISHU_APP_SECRET；可选 FEISHU_DOC_FOLDER_TOKEN、
FEISHU_MANAGEMENT_OPEN_IDS（submit 时扩可见范围）。
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

import httpx

from backend.config import settings

logger = logging.getLogger(__name__)

FEISHU_BASE = "https://open.feishu.cn/open-apis"
TOKEN_URL = f"{FEISHU_BASE}/auth/v3/tenant_access_token/internal"
DOCX_CREATE_URL = f"{FEISHU_BASE}/docx/v1/documents"
# 单次写入文本长度上限（飞书块内容不宜过长）
MAX_BODY_LENGTH = 8000
# 单块保守上限（API 对 text_run 有长度限制）
_CHUNK_SIZE = 3500
# 创建嵌套块单次上限
_DESCENDANT_BATCH = 800

_HEADING_RE = re.compile(r"^(#{1,9})\s+(.+?)\s*$")
_BULLET_RE = re.compile(r"^([-*+])\s+(.+?)\s*$")
_ORDERED_RE = re.compile(r"^(\d+)[.)]\s+(.+?)\s*$")
_TABLE_SEP_RE = re.compile(r"^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$")
_BOLD_SPLIT_RE = re.compile(r"(\*\*[^*]+\*\*)")


def _doc_url(document_id: str) -> str:
    did = (document_id or "").strip()
    return f"https://feishu.cn/docx/{did}"


def _get_tenant_access_token() -> str:
    resp = httpx.post(
        TOKEN_URL,
        json={"app_id": settings.feishu_app_id, "app_secret": settings.feishu_app_secret},
        timeout=10.0,
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") != 0:
        raise ValueError(data.get("msg", "获取飞书 token 失败"))
    return data["tenant_access_token"]


def _auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json; charset=utf-8"}


def _trim_body(body: str) -> str:
    raw = body or ""
    if len(raw) <= MAX_BODY_LENGTH:
        return raw
    return raw[:MAX_BODY_LENGTH] + "\n\n（内容已截断）"


def _chunk_text(body: str) -> list[str]:
    text = _trim_body(body)
    if not text:
        return ["（空）"]
    chunks: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        chunks.append(text[i : i + _CHUNK_SIZE])
        i += _CHUNK_SIZE
    return chunks


def parse_inline_text_elements(text: str) -> list[dict[str, Any]]:
    """把行内 Markdown（当前仅 **加粗**）拆成飞书 text_run elements。"""
    raw = text or ""
    if not raw:
        return [{"text_run": {"content": ""}}]
    parts = _BOLD_SPLIT_RE.split(raw)
    out: list[dict[str, Any]] = []
    for part in parts:
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) >= 4:
            content = part[2:-2]
            if content:
                out.append(
                    {
                        "text_run": {
                            "content": content,
                            "text_element_style": {"bold": True},
                        }
                    }
                )
            continue
        out.append({"text_run": {"content": part}})
    return out or [{"text_run": {"content": raw}}]


def _text_elements_payload(text: str) -> dict[str, Any]:
    return {"elements": parse_inline_text_elements(text)}


def _split_table_row(line: str) -> list[str]:
    s = (line or "").strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [c.strip() for c in s.split("|")]


def _is_table_separator(line: str) -> bool:
    return bool(_TABLE_SEP_RE.match((line or "").strip()))


def _looks_like_table_row(line: str) -> bool:
    s = (line or "").strip()
    return "|" in s and not _is_table_separator(s)


_CROSS_SECTION_TITLES = frozenset({"## 跨期/待办", "## 跨期／待办"})
_OWNER_TAIL_RE = re.compile(r"（负责人[：:]([^）]+)）\s*$")
_GFM_TABLE_HINT_RE = re.compile(r"\|.+\|.+\n\|\s*:?-{3,}", re.M)
# 飞书创建 table 未设 column_width 时默认每列约 100px → 狭长换行多。
# 第3周人工表实测总宽 700px（[330,150,220]）；镜像对齐该可用页宽。
_FEISHU_TABLE_TARGET_WIDTH_PX = 700
_FEISHU_TABLE_MIN_COL_WIDTH_PX = 80


def _escape_pipe_cell(text: str) -> str:
    return (text or "").replace("|", "\\|").strip()


def compute_feishu_table_column_widths(
    rows: list[list[str]],
    col_size: int | None = None,
) -> list[int]:
    """
    按单元格文本长度比例分配列宽，使总和贴近可用页宽（默认 700px）。
    列宽单位 px；每列不低于 _FEISHU_TABLE_MIN_COL_WIDTH_PX。
    """
    if not rows:
        n = int(col_size or 0)
        if n <= 0:
            return []
        base = _FEISHU_TABLE_TARGET_WIDTH_PX // n
        widths = [max(_FEISHU_TABLE_MIN_COL_WIDTH_PX, base)] * n
    else:
        n = int(col_size if col_size is not None else max(len(r) for r in rows))
        if n <= 0:
            return []
        weights: list[int] = []
        for c in range(n):
            maxlen = 1
            for r in rows:
                cell = r[c] if c < len(r) else ""
                maxlen = max(maxlen, max(1, len(cell or "")))
            weights.append(maxlen)
        total_w = sum(weights) or n
        widths = [
            max(
                _FEISHU_TABLE_MIN_COL_WIDTH_PX,
                int(round(_FEISHU_TABLE_TARGET_WIDTH_PX * w / total_w)),
            )
            for w in weights
        ]

    # 微调使总和 == 目标宽（在不低于最小值的前提下）
    diff = _FEISHU_TABLE_TARGET_WIDTH_PX - sum(widths)
    if diff != 0 and widths:
        # 优先调整最长列
        order = sorted(range(len(widths)), key=lambda i: widths[i], reverse=True)
        i = 0
        guard = 0
        while diff != 0 and guard < 10000:
            idx = order[i % len(order)]
            if diff > 0:
                widths[idx] += 1
                diff -= 1
            else:
                if widths[idx] > _FEISHU_TABLE_MIN_COL_WIDTH_PX:
                    widths[idx] -= 1
                    diff += 1
                else:
                    # 该列已到底，跳过
                    pass
            i += 1
            guard += 1
            if diff < 0 and all(w <= _FEISHU_TABLE_MIN_COL_WIDTH_PX for w in widths):
                break
    return widths


def _parse_cross_bullet_to_row(bullet: str) -> tuple[str, str] | None:
    """
    将跨期 bullet 解析为两列 (事项, 说明)。
    说明合入计划时点与负责人；仅接受「…（负责人：x）」尾缀。
    无法可靠解析时返回 None（宁可不建表）。
    """
    raw = (bullet or "").strip()
    if not raw:
        return None
    m = _OWNER_TAIL_RE.search(raw)
    if not m:
        return None
    owner = m.group(1).strip()
    if not owner:
        return None
    rest = raw[: m.start()].strip()
    for sep in ("：", ":"):
        if sep in rest:
            item, plan = rest.split(sep, 1)
            item_s, plan_s = item.strip(), plan.strip()
            if item_s:
                if plan_s:
                    return item_s, f"{plan_s}（负责人：{owner}）"
                return item_s, f"负责人：{owner}"
    if not rest:
        return None
    return rest, f"负责人：{owner}"


def prepare_work_report_markdown_for_feishu(markdown_body: str) -> str:
    """
    镜像写入前预处理（不回写 KB）：
    - 已有 GFM/管道表：原样保留，由块转换严格按行列映射；
    - 「跨期/待办」下全是可解析 bullet：升成两列（事项 | 说明），
      说明含计划时点与负责人；
    - 无法可靠推断列：保持 bullet，禁止瞎转成错表。
    """
    text = (markdown_body or "").replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        return text
    lines = text.split("\n")
    out: list[str] = []
    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]
        stripped = line.strip()
        if stripped not in _CROSS_SECTION_TITLES:
            out.append(line)
            i += 1
            continue

        out.append(line)
        i += 1
        section_buf: list[str] = []
        bullets: list[str] = []
        saw_non_bullet = False
        while i < n:
            s = lines[i].strip()
            if s.startswith("## "):
                break
            section_buf.append(lines[i])
            if not s:
                i += 1
                continue
            bm = _BULLET_RE.match(s)
            if bm:
                bullets.append(bm.group(2).strip())
            else:
                saw_non_bullet = True
            i += 1

        section_text = "\n".join(section_buf)
        # 节内已有管道表 → 不改写
        if _GFM_TABLE_HINT_RE.search(section_text) or any(
            _looks_like_table_row(x.strip()) for x in section_buf if x.strip()
        ):
            out.extend(section_buf)
            continue
        if saw_non_bullet or not bullets:
            out.extend(section_buf)
            continue

        parsed_rows: list[tuple[str, str]] = []
        ok = True
        for b in bullets:
            row = _parse_cross_bullet_to_row(b)
            if row is None:
                ok = False
                break
            parsed_rows.append(row)
        if not ok:
            out.extend(section_buf)
            continue

        out.append("")
        out.append("| 事项 | 说明 |")
        out.append("| --- | --- |")
        for item, detail in parsed_rows:
            out.append(
                f"| {_escape_pipe_cell(item)} | {_escape_pipe_cell(detail)} |"
            )
        out.append("")
    return "\n".join(out)


class _BlockBuilder:
    """生成 create-descendant 所需的临时 block_id / descendants / children_id。"""

    def __init__(self) -> None:
        self._n = 0
        self.children_id: list[str] = []
        self.descendants: list[dict[str, Any]] = []

    def _id(self, prefix: str = "b") -> str:
        self._n += 1
        return f"{prefix}{self._n}"

    def add_leaf(
        self,
        *,
        block_type: int,
        key: str,
        text: str,
        first_level: bool = True,
    ) -> str:
        bid = self._id(key[:2] if key else "b")
        block: dict[str, Any] = {
            "block_id": bid,
            "block_type": block_type,
            key: _text_elements_payload(text),
            "children": [],
        }
        self.descendants.append(block)
        if first_level:
            self.children_id.append(bid)
        return bid

    def add_table(self, rows: list[list[str]], *, header_row: bool = True) -> str:
        if not rows:
            return self.add_leaf(block_type=2, key="text", text="（空表）")
        col_size = max(len(r) for r in rows)
        norm: list[list[str]] = []
        for r in rows:
            cells = list(r) + [""] * (col_size - len(r))
            norm.append(cells[:col_size])
        row_size = len(norm)
        table_id = self._id("tbl")
        cell_ids: list[str] = []
        for r in norm:
            for cell_text in r:
                cell_id = self._id("td")
                text_id = self._id("tt")
                cell_ids.append(cell_id)
                self.descendants.append(
                    {
                        "block_id": cell_id,
                        "block_type": 32,
                        "table_cell": {},
                        "children": [text_id],
                    }
                )
                self.descendants.append(
                    {
                        "block_id": text_id,
                        "block_type": 2,
                        "text": _text_elements_payload(cell_text),
                        "children": [],
                    }
                )
        table_prop: dict[str, Any] = {
            "row_size": row_size,
            "column_size": col_size,
            # 必须显式列宽，否则飞书默认 ~100px/列，表格狭长、换行过多
            "column_width": compute_feishu_table_column_widths(norm, col_size),
        }
        if header_row:
            table_prop["header_row"] = True
        self.descendants.append(
            {
                "block_id": table_id,
                "block_type": 31,
                "table": {"property": table_prop},
                "children": cell_ids,
            }
        )
        self.children_id.append(table_id)
        return table_id


def markdown_to_feishu_descendant_payload(markdown_body: str) -> dict[str, Any]:
    """
    将汇报 Markdown 转为飞书「创建嵌套块」请求体片段。

    支持：`#`…`######` 标题、`-`/`*` 无序、`1.` 有序、`**加粗**`、GFM/管道表。
    返回 {"children_id": [...], "descendants": [...], "index": -1}。
    """
    text = _trim_body(markdown_body).replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n")
    b = _BlockBuilder()
    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]
        stripped = line.strip()
        if not stripped:
            i += 1
            continue

        # GFM / 管道表：当前行像表头，下一行是分隔行
        if (
            _looks_like_table_row(stripped)
            and i + 1 < n
            and _is_table_separator(lines[i + 1].strip())
        ):
            rows: list[list[str]] = [_split_table_row(stripped)]
            i += 2
            while i < n and _looks_like_table_row(lines[i].strip()):
                rows.append(_split_table_row(lines[i].strip()))
                i += 1
            b.add_table(rows, header_row=True)
            continue

        hm = _HEADING_RE.match(stripped)
        if hm:
            level = len(hm.group(1))
            title = hm.group(2).strip()
            # block_type: heading1=3 … heading9=11
            bt = 2 + level
            key = f"heading{level}"
            b.add_leaf(block_type=bt, key=key, text=title)
            i += 1
            continue

        bm = _BULLET_RE.match(stripped)
        if bm:
            b.add_leaf(block_type=12, key="bullet", text=bm.group(2).strip())
            i += 1
            continue

        om = _ORDERED_RE.match(stripped)
        if om:
            b.add_leaf(block_type=13, key="ordered", text=om.group(2).strip())
            i += 1
            continue

        # 纯加粗行（如 **资金计划**）→ text + bold，避免残留 **
        b.add_leaf(block_type=2, key="text", text=stripped)
        i += 1

    if not b.descendants:
        b.add_leaf(block_type=2, key="text", text="（空）")

    return {"children_id": b.children_id, "descendants": b.descendants, "index": -1}


def _text_children_payload(chunks: list[str], *, index: int = -1) -> dict[str, Any]:
    children = []
    for chunk in chunks:
        children.append(
            {
                "block_type": 2,  # text
                "text": {
                    "elements": [{"text_run": {"content": chunk}}],
                },
            }
        )
    return {"children": children, "index": index}


def _post_descendant_batches(
    token: str,
    document_id: str,
    payload: dict[str, Any],
) -> bool:
    """按批调用创建嵌套块；成功返回 True。"""
    headers = _auth_headers(token)
    url = (
        f"{FEISHU_BASE}/docx/v1/documents/{document_id}/blocks/{document_id}/descendant"
    )
    children_id: list[str] = list(payload.get("children_id") or [])
    descendants: list[dict[str, Any]] = list(payload.get("descendants") or [])
    if not children_id or not descendants:
        return False

    # 按一级块切批，保证每批 descendants 含完整子树且 ≤ 上限
    id_to_block = {str(b.get("block_id")): b for b in descendants if isinstance(b, dict)}

    def _collect_subtree(root_id: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        stack = [root_id]
        seen: set[str] = set()
        while stack:
            cur = stack.pop()
            if cur in seen:
                continue
            seen.add(cur)
            blk = id_to_block.get(cur)
            if not blk:
                continue
            out.append(blk)
            for cid in reversed(list(blk.get("children") or [])):
                stack.append(str(cid))
        return out

    batches: list[tuple[list[str], list[dict[str, Any]]]] = []
    cur_ids: list[str] = []
    cur_blocks: list[dict[str, Any]] = []
    for cid in children_id:
        sub = _collect_subtree(cid)
        if cur_blocks and len(cur_blocks) + len(sub) > _DESCENDANT_BATCH:
            batches.append((cur_ids, cur_blocks))
            cur_ids, cur_blocks = [], []
        cur_ids.append(cid)
        cur_blocks.extend(sub)
    if cur_ids:
        batches.append((cur_ids, cur_blocks))

    last_err = ""
    for batch_ids, batch_blocks in batches:
        body = {
            "index": -1,
            "children_id": batch_ids,
            "descendants": batch_blocks,
        }
        resp = httpx.post(
            url,
            headers=headers,
            params={"document_revision_id": -1},
            json=body,
            timeout=30.0,
        )
        try:
            data = resp.json()
        except Exception:
            data = {}
        if not (resp.status_code == 200 and data.get("code") == 0):
            last_err = resp.text
            logger.warning("飞书嵌套块写入失败: %s", last_err[:800])
            return False
    return True


def _append_body_blocks(token: str, document_id: str, body: str) -> None:
    """
    向根块追加正文：优先 Markdown→结构化块（标题/加粗/列表/表格），
    失败再回退纯 text（创建已成功时仍返回链接）。
    """
    headers = _auth_headers(token)
    structured = markdown_to_feishu_descendant_payload(body)
    if _post_descendant_batches(token, document_id, structured):
        return

    # 回退：整篇纯 text（旧行为；可能露出 #/**）
    chunks = _chunk_text(body)
    payloads = [
        _text_children_payload(chunks, index=-1),
        {
            "children": [
                {
                    "block_type": "text",
                    "text": {
                        "elements": [{"type": "textRun", "text_run": {"content": c}}]
                    },
                }
                for c in chunks
            ],
            "index": -1,
        },
    ]
    block_url = f"{FEISHU_BASE}/docx/v1/documents/{document_id}/blocks/{document_id}/children"
    last_err = ""
    for payload in payloads:
        block_resp = httpx.post(block_url, headers=headers, json=payload, timeout=20.0)
        try:
            data = block_resp.json()
        except Exception:
            data = {}
        if block_resp.status_code == 200 and data.get("code") == 0:
            logger.warning("飞书结构化块写入失败，已回退纯 text")
            return
        last_err = block_resp.text
    logger.warning("飞书文档正文写入失败: %s", last_err)


def _list_root_child_ids(token: str, document_id: str) -> list[str]:
    headers = _auth_headers(token)
    url = f"{FEISHU_BASE}/docx/v1/documents/{document_id}/blocks/{document_id}/children"
    resp = httpx.get(url, headers=headers, params={"page_size": 500}, timeout=15.0)
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") != 0:
        raise ValueError(data.get("msg", "列出飞书文档块失败"))
    items = (data.get("data") or {}).get("items") or []
    out: list[str] = []
    for it in items:
        if not isinstance(it, dict):
            continue
        bid = str(it.get("block_id") or "").strip()
        if bid and bid != document_id:
            out.append(bid)
    return out


def _clear_root_children(token: str, document_id: str) -> None:
    """清空根块下子块，便于按 document_id 整篇替换正文（Spike S2）。"""
    child_ids = _list_root_child_ids(token, document_id)
    if not child_ids:
        return
    headers = _auth_headers(token)
    # 优先按索引区间批量删除
    # httpx>=0.28：Client.delete() 不再接受 json=；用 request + content 传 body
    url = (
        f"{FEISHU_BASE}/docx/v1/documents/{document_id}/blocks/{document_id}/children/batch_delete"
    )
    resp = httpx.request(
        "DELETE",
        url,
        headers=headers,
        content=json.dumps({"start_index": 0, "end_index": len(child_ids)}).encode(
            "utf-8"
        ),
        timeout=20.0,
    )
    try:
        data = resp.json()
    except Exception:
        data = {}
    if resp.status_code == 200 and data.get("code") == 0:
        return
    # 回退：逐块删除
    for bid in child_ids:
        del_url = f"{FEISHU_BASE}/docx/v1/documents/{document_id}/blocks/{bid}"
        dresp = httpx.delete(del_url, headers=headers, timeout=15.0)
        if dresp.status_code not in (200, 204):
            logger.warning("删除飞书块失败 %s: %s", bid, dresp.text)


def _create_doc_with_content(token: str, title: str, body: str) -> dict[str, str]:
    """创建一篇 docx 文档并写入标题与正文。返回含 document_id、url 的 dict。"""
    headers = _auth_headers(token)
    create_payload: dict[str, Any] = {"title": title or "流程文档"}
    if settings.feishu_doc_folder_token:
        create_payload["folder_token"] = settings.feishu_doc_folder_token
    create_resp = httpx.post(DOCX_CREATE_URL, headers=headers, json=create_payload, timeout=15.0)
    create_resp.raise_for_status()
    create_data = create_resp.json()
    if create_data.get("code") != 0:
        raise ValueError(create_data.get("msg", "创建飞书文档失败"))
    doc = create_data.get("data", {}) or {}
    # 新版 API 可能包在 document 下
    document = doc.get("document") if isinstance(doc.get("document"), dict) else doc
    document_id = str(document.get("document_id") or doc.get("document_id") or "").strip()
    if not document_id:
        raise ValueError("飞书返回无 document_id")
    _append_body_blocks(token, document_id, body)
    return {"document_id": document_id, "url": _doc_url(document_id)}


def update_doc_by_document_id(document_id: str, title: str, body: str) -> dict[str, str]:
    """
    按 document_id 替换正文（清空根子块后追加）。
    title 保留作审计字段；飞书 page 标题更新为 best-effort（失败不阻断）。
    """
    if not settings.feishu_configured:
        raise ValueError("飞书未配置，请设置 FEISHU_APP_ID、FEISHU_APP_SECRET")
    did = (document_id or "").strip()
    if not did:
        raise ValueError("document_id_required")
    token = _get_tenant_access_token()
    _clear_root_children(token, did)
    _append_body_blocks(token, did, body)
    # best-effort 改标题：部分租户权限不足时忽略
    try:
        headers = _auth_headers(token)
        # 无稳定官方改标题接口时跳过；保留参数供未来扩展
        _ = title
        _ = headers
    except Exception:
        logger.debug("飞书改标题跳过", exc_info=True)
    return {"document_id": did, "url": _doc_url(did)}


def sync_doc_to_feishu(title: str, markdown_body: str) -> dict[str, str]:
    """
    将流程文档同步到飞书云文档（始终新建）。
    返回 {"url": "https://...", "document_id": "..."} 或抛错。
    """
    if not settings.feishu_configured:
        raise ValueError("飞书未配置，请设置 FEISHU_APP_ID、FEISHU_APP_SECRET")
    token = _get_tenant_access_token()
    return _create_doc_with_content(token, title or "标准财务流程文档", markdown_body)


def upsert_doc_to_feishu(
    title: str,
    markdown_body: str,
    *,
    document_id: str | None = None,
) -> dict[str, str]:
    """
    定稿镜像：有 document_id 则 update，否则 create。
    更新失败时不自动新建（避免散落文档）；由调用方决定重试或清空后重建。
    """
    if not settings.feishu_configured:
        raise ValueError("飞书未配置，请设置 FEISHU_APP_ID、FEISHU_APP_SECRET")
    did = (document_id or "").strip() or None
    if did:
        return update_doc_by_document_id(did, title or "汇报", markdown_body)
    token = _get_tenant_access_token()
    return _create_doc_with_content(token, title or "汇报", markdown_body)


def share_doc_with_open_ids(
    document_id: str,
    open_ids: list[str],
    *,
    perm: str = "view",
) -> dict[str, Any]:
    """
    submit 时扩飞书可见范围（镜像，非权威源）。
    open_ids 为空则 no-op。
    """
    if not settings.feishu_configured:
        raise ValueError("飞书未配置")
    did = (document_id or "").strip()
    ids = [str(x).strip() for x in (open_ids or []) if str(x).strip()]
    if not did or not ids:
        return {"ok": True, "shared": 0, "skipped": True}
    token = _get_tenant_access_token()
    headers = _auth_headers(token)
    shared = 0
    errors: list[str] = []
    for oid in ids:
        url = f"{FEISHU_BASE}/drive/v1/permissions/{did}/members"
        resp = httpx.post(
            url,
            headers=headers,
            params={"type": "docx"},
            json={"member_type": "openid", "member_id": oid, "perm": perm},
            timeout=15.0,
        )
        try:
            data = resp.json()
        except Exception:
            data = {}
        if resp.status_code == 200 and data.get("code") == 0:
            shared += 1
        else:
            errors.append(f"{oid}:{data.get('msg') or resp.text}")
    return {"ok": not errors, "shared": shared, "errors": errors}


def management_open_ids_from_settings() -> list[str]:
    raw = (getattr(settings, "feishu_management_open_ids", None) or "") or ""
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    return [p.strip() for p in str(raw).split(",") if p.strip()]


def delete_doc_from_feishu(document_id: str) -> dict[str, Any]:
    """
    删除飞书云文档（drive file）。用于汇报删除 / 测试 purge。
    永不抛致命：返回 status ok|failed|skipped。
    """
    did = (document_id or "").strip()
    if not did:
        return {"status": "skipped", "document_id": None, "error": "document_id_required"}
    if not settings.feishu_configured:
        return {"status": "skipped", "document_id": did, "error": "feishu_not_configured"}
    try:
        token = _get_tenant_access_token()
        headers = _auth_headers(token)
        url = f"{FEISHU_BASE}/drive/v1/files/{did}"
        resp = httpx.delete(url, headers=headers, params={"type": "docx"}, timeout=20.0)
        try:
            data = resp.json()
        except Exception:
            data = {}
        if resp.status_code in (200, 204) and (data.get("code") in (0, None) or resp.status_code == 204):
            return {"status": "ok", "document_id": did, "error": None}
        # 已删 / 不存在：当作成功，避免 purge 卡死
        msg = str(data.get("msg") or resp.text or "")[:500]
        code = data.get("code")
        if code in (1061003, 1061007, 1770032) or "not found" in msg.lower() or "deleted" in msg.lower():
            return {"status": "ok", "document_id": did, "error": None, "already_gone": True}
        logger.warning("删除飞书文档失败 %s: %s", did, msg)
        return {"status": "failed", "document_id": did, "error": msg or f"http_{resp.status_code}"}
    except Exception as e:
        logger.warning("删除飞书文档异常 %s: %s", did, e, exc_info=True)
        return {"status": "failed", "document_id": did, "error": str(e)[:500]}


def list_feishu_folder_files(
    folder_token: str | None = None,
    *,
    page_size: int = 200,
) -> list[dict[str, Any]]:
    """列出云盘文件夹下文件（name/token/type/created_time）。未配置则空列表。"""
    if not settings.feishu_configured:
        return []
    ft = (folder_token or getattr(settings, "feishu_doc_folder_token", None) or "").strip()
    if not ft:
        return []
    token = _get_tenant_access_token()
    headers = _auth_headers(token)
    out: list[dict[str, Any]] = []
    page_token: str | None = None
    while True:
        params: dict[str, Any] = {"folder_token": ft, "page_size": min(int(page_size) or 200, 200)}
        if page_token:
            params["page_token"] = page_token
        resp = httpx.get(f"{FEISHU_BASE}/drive/v1/files", headers=headers, params=params, timeout=30.0)
        resp.raise_for_status()
        data = resp.json()
        if data.get("code") != 0:
            raise ValueError(data.get("msg", "列出飞书文件夹失败"))
        items = (data.get("data") or {}).get("files") or []
        for it in items:
            if not isinstance(it, dict):
                continue
            tok = str(it.get("token") or it.get("file_token") or "").strip()
            if not tok:
                continue
            out.append(
                {
                    "name": str(it.get("name") or ""),
                    "token": tok,
                    "type": str(it.get("type") or ""),
                    "created_time": it.get("created_time"),
                    "modified_time": it.get("modified_time"),
                }
            )
        if not (data.get("data") or {}).get("has_more"):
            break
        page_token = (data.get("data") or {}).get("next_page_token")
        if not page_token:
            break
    return out


def mirror_work_report_to_feishu(
    *,
    title: str,
    body_md: str,
    document_id: str | None = None,
) -> dict[str, Any]:
    """
    汇报定稿镜像入口。永不抛到调用方致命路径：返回 status。
    status: ok | failed | skipped
    """
    if not settings.feishu_configured:
        return {
            "status": "skipped",
            "document_id": (document_id or "").strip() or None,
            "url": None,
            "error": "feishu_not_configured",
        }
    try:
        body_for_feishu = prepare_work_report_markdown_for_feishu(body_md or "")
        result = upsert_doc_to_feishu(
            title or "汇报",
            body_for_feishu,
            document_id=document_id,
        )
        return {
            "status": "ok",
            "document_id": result.get("document_id"),
            "url": result.get("url"),
            "error": None,
        }
    except Exception as e:
        logger.warning("汇报飞书镜像失败: %s", e, exc_info=True)
        return {
            "status": "failed",
            "document_id": (document_id or "").strip() or None,
            "url": _doc_url(document_id) if (document_id or "").strip() else None,
            "error": str(e)[:500],
        }
