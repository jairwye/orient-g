import { folderAclScopeLabels, folderAclSummaryLabel } from "../lib/folderAclSummary";

describe("folderAclSummaryLabel", () => {
  it("labels daily work-report folder as 仅本人", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_wr_daily_fin_pro01_member01",
        scope: { work_report_kind: "work_report_daily" },
        share_kinds: ["Private"],
      }),
    ).toBe("仅本人");
  });

  it("enumerates member period folder as 仅本人、部门负责人", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_wr_period_member1",
        scope: {
          work_report_kind: "work_report_period",
          share_scopes: [{ target: "department", access_kind: "lead" }],
        },
        share_kinds: ["Private", "DeptLead"],
      }),
    ).toBe("仅本人、部门负责人");
  });

  it("enumerates dept period folder (负责人) as 仅本人、部门负责人、管理层", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_wr_period_dept_财务部",
        scope: {
          work_report_kind: "work_report_period",
          work_report_period_scope: "department",
          share_scopes: [
            { target: "department", access_kind: "lead" },
            { target: "management", access_kind: "public" },
          ],
        },
        share_kinds: ["Private", "DeptLead", "ManagementPublic"],
      }),
    ).toBe("仅本人、部门负责人、管理层");
  });

  it("joins all scopes when period folder has both lead and management", () => {
    expect(
      folderAclScopeLabels({
        folder_id: "f_wr_period_both",
        scope: {
          work_report_kind: "work_report_period",
          share_scopes: [
            { target: "department", access_kind: "lead" },
            { target: "management", access_kind: "public" },
          ],
        },
        share_kinds: ["DeptLead", "ManagementPublic"],
      }),
    ).toEqual(["仅本人", "部门负责人", "管理层"]);
    expect(
      folderAclSummaryLabel({
        folder_id: "f_wr_period_both",
        scope: {
          work_report_kind: "work_report_period",
          share_scopes: [
            { target: "department", access_kind: "lead" },
            { target: "management", access_kind: "public" },
          ],
        },
      }),
    ).toBe("仅本人、部门负责人、管理层");
  });

  it("labels employee personal period as lead only (not management)", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_wr_period_fin_pro01_member01",
        scope: {
          work_report_kind: "work_report_period",
          work_report_period_scope: "personal",
          share_scopes: [{ target: "department", access_kind: "lead" }],
        },
        share_kinds: ["DeptLead", "DeptPublic"],
      }),
    ).toBe("仅本人、部门负责人");
  });

  it("labels lead personal period as lead only (not management)", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_wr_period_example_lead",
        scope: {
          work_report_kind: "work_report_period",
          work_report_period_scope: "personal",
          share_scopes: [{ target: "department", access_kind: "lead" }],
        },
        share_kinds: ["DeptLead"],
      }),
    ).toBe("仅本人、部门负责人");
  });

  it("labels generic shared folder with all scopes (no truncation)", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_abc",
        kind: "DeptPublic",
        share_kinds: ["DeptPublic"],
        scope: { share_scopes: [{ target: "department", access_kind: "public" }] },
      }),
    ).toBe("仅本人、部门");
  });

  it("returns null for plain private folder without share", () => {
    expect(
      folderAclSummaryLabel({
        folder_id: "f_private_user",
        kind: "Private",
        share_kinds: ["Private"],
        scope: {},
      }),
    ).toBeNull();
  });
});
