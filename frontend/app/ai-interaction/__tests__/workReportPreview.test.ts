import {
  shouldShowWorkReportSubmit,
  workReportPreviewBodyEditable,
  workReportPreviewCanFinalize,
  workReportPreviewFinalizeDisabledHint,
  workReportPreviewKnowledgeHref,
  workReportRowForPreview,
} from "../workReportPublicCard";

describe("workReportPreviewBodyEditable", () => {
  it("allows draft and finalized; blocks submitted", () => {
    expect(workReportPreviewBodyEditable("draft")).toBe(true);
    expect(workReportPreviewBodyEditable("finalized")).toBe(true);
    expect(workReportPreviewBodyEditable("")).toBe(true);
    expect(workReportPreviewBodyEditable("submitted")).toBe(false);
  });
});

describe("workReportPreviewCanFinalize", () => {
  it("allows draft (and empty); blocks finalized/submitted", () => {
    expect(workReportPreviewCanFinalize("draft")).toBe(true);
    expect(workReportPreviewCanFinalize("")).toBe(true);
    expect(workReportPreviewCanFinalize("finalized")).toBe(false);
    expect(workReportPreviewCanFinalize("submitted")).toBe(false);
  });
});

describe("shouldShowWorkReportSubmit", () => {
  const base = {
    reportId: "r-dept-w",
    reportKind: "dept_weekly",
    status: "finalized",
  };

  it("shows for finalized dept_weekly / dept_monthly with reportId", () => {
    expect(shouldShowWorkReportSubmit(base)).toBe(true);
    expect(
      shouldShowWorkReportSubmit({ ...base, reportKind: "dept_monthly" }),
    ).toBe(true);
  });

  it("hides for personal kinds even when finalized", () => {
    for (const reportKind of [
      "personal_daily",
      "personal_weekly",
      "personal_monthly",
    ]) {
      expect(shouldShowWorkReportSubmit({ ...base, reportKind })).toBe(false);
    }
  });

  it("hides for draft / submitted / missing id", () => {
    expect(shouldShowWorkReportSubmit({ ...base, status: "draft" })).toBe(
      false,
    );
    expect(shouldShowWorkReportSubmit({ ...base, status: "submitted" })).toBe(
      false,
    );
    expect(shouldShowWorkReportSubmit({ ...base, reportId: null })).toBe(false);
    expect(
      shouldShowWorkReportSubmit({ ...base, reportId: "session-draft" }),
    ).toBe(false);
  });
});

describe("workReportPreviewFinalizeDisabledHint", () => {
  it("explains submitted; silent for draft/finalized", () => {
    expect(workReportPreviewFinalizeDisabledHint("submitted")).toMatch(/已提交/);
    expect(workReportPreviewFinalizeDisabledHint("draft")).toBeNull();
    expect(workReportPreviewFinalizeDisabledHint("finalized")).toBeNull();
  });
});

describe("workReportPreviewKnowledgeHref", () => {
  it("prefers card.folder_id and row.doc_id", () => {
    expect(
      workReportPreviewKnowledgeHref(
        { doc_id: "d1", report_kind: "personal_daily" },
        { daily_folder_id: "f_wr_daily_x", period_folder_id: "f_wr_period_x" },
        { folder_id: "f_wr_daily_card", doc_id: "ignored" },
      ),
    ).toBe("/knowledge?folder_id=f_wr_daily_card&doc_id=d1");
  });

  it("derives daily vs period folder from bootstrap when card has no folder_id", () => {
    expect(
      workReportPreviewKnowledgeHref(
        { doc_id: "d2", report_kind: "personal_weekly" },
        { daily_folder_id: "f_wr_daily_x", period_folder_id: "f_wr_period_x" },
        null,
      ),
    ).toBe("/knowledge?folder_id=f_wr_period_x&doc_id=d2");
  });
});

describe("workReportRowForPreview", () => {
  it("prefers history row by report_id and fills empty body from session", () => {
    const row = workReportRowForPreview(
      {
        report_id: "r1",
        title: "今日日报",
        report_kind: "personal_daily",
        period: "2026-11-12",
        status: "finalized",
      },
      {
        history: [
          {
            report_id: "r1",
            title: "今日日报",
            report_kind: "personal_daily",
            period: "2026-11-12",
            status: "finalized",
            body_md: "",
            doc_id: "d1",
          },
        ],
        session: {
          reportId: "r1",
          bodyMd: "## 本期进展\n- 完成竞品对账",
        },
      },
    );
    expect(row?.report_id).toBe("r1");
    expect(row?.doc_id).toBe("d1");
    expect(row?.body_md).toContain("竞品对账");
    expect(row?.status).toBe("finalized");
  });

  it("falls back to session draft when card has no report_id yet", () => {
    const row = workReportRowForPreview(
      {
        title: "草稿日报",
        report_kind: "personal_daily",
        period: "2026-11-12",
        status: "draft",
      },
      {
        session: {
          bodyMd: "## 本期进展\n- 本地草稿",
          title: "草稿日报",
          kind: "personal_daily",
          period: "2026-11-12",
        },
      },
    );
    expect(row?.report_id).toBe("session-draft");
    expect(row?.title).toBe("草稿日报");
    expect(row?.body_md).toContain("本地草稿");
    expect(row?.status).toBe("draft");
  });

  it("returns null when card and session have nothing to show", () => {
    expect(workReportRowForPreview({})).toBeNull();
  });
});
