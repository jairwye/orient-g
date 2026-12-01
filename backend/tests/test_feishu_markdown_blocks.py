"""Markdown → 飞书 docx blocks（定稿镜像格式对齐第3周观感）。"""

from __future__ import annotations

from backend.services.feishu_sync import (
    _FEISHU_TABLE_TARGET_WIDTH_PX,
    compute_feishu_table_column_widths,
    markdown_to_feishu_descendant_payload,
    parse_inline_text_elements,
    prepare_work_report_markdown_for_feishu,
)


def _by_type(blocks: list[dict], bt: int) -> list[dict]:
    return [b for b in blocks if b.get("block_type") == bt]


def _table_grid(payload: dict) -> tuple[dict, list[list[str]]]:
    """返回 (table_prop, 行优先二维单元格文本)。"""
    blocks = payload["descendants"]
    by_id = {b["block_id"]: b for b in blocks}
    tables = _by_type(blocks, 31)
    assert len(tables) == 1
    tbl = tables[0]
    prop = tbl["table"]["property"]
    row_size = int(prop["row_size"])
    col_size = int(prop["column_size"])
    grid: list[list[str]] = []
    cells = tbl["children"]
    assert len(cells) == row_size * col_size
    idx = 0
    for _r in range(row_size):
        row: list[str] = []
        for _c in range(col_size):
            cell = by_id[cells[idx]]
            idx += 1
            texts: list[str] = []
            for tid in cell.get("children") or []:
                tb = by_id[tid]
                for el in (tb.get("text") or {}).get("elements") or []:
                    texts.append((el.get("text_run") or {}).get("content") or "")
            row.append("".join(texts))
        grid.append(row)
    return prop, grid


def test_headings_h1_h2_become_heading_blocks():
    md = "# 总标题\n\n## 本期进展\n\n正文一行"
    payload = markdown_to_feishu_descendant_payload(md)
    blocks = payload["descendants"]
    h1 = _by_type(blocks, 3)
    h2 = _by_type(blocks, 4)
    assert len(h1) == 1
    assert h1[0]["heading1"]["elements"][0]["text_run"]["content"] == "总标题"
    assert len(h2) == 1
    assert h2[0]["heading2"]["elements"][0]["text_run"]["content"] == "本期进展"
    assert "children_id" in payload
    assert set(payload["children_id"]).issubset({b["block_id"] for b in blocks})
    # first-level only: no nested table cells in children_id
    assert all(b["block_id"] in payload["children_id"] for b in h1 + h2)


def test_bold_inline_parsed_without_asterisks():
    els = parse_inline_text_elements("前缀 **加粗段** 后缀")
    texts = [(e["text_run"]["content"], e["text_run"].get("text_element_style", {}).get("bold")) for e in els]
    assert texts == [("前缀 ", None), ("加粗段", True), (" 后缀", None)]
    # 裸 ** 不得残留
    joined = "".join(e["text_run"]["content"] for e in els)
    assert "**" not in joined


def test_bullet_lines_become_bullet_blocks():
    md = "## 问题与风险\n- 风险甲\n- 风险乙"
    blocks = markdown_to_feishu_descendant_payload(md)["descendants"]
    bullets = _by_type(blocks, 12)
    assert len(bullets) == 2
    assert bullets[0]["bullet"]["elements"][0]["text_run"]["content"] == "风险甲"
    assert bullets[1]["bullet"]["elements"][0]["text_run"]["content"] == "风险乙"


def test_gfm_pipe_table_becomes_table_with_cells():
    md = (
        "## 跨期/待办\n\n"
        "| 事项 | 负责人 | 截止 |\n"
        "| --- | --- | --- |\n"
        "| 退伙签署 | A | 下周一 |\n"
        "| 税务回函 | B | 下周三 |\n"
    )
    payload = markdown_to_feishu_descendant_payload(md)
    blocks = payload["descendants"]
    tables = _by_type(blocks, 31)
    cells = _by_type(blocks, 32)
    assert len(tables) == 1
    prop = tables[0]["table"]["property"]
    assert prop["row_size"] == 3
    assert prop["column_size"] == 3
    assert prop.get("header_row") is True
    assert "merge_info" not in prop  # 只读字段，创建时禁止带
    widths = prop.get("column_width")
    assert isinstance(widths, list) and len(widths) == 3
    assert sum(widths) == _FEISHU_TABLE_TARGET_WIDTH_PX
    assert all(isinstance(w, int) and w >= 80 for w in widths)
    assert len(cells) == 9
    # 单元格内至少有一个 text 子块
    text_blocks = _by_type(blocks, 2)
    cell_texts = [
        b["text"]["elements"][0]["text_run"]["content"]
        for b in text_blocks
        if b["block_id"] not in payload["children_id"]
    ]
    assert "退伙签署" in cell_texts
    assert "税务回函" in cell_texts
    # children_id 仅一级：heading + table，不含 cell
    assert len(payload["children_id"]) == 2
    assert tables[0]["block_id"] in payload["children_id"]
    for c in cells:
        assert c["block_id"] not in payload["children_id"]


def test_week2_style_md_has_no_raw_hashes_or_stars_in_text_runs():
    """对齐第2周裸 MD 原文：标题/加粗/列表不得整段塞进一个 text。"""
    md = (
        "## 本期进展\n"
        "**资金计划与往来账管理**\n"
        "- 资金计划-2610 按既定口径推进\n"
        "\n"
        "## 跨期/待办\n"
        "| 事项 | 负责人 |\n"
        "| --- | --- |\n"
        "| 退伙协议签署 | fin_pro01_member01 |\n"
    )
    payload = markdown_to_feishu_descendant_payload(md)
    blocks = payload["descendants"]
    assert len(_by_type(blocks, 4)) >= 2
    assert len(_by_type(blocks, 12)) >= 1
    assert len(_by_type(blocks, 31)) == 1
    # 任意 text_run 内容不得以 # 开头或含未解析 **
    for b in blocks:
        for key in ("text", "heading1", "heading2", "heading3", "bullet", "ordered"):
            node = b.get(key)
            if not isinstance(node, dict):
                continue
            for el in node.get("elements") or []:
                tr = el.get("text_run") or {}
                content = tr.get("content") or ""
                assert not content.lstrip().startswith("#"), content
                assert "**" not in content, content


def test_gfm_pipe_table_cells_keep_row_col_alignment():
    """GFM 管道表必须严格按行列映射，禁止列错位/单元格串行。"""
    md = (
        "## 跨期/待办\n\n"
        "| 事项 | 负责人 | 计划时点 |\n"
        "| --- | --- | --- |\n"
        "| 退伙协议签署 | alice | 下周一 |\n"
        "| 税务回函 | bob | 下周三 |\n"
        "| 竞品拆解 | carol | 下期前 |\n"
    )
    prop, grid = _table_grid(markdown_to_feishu_descendant_payload(md))
    assert prop["row_size"] == 4
    assert prop["column_size"] == 3
    assert grid[0] == ["事项", "负责人", "计划时点"]
    assert grid[1] == ["退伙协议签署", "alice", "下周一"]
    assert grid[2] == ["税务回函", "bob", "下周三"]
    assert grid[3] == ["竞品拆解", "carol", "下期前"]
    # 防串行：负责人列不得混入事项文案
    assert all(grid[r][1] in {"负责人", "alice", "bob", "carol"} for r in range(4))
    assert "下周一" not in grid[1][0]
    assert "alice" not in grid[1][0]


def test_cross_bullets_promote_to_two_columns_with_full_width():
    """
    跨期 bullet → 两列「事项 | 说明」（说明含时点与负责人）；
    且 column_width 总和占满可用页宽（对齐第3周 ~700px），避免默认 100px 窄列。
    """
    md = (
        "## 跨期/待办\n"
        "- 退伙协议在职合伙人签署：下周一前完成邀约、签署，决定协议最终生效与分红落地"
        "（负责人：fin_pro01_member01）\n"
        "- 税务回函：下周三前完成跟进（负责人：fin_pro01_member02）\n"
        "- 竞品财报拆解：下期前完成拆解并输出口径对照表（负责人：example_lead）\n"
    )
    prepared = prepare_work_report_markdown_for_feishu(md)
    prop, grid = _table_grid(markdown_to_feishu_descendant_payload(prepared))
    assert prop["column_size"] == 2
    assert grid[0] == ["事项", "说明"]
    assert grid[1][0] == "退伙协议在职合伙人签署"
    assert "下周一前完成邀约" in grid[1][1]
    assert "fin_pro01_member01" in grid[1][1]
    assert grid[2][0] == "税务回函"
    assert "下周三前完成跟进" in grid[2][1]
    assert "fin_pro01_member02" in grid[2][1]
    assert grid[3][0] == "竞品财报拆解"
    assert "example_lead" in grid[3][1]
    # 不再强制三列
    flat = [c for row in grid for c in row]
    assert "计划时点" not in flat
    widths = prop.get("column_width")
    assert isinstance(widths, list) and len(widths) == 2
    assert sum(widths) == _FEISHU_TABLE_TARGET_WIDTH_PX
    assert all(w >= 80 for w in widths)
    # 说明列通常更长 → 宽度应 ≥ 事项列
    assert widths[1] >= widths[0]


def test_compute_column_widths_fills_page_and_respects_ratio():
    rows = [
        ["事项", "说明"],
        ["短", "这是一段很长很长的说明文字用于拉宽第二列"],
    ]
    widths = compute_feishu_table_column_widths(rows, 2)
    assert len(widths) == 2
    assert sum(widths) == _FEISHU_TABLE_TARGET_WIDTH_PX
    assert widths[1] > widths[0]
    # 均分兜底：空表
    even = compute_feishu_table_column_widths([], 2)
    assert even == [350, 350]


def test_cross_bullets_without_owner_stay_bullets_not_wrong_table():
    """无法可靠推断列时保持 bullet，宁可不建表也不错位。"""
    md = (
        "## 跨期/待办\n"
        "- 下周重点推进海南对账\n"
        "- 继续跟进税务回函\n"
    )
    prepared = prepare_work_report_markdown_for_feishu(md)
    payload = markdown_to_feishu_descendant_payload(prepared)
    assert _by_type(payload["descendants"], 31) == []
    bullets = _by_type(payload["descendants"], 12)
    assert len(bullets) == 2


def test_existing_gfm_cross_table_not_rewritten_by_prepare():
    md = (
        "## 跨期/待办\n\n"
        "| 事项 | 负责人 | 计划时点 |\n"
        "| --- | --- | --- |\n"
        "| 已有表项 | 甲 | 本周 |\n"
    )
    prepared = prepare_work_report_markdown_for_feishu(md)
    assert prepared == md
    _, grid = _table_grid(markdown_to_feishu_descendant_payload(prepared))
    assert grid[1] == ["已有表项", "甲", "本周"]
