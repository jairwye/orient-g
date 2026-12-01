"""私人知识库树：非 owner 不得因 kind=Private + 公共挂载看到他人周月报。"""

from backend.services.kb_folders import folder_share_kinds_for_viewer
from backend.services.knowledge_acl import load_fixtures


def test_owner_keeps_private_and_dept_public_share_kinds():
    fixtures = load_fixtures()
    folder = {
        "folder_id": "f_wr_period_example_lead",
        "kind": "Private",
        "owner_username": "example_lead",
        "collection_ids": ["c_private_dyn_example_lead", "c_finance_public_1"],
    }
    kinds = folder_share_kinds_for_viewer(
        folder,
        viewer_username="example_lead",
        visible_collection_ids=["c_private_dyn_example_lead", "c_finance_public_1"],
        fixtures=fixtures,
    )
    assert "Private" in kinds
    assert "DeptPublic" in kinds


def test_lead_viewer_sees_member_period_only_under_dept_public():
    """成员周月报受控挂公共库后，负责人应只在部门公共库看到，不进私人树。"""
    fixtures = load_fixtures()
    folder = {
        "folder_id": "f_wr_period_fin_pro01_member01",
        "kind": "Private",
        "owner_username": "fin_pro01_member01",
        "collection_ids": ["c_private_dyn_fin_pro01_member01", "c_finance_public_1"],
    }
    # API 对 lead 只会返回其可见 collection（通常仅公共）
    kinds = folder_share_kinds_for_viewer(
        folder,
        viewer_username="example_lead",
        visible_collection_ids=["c_finance_public_1"],
        fixtures=fixtures,
    )
    assert "Private" not in kinds
    assert kinds == ["DeptPublic"]
