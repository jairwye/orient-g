"""历史查阅：period 优先于 folder RAG，禁止把其它日的「完成对账」冒充目标日。"""

from __future__ import annotations

from backend.services.work_report_history_lookup import (
    build_history_period_authority,
    chunk_matches_requested_period,
    extract_requested_report_period,
    filter_evidence_for_dated_history,
    resolve_period_matching_doc_ids,
)


def test_extract_iso_and_chinese_day_period():
    assert extract_requested_report_period("2026-10-29 的日报内容") == "2026-10-29"
    assert extract_requested_report_period("10月29的日报写了些啥", default_year=2026) == "2026-10-29"
    assert extract_requested_report_period("10月29日日报写了什么", default_year=2026) == "2026-10-29"
    assert extract_requested_report_period("看看上周周报写了啥") is None
    assert extract_requested_report_period("继续写日报") is None


def test_chunk_must_carry_matching_period_label():
    assert chunk_matches_requested_period(
        "2026-10-29",
        title="个人日报 2026-10-29",
        excerpt="## 本期进展\n- 追合伙人意见",
    )
    assert chunk_matches_requested_period(
        "2026-10-29",
        title="今日日报",
        excerpt="period: 2026-10-29\n完成对账",
    )
    # 无 period 标签的「完成对账」不得当作 10-29 证据
    assert not chunk_matches_requested_period(
        "2026-10-29",
        title="质量门应拒纯无跨期",
        excerpt="## 本期进展\n完成对账",
    )
    assert not chunk_matches_requested_period(
        "2026-10-29",
        title="个人日报 2026-11-03",
        excerpt="## 本期进展\n- 完成竞品半年报口径核对",
    )


def test_filter_evidence_strips_mismatched_and_empty_when_no_index_hit():
    cites = [
        {
            "doc_id": "ud_wrong",
            "chunk_id": "c1",
            "excerpt": "## 本期进展\n完成对账",
            "title": "质量门应拒纯无跨期",
        },
        {
            "doc_id": "ud_ok",
            "chunk_id": "c2",
            "excerpt": "period=2026-10-29\n完成对账",
            "title": "今日日报",
        },
    ]
    excerpts = [
        {"doc_id": "ud_wrong", "excerpt": "完成对账"},
        {"doc_id": "ud_ok", "excerpt": "2026-10-29 完成对账"},
    ]
    filtered = filter_evidence_for_dated_history(
        requested_period="2026-10-29",
        citations=cites,
        evidence_excerpts=excerpts,
        matching_doc_ids={"ud_ok"},
    )
    assert [c["doc_id"] for c in filtered["citations"]] == ["ud_ok"]
    assert [e["doc_id"] for e in filtered["evidence_excerpts"]] == ["ud_ok"]
    assert filtered["period_matched"] is True

    empty = filter_evidence_for_dated_history(
        requested_period="2026-10-29",
        citations=cites,
        evidence_excerpts=excerpts,
        matching_doc_ids=set(),
    )
    assert empty["citations"] == []
    assert empty["evidence_excerpts"] == []
    assert empty["period_matched"] is False
    assert "没有该日定稿日报" in empty["authority_note"]


def test_resolve_matching_doc_ids_from_index_rows():
    rows = [
        {"doc_id": "d1", "period": "2026-11-03", "status": "finalized", "body_md": "完成对账"},
        {"doc_id": "d2", "period": "2026-10-29", "status": "finalized", "body_md": "签署"},
        {"doc_id": "d3", "period": "2026-10-29", "status": "draft", "body_md": "草稿"},
    ]
    ids = resolve_period_matching_doc_ids(rows, "2026-10-29", finalized_only=True)
    assert ids == {"d2"}
    ids_all = resolve_period_matching_doc_ids(rows, "2026-10-29", finalized_only=False)
    assert ids_all == {"d2", "d3"}


def test_build_history_authority_prefers_index_over_rag():
    note_miss = build_history_period_authority(
        requested_period="2026-10-29",
        index_rows=[
            {
                "period": "2026-11-03",
                "status": "finalized",
                "title": "个人日报 2026-11-03",
                "body_md": "## 本期进展\n完成对账",
            }
        ],
    )
    assert "没有该日定稿日报" in note_miss
    assert "2026-11-03" in note_miss
    assert "完成对账" not in note_miss  # 禁止把其它日正文塞进权威说明

    note_hit = build_history_period_authority(
        requested_period="2026-11-03",
        index_rows=[
            {
                "period": "2026-11-03",
                "status": "finalized",
                "title": "个人日报 2026-11-03",
                "body_md": "## 本期进展\n- 完成竞品半年报口径核对\n\n## 问题与风险\n无",
                "doc_id": "d1",
                "report_id": "wr1",
            }
        ],
    )
    assert "权威命中" in note_hit or "定稿日报" in note_hit
    assert "完成竞品半年报口径核对" in note_hit
    assert "完成对账" not in note_hit
