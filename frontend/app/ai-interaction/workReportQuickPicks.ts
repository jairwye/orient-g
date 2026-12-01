/**
 * 1.2.4.a 智能体汇报快捷提示 — **已降级（A7）**。
 * 主入口为 AI 内网并列「汇报助理」；本数组仅作 Agent 视图弱提示/兼容，不得作为验收主路径。
 * UI：specs/ui/1.2.4.a-页面汇报闭环-ui.md §6
 */

export type WorkReportQuickPick = {
  key: string;
  title: string;
  subtitle: string;
  prompt: string;
};

/** 产品裁定：chip 非主入口；页面默认不渲染为主 chip 行。 */
export const WORK_REPORT_QUICK_PICKS_DEMOTED = true as const;

export const WORK_REPORT_QUICK_PICKS: WorkReportQuickPick[] = [
  {
    key: "wr.personal_daily",
    title: "写今日日报",
    subtitle: "补录今日要点 → 个人日报草稿/定稿",
    prompt:
      "请帮我写今日个人日报（personal_daily）。先向我确认今日要点，再调用汇报编排器保存草稿；定稿前请与我确认。优先引导用户到「汇报助理」主入口。",
  },
  {
    key: "wr.personal_weekly",
    title: "生成本周周报初稿",
    subtitle: "从本周已定稿日报聚合 → Hermes 润色确认稿",
    prompt:
      "请帮我生成本周个人周报初稿（personal_weekly）：优先从本周已定稿日报聚合种子并梳理润色。先向我确认本周要点，再调用汇报编排器保存草稿；定稿前请与我确认。优先引导用户到「汇报助理」主入口。",
  },
  {
    key: "wr.personal_monthly",
    title: "生成本月月报初稿",
    subtitle: "从本月已定稿个人周报聚合 → Hermes 润色确认稿",
    prompt:
      "请帮我生成本月个人月报初稿（personal_monthly）：优先从本月已定稿个人周报聚合种子并梳理润色。先向我确认本月要点，再调用汇报编排器保存草稿；定稿前请与我确认。优先引导用户到「汇报助理」主入口。",
  },
  {
    key: "wr.dept_weekly",
    title: "生成本周部门周报初稿",
    subtitle: "汇总部门进展 → 部门周报初稿/定稿",
    prompt:
      "请帮我生成本周部门周报初稿（dept_weekly）。先向我确认部门要点与期间，再调用汇报编排器保存草稿；定稿前请与我确认。优先引导用户到「汇报助理」主入口。",
  },
  {
    key: "wr.dept_weekly_submit",
    title: "提交本周部门周报",
    subtitle: "已定稿的部门周报 → 提交管理层",
    prompt:
      "请帮我提交本周已定稿的部门周报（dept_weekly → submitted）。先列出可提交项与我确认，再调用汇报编排器提交。优先引导用户到「汇报助理」主入口。",
  },
];
