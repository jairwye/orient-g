import {
  extractWorkReportPublicCard,
  workReportKindLabel,
  workReportKnowledgeHref,
  workReportStatusLabel,
} from "../workReportPublicCard";

describe("workReportPublicCard", () => {
  it("labels kind and status for UI", () => {
    expect(workReportKindLabel("personal_daily")).toBe("个人日报");
    expect(workReportKindLabel("dept_weekly")).toBe("部门周报");
    expect(workReportStatusLabel("finalized")).toBe("已定稿");
    expect(workReportStatusLabel("submitted")).toBe("已提交");
  });

  it("builds knowledge href with folder_id and doc_id", () => {
    expect(
      workReportKnowledgeHref({
        doc_id: "doc_abc",
        folder_id: "f_wr_daily_u1",
      }),
    ).toBe("/knowledge?folder_id=f_wr_daily_u1&doc_id=doc_abc");
    expect(workReportKnowledgeHref({ folder_id: "f_wr_period_u1" })).toBe(
      "/knowledge?folder_id=f_wr_period_u1",
    );
    expect(workReportKnowledgeHref({ doc_id: "doc_abc" })).toBe("/knowledge?doc_id=doc_abc");
    expect(workReportKnowledgeHref({})).toBe("/knowledge");
  });

  it("extracts public_card from done payload", () => {
    const card = extractWorkReportPublicCard({
      type: "done",
      public_card: {
        title: "今日日报",
        report_kind: "personal_daily",
        period: "2026-10-29",
        status: "finalized",
        doc_id: "d1",
        report_id: "r1",
      },
    });
    expect(card?.title).toBe("今日日报");
    expect(card?.status).toBe("finalized");
    expect(card?.doc_id).toBe("d1");
  });

  it("extracts card alias and last work_report tool_calls result", () => {
    const fromAlias = extractWorkReportPublicCard({
      card: { title: "草稿", report_kind: "personal_weekly", status: "draft" },
    });
    expect(fromAlias?.title).toBe("草稿");

    const fromTools = extractWorkReportPublicCard({
      tool_calls: [
        { name: "orientg_kb_ask", result: { ok: true } },
        {
          name: "orientg_work_report_finalize",
          result: {
            ok: true,
            card: {
              title: "定稿周报",
              report_kind: "dept_weekly",
              period: "2026-W43",
              status: "finalized",
              doc_id: "doc_z",
            },
          },
        },
      ],
    });
    expect(fromTools?.title).toBe("定稿周报");
    expect(fromTools?.report_kind).toBe("dept_weekly");
  });
});
