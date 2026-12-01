"""ephemeral 测试账号识别与清理规则（对照 docs/test-accounts.md）。"""

from __future__ import annotations

import pytest

from backend.tests.work_report_ephemeral_cleanup import (
    PROTECTED_USERNAMES,
    is_ephemeral_wr_username,
)


# docs/test-accounts.md §2 标准户：永不可被判定为 ephemeral
# 受保护业务管理户实名仅经 ORIENTG_PROTECTED_USERNAMES 注入（公开仓不写实名）
_STANDARD_ACCOUNTS = (
    "admin",
    "fin_pro01_member01",
    "fin_pro01_member02",
    "fin_pro01_member03",
    "fin_pro01_lead01",
    "rd_pro01_member01",
    "rd_pro01_lead01",
    "rd_pro02_member01",
    "rd_pro03_member01",
    "rd_pro03_lead01",
)

# 历史 + 现行合成前缀（pytest 临时号）
_SYNTHETIC_EPHEMERAL = (
    "wr_fold_lead_deadbeef",
    "wr_owner_abcd1234",
    "wr_other_abcd1234",
    "wr_mgmt_abcd1234",
    "wr_fs_abcd1234",
    "wr_xph_abcd1234",
    "wr_hj_abc123",
    "wr_hl_abc123",
    "wr_rd_abcd1234",
    "wr_hd_abcd1234",
    "wr_hf_abc123",
    "wr_hm_abc123",
    "wr_map_abc123",
    "wr_bot_abc123",
    "wr_nwi_abc123",
    "wr_push_abc123",
    "finance_seed_fin_member_01",
    "finance_test_02e8bb2c",
    "kb_incr_queue_pytest",
    "kb_incr_upload_pytest",
    "mgmt_dept_fin_pytest",
    "fin_pro01_lead_e2e_deadbeef",
    "fin_pro01_member01_a1b2c3d4",
    "rd_pro01_member01_deadbeef",
)


@pytest.mark.parametrize("username", _STANDARD_ACCOUNTS)
def test_standard_accounts_are_not_ephemeral(username: str):
    assert username in PROTECTED_USERNAMES
    assert is_ephemeral_wr_username(username) is False


def test_env_protected_username_is_not_ephemeral(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ORIENTG_PROTECTED_USERNAMES", "ops_protected_lead")
    assert "ops_protected_lead" in PROTECTED_USERNAMES
    assert is_ephemeral_wr_username("ops_protected_lead") is False


@pytest.mark.parametrize("username", _SYNTHETIC_EPHEMERAL)
def test_synthetic_prefixes_are_ephemeral(username: str):
    assert is_ephemeral_wr_username(username) is True


def test_empty_and_whitespace_not_ephemeral():
    assert is_ephemeral_wr_username("") is False
    assert is_ephemeral_wr_username("   ") is False


def test_unrelated_long_lived_style_not_ephemeral():
    # 未登记的「看似正式」户：既非 wr_/finance_seed_/_e2e_/标准户后缀 → 不误清
    assert is_ephemeral_wr_username("mgmt_pro01_member01") is False
    assert is_ephemeral_wr_username("zb_pro01_member01") is False


def test_production_personal_folder_ids_not_flagged_by_wr_substring():
    """f_wr_daily_fin_* 含 wr_ 子串，但属正式户夹，不得当 ephemeral 夹删。"""
    from backend.tests.work_report_ephemeral_cleanup import _looks_ephemeral_folder_id

    assert _looks_ephemeral_folder_id("f_wr_daily_fin_pro01_member01") is False
    assert _looks_ephemeral_folder_id("f_wr_period_example_lead") is False
    assert _looks_ephemeral_folder_id("f_wr_period_dept_finance") is False
    assert _looks_ephemeral_folder_id("f_wr_daily_wr_fs_abcd1234") is True
    assert _looks_ephemeral_folder_id("f_wr_period_wr_xph_abcd1234") is True
    assert _looks_ephemeral_folder_id("f_private_wr_hj_abc123") is True
    assert _looks_ephemeral_folder_id("f_wr_daily_fin_pro01_member01_02e8bb2c") is True
    assert _looks_ephemeral_folder_id("f_wr_daily_kb_incr_queue_pytest") is True


def test_smoke_title_detection():
    from backend.tests.work_report_ephemeral_cleanup import is_smoke_work_report_title

    assert is_smoke_work_report_title("预览定稿冒烟 · 2026-11-18") is True
    assert is_smoke_work_report_title("Feishu mirror smoke 2026-11-13") is True
    assert is_smoke_work_report_title("飞书镜像冒烟日报 2026-11-13") is True
    assert is_smoke_work_report_title("个人日报 · 2026年11月13日") is False
    assert is_smoke_work_report_title("财务部周报 · 2026年11月第2周") is False


def test_feishu_folder_junk_title_detection():
    """pytest fixture 短标题 / fin_pro01_* 个人周报等：飞书夹孤儿可清；带期次正式标题保留。"""
    from backend.tests.work_report_ephemeral_cleanup import is_feishu_folder_junk_title

    assert is_feishu_folder_junk_title("成员周报") is True
    assert is_feishu_folder_junk_title("负责人周报") is True
    assert is_feishu_folder_junk_title("含噪声周报") is True
    assert is_feishu_folder_junk_title("周二日报") is True
    assert is_feishu_folder_junk_title("周一日报") is True
    assert is_feishu_folder_junk_title("十月月报") is True
    assert is_feishu_folder_junk_title("财务部周报") is True  # 无期次：fixture
    assert is_feishu_folder_junk_title("fin_pro01_member01个人周报") is True
    assert is_feishu_folder_junk_title("负责人日报") is True
    assert is_feishu_folder_junk_title("财务部周报 · 2026年11月第2周") is False
    assert is_feishu_folder_junk_title("个人周报 · 2026年11月第2周") is False
    assert is_feishu_folder_junk_title("个人日报 · 2026年11月13日") is False


def test_select_feishu_folder_purge_targets_keeps_index_linked():
    from backend.tests.work_report_ephemeral_cleanup import select_feishu_folder_purge_targets

    folder = [
        {"name": "财务部周报 · 2026年11月第2周", "token": "keep_a"},
        {"name": "成员周报", "token": "junk_b"},
        {"name": "个人日报 · 2026年11月13日", "token": "draft_c"},
        {"name": "个人周报 · 2026年11月第2周", "token": "orphan_d"},
    ]
    # draft 改稿保留 id 供 upsert → draft_c 也在 keep
    keep = {"keep_a", "draft_c"}
    purge, retained = select_feishu_folder_purge_targets(
        folder_files=folder,
        keep_document_ids=keep,
    )
    purged_tokens = {x["token"] for x in purge}
    retained_tokens = {x["token"] for x in retained}
    assert purged_tokens == {"junk_b", "orphan_d"}
    assert retained_tokens == {"keep_a", "draft_c"}
