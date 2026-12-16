import Link from "next/link";
import { CheckSquare, ClipboardList, FileText, LayoutGrid } from "lucide-react";
import { KbInProgressBanner } from "../components/KbInProgressBanner";
import { WORKFLOW_WIP_CLASS } from "../lib/business_chart_colors";
import { OG_FLUID_SPACE } from "../lib/fluid_type";

type ToolCard = {
  href: string;
  label: string;
  description: string;
  icon: typeof FileText;
  wip?: boolean;
  /** 外链新标签（1.2.4.d Vikunja）；缺省为站内 Link */
  external?: boolean;
};

const vikunjaPublicUrl = (process.env.VIKUNJA_PUBLIC_URL || "").trim().replace(/\/$/, "");

const tools: ToolCard[] = [
  {
    href: "/utils/pdf-knowledge",
    label: "大 PDF 生知识库用文档工具",
    description: "大 PDF 生成知识库用文档。",
    icon: FileText,
  },
  {
    href: "/utils/process-doc",
    label: "流程文档工具",
    description: "自然语言生成标准财务流程文档，可编辑规则并同步飞书。",
    icon: ClipboardList,
    wip: true,
  },
  {
    href: "/utils/excel-kanban",
    label: "数据解析",
    description: "上传 Excel 生成看板与解读，支持自然语言问答、按需生图/生表。（数据可视化，非任务协作）",
    icon: LayoutGrid,
    wip: true,
  },
  {
    href: vikunjaPublicUrl || "#vikunja-not-configured",
    label: "团队待办",
    description: vikunjaPublicUrl
      ? "财务组任务指派与看板（Vikunja）：团队共享 + 个人看板。新标签打开，非汇报助理内置看板。"
      : "未配置 VIKUNJA_PUBLIC_URL。部署见 deploy/vikunja/README.md；配置后重启前端即可。",
    icon: CheckSquare,
    external: Boolean(vikunjaPublicUrl),
  },
];

const cardClass = (wip?: boolean) =>
  [
    "flex flex-col rounded-lg p-5 transition-colors",
    wip
      ? WORKFLOW_WIP_CLASS.cardBorder
      : "border border-zinc-800 bg-zinc-900/50 hover:border-zinc-700 hover:bg-zinc-900",
  ].join(" ");

export default function UtilsPage() {
  return (
    <div className={OG_FLUID_SPACE.mainPad}>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">实用工具</h1>
        <p className="mt-1 text-sm text-zinc-500">
          流程文档、PDF 知识库、Excel 数据解析、团队待办（Vikunja）等实用工具入口。
        </p>
      </div>
      <div className="mb-4 max-w-3xl">
        <KbInProgressBanner />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {tools.map(({ href, label, description, icon: Icon, wip, external }) => {
          const body = (
            <>
              <Icon className={`mb-3 h-8 w-8 ${wip ? "text-zinc-500" : "text-zinc-400"}`} />
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={`text-sm font-medium ${wip ? WORKFLOW_WIP_CLASS.listTitle : "text-zinc-200"}`}>
                  {label}
                </h2>
                {wip ? <span className={WORKFLOW_WIP_CLASS.badge}>开发中</span> : null}
                {external ? (
                  <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-500">
                    新标签
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-zinc-500">{description}</p>
            </>
          );

          if (external) {
            return (
              <a
                key={href}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={cardClass(wip)}
              >
                {body}
              </a>
            );
          }

          const disabledExternal = href.startsWith("#");
          if (disabledExternal) {
            return (
              <div
                key={label}
                className={[cardClass(true), "cursor-not-allowed opacity-80"].join(" ")}
                aria-disabled="true"
                title="请配置 VIKUNJA_PUBLIC_URL"
              >
                {body}
              </div>
            );
          }

          return (
            <Link key={href} href={href} className={cardClass(wip)}>
              {body}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
