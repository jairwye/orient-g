# API 契约（Orient-G）

| 字段 | 值 |
|------|-----|
| **status** | `baseline`（随实现演进，改接口须同步本文） |
| **canonical path** | `specs/api/api-contract.md` |

本文档约定各模块前后端接口形状，供实现与验收对照。原 `docs/api-contract.md` 已迁至此目录（规制类，与 `specs/ui/` 并列）。

---

## 首页与各模块摘要

本文档约定首页各模块「摘要/入口」所需接口，供员工 X 在首页按契约调用；各模块实现方（X 或其他员工）需按此格式提供接口。

## 1. 汇率趋势

- **历史数据（汇率趋势页主接口）**：`GET /api/exchange/history`
  - **可选查询参数**：`days`（最近 N 天；不传则返回自 2025-04-02 起全部数据）
  - **响应**：适配 Recharts，供 `/exchange` 单页按币种展示折线图。

```json
{
  "data": [
    { "date": "2025-04-02", "usd": 7.21, "eur": 7.85, "jpy": 0.047 },
    { "date": "2025-04-03", "usd": 7.20, "eur": 7.84, "jpy": 0.047 }
  ]
}
```

- **摘要**：`GET /api/exchange/summary`
  - **可选查询参数**：`days=7` 或 `days=30`（默认 7）
  - **响应**：`labels` + `series`（USD/CNY、EUR/CNY、JPY/CNY 三条），可与 Recharts 共用。

- **取数状态**：`GET /api/exchange/status`
  - **用途**：供汇率趋势页展示取数进度（是否正在拉取、已入库条数、最后填充日期）。
  - **响应**：`{ "fetching": bool, "totalRecords": number, "lastFilledDate": string | null }`。

- **说明**：汇率趋势为单页（`/exchange`），按钮切换美元/欧元/日元，默认最近一个月，可拖动滑块查看至 2025-04-02；数据来源与定时更新见 `规划/汇率趋势页方案.md`。

---

## 2. 新闻政策

- **列表（新闻政策页主接口）**：`GET /api/policy-news/list`
  - **可选查询参数**：`category`（`观点` | `新闻` | `AI`），不传则返回全部三类。
  - **响应**：`categories`（分类 key 列表）、`itemsByCategory`（各分类下的条目列表）、`lastSuccessAt`、`lastError`。

```json
{
  "categories": ["观点", "新闻", "AI"],
  "itemsByCategory": {
    "观点": [
      {
        "id": "tag:...",
        "title": "标题",
        "published": "2025-03-01T12:00:00Z",
        "date": "2025-03-01",
        "link": "https://...",
        "originTitle": "来源 feed 名",
        "summary": "",
        "thumbnail": ""
      }
    ],
    "新闻": [],
    "AI": []
  },
  "lastSuccessAt": 1234567890,
  "lastError": null
}
```

- **摘要**：`GET /api/policy-news/summary`
  - **可选查询参数**：`limit=5`（条数，默认 5）
  - **响应**：首页展示最近几条新闻政策标题与链接/时间。

```json
{
  "items": [
    {
      "id": "1",
      "title": "政策标题示例",
      "date": "2025-03-01",
      "link": "https://..."
    }
  ]
}
```

- **单条详情**：`GET /api/policy-news/item`
  - **必需查询参数**：`id`（条目 id，与 list 返回的 `id` 一致）。
  - **用途**：供详情页 `/policy-news/item?id=xxx` 展示完整内容（含 HTML）。
  - **前端安全约束**：详情页渲染前会做白名单 HTML 清洗（拦截 `script`、事件属性、`javascript:` 链接等）。
  - **响应**：与 list 中单条结构类似，增加 `content` 等完整字段；404 表示未找到。

- **说明**：数据来自 FreshRSS GReader API 定时拉取，内存缓存不写库；侧栏入口为「新闻政策」，页上三按钮「观点 / 新闻 / AI」对应三类；详见规划/新闻页方案.md。

---

## 3. 经营数据摘要

> **状态（2026-12，PR #31 起）**：经营数据页与财务后台上传已切换到 §3A `/api/business-analysis/*`。本节 `/api/business/*`（`business.xlsx` 单表）**前端已无调用**，仅为兼容保留；下线前须先评估首页/外部调用方并在此标注弃用日期。

- **路径**：`GET /api/business/summary`
- **响应**：首页展示经营数据概览（如关键指标、简单图表数据）。

```json
{
  "updatedAt": "2025-03-01",
  "indicators": [
    { "name": "营收", "value": "xxx", "unit": "万元" }
  ],
  "chart": {
    "labels": [],
    "series": []
  }
}
```

- **说明**：由员工 X 实现。**当前实现**：数据来源为财务人员在**后台**上传的 Excel，上传后覆盖单文件 `business.xlsx`；概览与摘要接口从该文件解析返回，响应仍为「经营数据标准结构」。接口暂不支持 `month` 参数。后续可扩展为数据库按月份存储，届时增加 `month=YYYY-MM` 及相应说明。

**上传（后台专用）**

- **路径**：`POST /api/business/upload`
- **用途**：供财务人员后台页使用；请求体为 multipart，上传 `file`。**当前实现**：上传后覆盖单文件 `uploads/business.xlsx`，不写入数据库、无月份参数。后续可扩展为按月份入库，届时请求体可带 `month=YYYY-MM`。
- **响应**：成功返回 `{ "ok": true, "message": "..." }` 等。

**概览与摘要**

- **概览**：`GET /api/business/overview`。**当前实现**：从已上传的单文件 `business.xlsx` 解析返回，响应格式见下方「经营数据标准结构」；暂不支持查询参数 `month`。后续扩展为 DB 时可按月份读取并支持 `month=YYYY-MM`。
- **摘要**：`GET /api/business/summary`。**当前实现**：同上，从该文件解析；响应格式见上文。后续可支持 `month=YYYY-MM`。

**经营数据标准结构（契约）**

- 前端与接口以**固定 JSON 形状**为准，与数据来源（Excel / DB）解耦；后端解析或存储时只负责将数据源**映射**到该结构。
- **概览** `GET /api/business/overview` 的响应即为此结构（类型与字段稳定，便于前端与 Recharts 使用）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `stats` | `Array<{ title, value, desc, completionRatio?, targetValue?, lastYearValue?, changePercent?, overseas?, overseasRatio? }>` | 三项指标：流水、利润、资金；`title` 为中文名，`value` 为展示值（字符串），`desc` 为单位（如「万元」）；第一项（流水）可选带 `completionRatio`、`targetValue`（区块 1 流水下「目标」行 C 列，用于卡片大数字下方「目标 xxx 万元」）；第二项（利润）可选带 `lastYearValue`、`changePercent`；第三项（资金）可选带 `overseas`（「海外」行的 C 列值）、`overseasRatio`（「海外占比」行的 C 列值，小数会转为百分比数字） |
| `profitTrend` | `{ labels: string[], currentYear: number[], previousYear: number[] }` | 利润趋势：月份标签、本年各月值、往年各月值 |
| `flowCompare` | `{ labels: string[], actual: number[], target: number[] }` | 流水对比：项目名、实际值、目标值 |
| `profitCompare` | `{ labels: string[], currentYear: number[], lastYear: number[] }` | 利润对比：项目名、本年值、去年值 |

- 若某块无数据，则对应数组为空或使用默认占位（如 `value: "—"`）；**解析层只做「数据源 → 上述结构」的映射**，不在此结构上增删字段。

**Excel → 标准结构的映射规则（当前约定，单张表）**

- Excel 仅为数据源之一；当前约定为**单张表**，列 A 留空，**列 B 为标签、列 C 为数值或标题、列 D 为对应数值的单位**（在区块 1 中与 C 列值一一对应，如「万元」），按区块连续排列。解析时按下列规则填充到标准结构，规则可随表格式扩展，标准结构不变。

**区块 1：流水 / 净利润 / 资金（三项指标）**

- 每个指标占一块：**列 C 出现区块标题**（「流水」「净利润」「资金」），紧接着若干行 **列 B 为子项名、列 C 为数值、列 D 为该行数值的单位**（与 C 列一一对应，如「万元」；D 为空时默认「万元」）。
- **流水**：C 列某行为「流水」后，下一行起 B=「本年累计」/「目标」/「完成比例」等，C=数值，D=单位；展示取「本年累计」行的 C 作为流水主值、D 作为单位（无则取首个子项，单位缺省为「万元」）；取「目标」行的 C 作为 `stats[0].targetValue`（卡片大数字下方「目标 xxx 万元」的单值）；取「完成比例」行的 C 作为 `stats[0].completionRatio`（表中已是百分比数字，直接引用）。
- **净利润（即利润）**：C 列某行为「净利润」后，下一行起 B=「本年累计」/「去年同期」/「变动百分比」等，C=数值，D=单位；展示取「本年累计」行的 C 作为利润主值、D 作为单位；取「去年同期」行的 C 作为 `stats[1].lastYearValue`；取「变动百分比」行的 C 作为 `stats[1].changePercent`（若为小数如 0.05 则转为 5）。
- **资金**：C 列某行为「资金」后，下一行起 B=「总额」/「海外」/「海外占比」等，C=数值，D=单位；展示取「总额」行的 C 作为资金主值、D 作为单位；取「海外」行的 C 作为 `stats[2].overseas`；取「海外占比」行的 C 作为 `stats[2].overseasRatio`（若为小数如 0.15 则转为 15）。

**区块 2：利润趋势（按月，最多 12 个月）**

- 某行 **列 B 为「净利润」、列 C～N 为月份名**（如「1月」…「12月」），视为表头。
- 下一行 **列 B 为「本年」**，列 C 起为各月数值（与表头一一对应）。
- 再下一行 **列 B 为「去年」**，列 C 起为各月数值。
- 解析得到：`labels` = 月份名数组（最多 12 个），`currentYear` = 本年行数值，`previousYear` = 去年行数值。

**区块 3：流水按项目（实际 vs 目标）**

- 某行 **列 B 为「流水」、列 C/D/E/F… 为项目名**（如「项目 A」「项目 B」等），视为表头。
- 下一行 **列 B 为「本年累计」**（或「实际」），列 C 起为各项目数值。
- 再下一行 **列 B 为「目标」**，列 C 起为各项目数值。
- 解析得到：`labels` = 项目名，`actual` = 本年累计/实际，`target` = 目标。

**区块 4：利润按项目（本年 vs 去年，最多 10 项）**

- 某行 **列 B 为「利润」、列 C～L 为项目名**（最多 10 个），视为表头。
- 后续行 **列 B 为「本年累计」/「去年」等**，列 C 起为各项目数值；解析得到 `labels`、`currentYear`、`lastYear`（若缺少某行则对应数组为空）。

**说明**：以上映射规则与当前 `uploads/business.xlsx` 单张表区块格式一致。当前实现为单文件解析；若后续改为多张表或数据库按月份存储，仅扩展映射规则与数据源逻辑即可，前端与 API 仍以「经营数据标准结构」为准。

**经营数据页第一个卡片（流水）「目标」的取数与逻辑**

- **展示位置**：经营数据页第一个卡片为「流水」卡片；大数字为「本年流水」（来自 `stats[0].value`），下方一行显示「目标 xxx 万元」。
- **目标数字**：**优先**使用区块 1 流水下「目标」行的单值，即 `stats[0].targetValue`（后端从区块 1 解析：B=「目标」那一行的 C 列）。若该值为空或「—」，则**回退**为 `flowCompare.target` 数组求和（区块 3 各项目目标之和）。前端据此展示「目标 {formatNumber(flowTarget)} {stats[0].desc}」。
- **完成比例**：卡片右上角「完成比例」来自区块 1 中流水下的「完成比例」行（`stats[0].completionRatio`），与「目标」取数无关。

---

## 3A. 经营分析（经营数据页，多 sheet 数据源）

> 实现：`backend/routers/business_analysis.py`（薄路由）+ `backend/services/business_source_parser.py`（解析/聚合）；前端 `frontend/app/components/BusinessDashboard.tsx` + `components/business-analysis/`。

**数据源**

- 唯一来源：`{UPLOAD_DIR}/网页经营分析数据源.xlsx`（财务后台上传；`uploads/` 已 gitignore，不入库）。不读仓库外或开发目录的副本。
- 必需工作表：`利润表`、`现金流量表`、`资金`、`流水`；可选：`项目列表`、`部门列表`、`科目列表`、`项目核算`、`KPI`、`利润构成`、`人员`、`明细账`（缺失时对应模块为空）。
- 文件缺失或无法解析时，读接口返回**空结构（200）**，不返回 500；服务端日志只记录文件名/异常类型，不记录指标明细。
- 解析结果按文件 `mtime+size` 进程内缓存；首次解析加锁串行。
- 报告期月份 `reportMonth`：取 `资金` sheet 最新时点月份；无资金数据时取本年 `利润表` 最新月份。
- 金额单位：源数据为「元」，接口统一返回「万元」（2 位小数）。
- 可选展示配置：`{UPLOAD_DIR}/business_analysis_treemap.json`，`{"exclude_projects": ["项目名", ...]}`——这些项目不作为利润树状图叶子展示（金额仍计入所属分组）。项目名属业务数据，**只能放在该运行时文件中，不得写进代码**。

**接口**

| 方法 | 路径 | 鉴权 | 说明 |
|------|------|------|------|
| GET | `/api/business-analysis/overview` | `_require_view_business_dashboard` | 模块 1：`period`、`cards[flow/profit/funds]`（`title`：`流水 (本年累计)` / `利润 (本年累计)` / `资金 (当前余额)`）、`monthlyFlow`/`monthlyProfit`/`monthlyOperatingCashflow`（12 个月，本年报告月之后为 `null`） |
| GET | `/api/business-analysis/profit-drivers` | 同上 | 模块 2：`waterfall.items[]`（流水→渠道费→收入→成本费用→净利润）、`treemap`（层级取自 `利润构成` sheet 行顺序 + `项目列表` 归属 + `项目核算` 利润） |
| GET | `/api/business-analysis/project-accounting` | 同上 | 模块 3：`cards`（端游/手游/全项目）、`overseasRatio`、`projects[]`、`flowAchievement`、`profitAchievement`、`projectRatios`、`flowDeltaByProject`、`profitDeltaByProject`、`incomeDeltaByProject`（收入变动额，同期）、`period{currentYear,previousYear}`、`flowProfitScatter` 等；`projects[]` 含 `income/incomeLastYear/incomeYoy`。前端「同比增减额」第一列口径见 `frontend/app/lib/business_yoy_basis.ts`（`FLOW_YOY_START_YEAR=2027`） |
| GET | `/api/business-analysis/project-detail?project=` | 同上；`project` 必填，1–200 字符 | 模块 4：`accounting.rows`（科目树，12 个月）、`fixedVariable.rows`、`comparison.rows`（本年累计/当月/上月对比）、`costComparison` |
| POST | `/api/business-analysis/upload` | `_require_admin` | `multipart/form-data`：`file`（仅 `.xlsx`，≤ 50MB）。先写临时文件并校验必需工作表，通过后原子替换数据源；失败返回 400（不覆盖旧文件），超限 413。成功 `{ "ok": true, "message": "..." }`；审计日志记录操作人与字节数 |

前端类型定义见 `frontend/app/components/business-analysis/types.ts`；字段增删须同步本节与该文件。

---

## 4. 竞品财报（1.2.3.c）

> 权限：**读** `_require_view_business_dashboard`（管理层 / 财务部 / 管理员）；**上传** `_require_admin`。详见 [`features/1.2.3.c-竞品财报可视化.md`](../features/1.2.3.c-竞品财报可视化.md) §1.5、§5。

### 4.1 上传（管理员）

- **路径**：`POST /api/competitor/admin/upload`
- **请求**：`multipart/form-data`，字段 `file`（`.md`，UTF-8）
- **成功响应**：

```json
{
  "ok": true,
  "meta": { "title": "行业财报汇析 — 2025年", "uploaded_at": "2026-06-08T12:00:00Z", "uploaded_by": "admin", "source_filename": "行业财报汇析-2025年_数据文档_YYCQ版.md" },
  "warnings": ["sec-01-2 row 3: split dual value …"],
  "sections_parsed": 9,
  "sec09_anchor_stats": {
    "sec-09-10": { "table": 2, "narrative": 0 }
  }
}
```

- **`sections_parsed`**：主章节数（`sec-01` … `sec-09`）；YYCQ 蓝本将原独立 `sec-10` 内容并入 `sec-09` 子锚点 `sec-09-10`～`sec-09-15`
- **`sec09_anchor_stats`**：各 `sec-09-*` 锚点下 `table` / `narrative` 块计数，供财务后台上传诊断
- **错误**：400 解析阻断；403 非管理员；413 文件过大

### 4.2 读取 Snapshot（`view_business_dashboard`）

- **路径**：`GET /api/competitor/report`
- **响应**：`CompetitorReportSnapshot`；无数据时 `404` + `{ "detail": "no_report" }`

**`CompetitorReportSnapshot` 形状（v1，字段稳定）：**

```typescript
type CompetitorReportSnapshot = {
  version: 1;
  meta: {
    title: string;
    period: string;              // 如 "2025"
    currency_unit: "万元";
    company_count: number;
    source_filename: string;
    uploaded_at: string;           // ISO 8601
    uploaded_by: string;
    parser_version: string;
  };
  companies: Array<{
    id: string;                    // 稳定 slug，如 "yycq" | "37"
    label: string;                 // 显示名，如「本公司」
    short?: string;                // 如 "YYCQ"
    color?: string;                // 可选；缺省走 UI 色板
  }>;
  sections: Array<{
    id: string;                    // sec-01 … sec-09（sec-09 含 sec-09-10～15 子锚点）
    title: string;
    blocks: Array<
      | {
          kind: "table";
          anchor: string;          // 如 sec-01-2
          headers: string[];
          rows: Record<string, string | number | null>[];
        }
      | { kind: "narrative"; anchor?: string; markdown: string }
      | { kind: "kv"; anchor: string; items: Record<string, string> }
    >;
  }>;
  warnings: string[];
};
```

### 4.3 摘要 / 探活

- **路径**：`GET /api/competitor/summary`
- **响应**：

```json
{
  "updatedAt": "2026-06-08T12:00:00Z",
  "title": "行业财报汇析 — 2025年",
  "company_count": 8,
  "has_report": true
}
```

- **路径**：`GET /api/competitor/report/meta` — 仅 `meta` + `warnings` 字段

- **说明**：展示路由固定 `/competitor`；数据存 `{upload_dir}/competitor/report.snapshot.json`；与 `finance_path` 无关。
- **数值**：带 `%` 的表单元格解析为**百分点**（如 `41.4%` → `41.4`），非 0～1 小数；`parser_version >= 1.1.0` 起生效，旧 snapshot 须重新上传。

### 4.4 纵向对比报告（`view_business_dashboard`）

#### 4.4.1 上传 MD（管理员 · 人工修正）

- **路径**：`POST /api/competitor/admin/upload-vertical`
- **请求**：`multipart/form-data`，字段 `file`（`.md`）+ **`edition_id`（必填）**；须含 `## 1. 公司名` 等公司章节
- **存储**：`editions/{edition_id}/vertical_report.md` + `vertical.snapshot.json`
- **400**：缺 `edition_id`；或该期 `has_vertical=false` → `edition_has_no_vertical`

#### 4.4.2 上传 PDF zip（管理员 · Docling · 推荐）

- **路径**：`POST /api/competitor/admin/vertical-ingest`
- **请求**：form `file`（`.zip`）+ **`edition_id`（必填）**；zip 内各公司 `.pdf`（文件名含 canonical 代号如 `wm`、`37`，或 `wm2025.pdf`；**生产中文文件名**须在 `{upload_dir}/competitor/vertical_company_rules.json` 或 `VERTICAL_COMPANY_RULES_JSON` 配置规则，不入 Git）
- **响应**：`{ "ok": true, "job_id": "ving_…", "status": "queued", "edition_id": "…" }`
- **轮询**：`GET /api/competitor/admin/vertical-ingest/{job_id}`
- **存储**：`editions/{edition_id}/vertical.snapshot.json`；PDF → `editions/{edition_id}/vertical/pdfs/`；共用 Docling，不走 bigpdf 知识库

#### 4.4.4 纵向 PDF 直显（管理员 · 仅存档 / 读取）

- **路径**：`POST /api/competitor/admin/vertical-pdf-zip` — form `file` + **`edition_id`**；不调用 Docling，写入 `editions/{id}/vertical/pdfs/{company_id}.pdf` + `meta.json`
- **路径**：`GET /api/competitor/vertical-pdf/meta?edition=` — 默认 current；404：`no_vertical`（期次关闭纵向）或 `no_vertical_pdfs`
- **路径**：`GET /api/competitor/vertical-pdf/{company_id}?edition=` — 鉴权后返回 PDF（`company_id` 须匹配 `^[a-z0-9][a-z0-9_-]{0,31}$`）
- **展示**：`/competitor/vertical?edition=` **优先** PDF 直显；无 PDF 存档时回退 `GET /vertical-report`

#### 4.4.5 读取 snapshot

- **路径**：`GET /api/competitor/vertical-report?edition=` — 默认 current
- **响应**：`VerticalReportSnapshot`；优先读 `editions/{id}/vertical.snapshot.json`（`2025-annual` 可读根目录旧路径直至迁移）
- **404**：`no_vertical`（`has_vertical=false`）；`no_vertical_report`（允许纵向但未上传且无 fixture）
- **路径**：`GET /api/competitor/vertical-report/meta?edition=` — 仅 `meta` + `warnings` + `company_count`
- **说明**：展示路由 `/competitor/vertical`；财务后台仅对 `has_vertical` 期次展示上传；公司 `id` 映射 canonical peer slug

### 4.5 多期次（1.2.3.e · draft）

> 规制源：[`features/1.2.3.e-竞品财报多期次.md`](../features/1.2.3.e-竞品财报多期次.md)。**e-3 纵向已绑定 edition**；e-4 收口时再标 baseline。规划或行为变更时同步改 feature + 本节。

| 方法 | 路径 | 鉴权 | 说明 |
|------|------|------|------|
| GET | `/api/competitor/editions` | view_business_dashboard | 期次列表；含 `is_current`、`period_label`、`has_vertical` |
| GET | `/api/competitor/report` | 同上 | 默认 **current**；`?edition=` 指定期次 |
| GET | `/api/competitor/report/meta` | 同上 | 同上 |
| GET | `/api/competitor/summary` | 同上 | 基于 **current** |
| POST | `/api/competitor/admin/editions` | admin | 创建期次 meta |
| POST | `/api/competitor/admin/upload` | admin | form 必填 `edition_id` + `file`；写入该期目录 |
| POST | `/api/competitor/admin/current` | admin | `{ "edition_id" }` 设置侧栏默认 |
| GET | `/api/competitor/vertical-report` 等 | 同上 | `?edition=`；`has_vertical=false` → 404 `no_vertical` |
| POST | `/api/competitor/admin/upload-vertical` 等 | admin | form 必填 `edition_id`；`has_vertical=false` → 400 `edition_has_no_vertical` |

存储：`{upload_dir}/competitor/editions/{edition_id}/`（含可选 `vertical_report.md` / `vertical.snapshot.json` / `vertical/pdfs/`）+ `current.json`（见 feature §3.2）。迁移会把根目录旧纵向幂等迁入 `editions/2025-annual/`。

```ts
type VerticalReportSnapshot = {
  version: 1;
  meta: {
    title?: string;
    parser_version?: string;
    uploaded_at?: string;
    uploaded_by?: string;
    source_filename?: string;
    data_source?: "fixture";
  };
  intro: Array<{ kind: "narrative"; markdown: string }>;
  companies: Array<{
    id: string;           // canonical slug，如 37 / wm
    snap_id: string;      // 锚点，如 v-37
    name: string;         // MD 章节标题中的公司名
    sections: Array<{ id: string; title: string }>;
    blocks: Array<
      | {
          kind: "table";
          anchor: string;
          headers: string[];
          rows: Record<string, string | number | null>[];
        }
      | { kind: "narrative"; anchor?: string; markdown: string }
    >;
  }>;
  warnings: string[];
};
```

---

## 5. 流程文档规则（读写）

> 权限要求：以下接口均为**管理员（admin/管理层）**可用，未登录返回 401，非管理员返回 403。

- **读取规则**：`GET /api/process-doc/rules`
  - **用途**：供流程文档页「规则管理」区块展示与编辑；返回完整 `process_rules.json` 内容。
  - **响应**：与 `backend/data/process_rules.json` 结构一致，至少包含 `schema_version`、`process_types`；每项流程类型含 `id`、`name`、`description`、`output_schema`、`prompt_instruction`。

```json
{
  "schema_version": "1",
  "process_types": [
    {
      "id": "finance_workflow",
      "name": "标准财务业务流程",
      "description": "步骤、责任角色、输入输出、时限",
      "output_schema": { "title": "流程名称", "steps": [], "roles": [] },
      "prompt_instruction": "请将用户的自然语言描述转化为..."
    }
  ]
}
```

- **保存规则**：`PUT /api/process-doc/rules`
  - **请求体**：与上述响应结构一致的 JSON；`process_types` 不能为空，且每项必须包含 `id` 与 `prompt_instruction`。
  - **响应**：成功返回 `{ "ok": true }`；校验失败返回 422，写入失败返回 500 及 `detail`。
  - **说明**：保存后写回 `backend/data/process_rules.json`，后续「生成流程文档」即使用新规则（生成时后端会重新读取规则文件）。

---

## 6. 知识库（ACL / 文档上传与共享）

本模块用于「知识库页 / AI 互动页 / 管理后台」联动验收。核心约定：

- **文档与表的“读权限”默认随知识库（collection）归属决定**（assignment）。
- **文档所有者永远可读**（在管理后台默认可读模板中强制勾选并置灰）。
- **MultiDept/MultiProject 的可读范围**由“共享时选择的部门/项目范围（share_scope）”决定（管理后台只读展示）。
- **ManagementPublic（管理层资料库）**：非全员；仅 `roles` 含「管理层」的用户可读。文件夹 `share-add-scope` 传 `target: "management"` 后，文件夹内文档绑定 `c_management_public_1`，并写入 `kb_special_doc_acl.allow_management`。
- **系统 admin** 保留知识库全库 bypass；**管理层角色**不再全库 bypass，走常规 scope + 管理层规则。

### 6.1.1 文件夹分享（share-add-scope）

- **路径**：`POST /api/knowledge/folders/{folder_id}/share-add-scope`
- **target**：`company` | `department` | `project` | **`management`**
- **management**：追加 `ManagementPublic` collection；同步 subtree 文档的 special doc ACL（`allow_management: true`）与 `kb_document_shares`（`target_kind: ManagementPublic`）。

```json
{
  "target": "management",
  "access_kind": "public",
  "department_ids": [],
  "project_ids": []
}
```

可与 `company`/`department`/`project` 叠加（前端以独立 checkbox「同时分享给管理层」发起第二次请求）。

### 6.1 知识库可选项（供 AI 互动页加载范围）

- **路径**：`GET /api/knowledge/options`
- **用途**：返回当前用户可见的 collections/tables，以及默认选中项。

```json
{
  "collections": [
    {
      "collection_id": "c_company_public_1",
      "type": "public",
      "space_type": "CompanyPublic",
      "name": "公司财务规章制度"
    }
  ],
  "tables": [],
  "default_selected_collection_ids": [],
  "default_selected_table_ids": []
}
```

### 6.2 我的知识库文档（上传 / 列表 / 删除 / 共享）

- **列表**：`GET /api/knowledge/my-documents`

```json
{
  "items": [
    {
      "doc_id": "ud_xxx",
      "title": "文件标题",
      "original_filename": "a.txt",
      "collection_ids": ["c_private_dyn_user"]
    }
  ]
}
```

- **上传**：`POST /api/knowledge/my-documents/upload`（multipart，form-data `file`）

```json
{
  "ok": true,
  "doc_id": "ud_xxx",
  "title": "a",
  "private_collection_id": "c_private_dyn_admin",
  "chunk_count": 1
}
```

- **删除**：`DELETE /api/knowledge/my-documents/{doc_id}`（仅 owner）
- **共享到**：`POST /api/knowledge/my-documents/{doc_id}/share`

```json
{
  "kb_kind": "DeptPublic",
  "department_ids": [],
  "project_ids": [],
  "company_public": false
}
```

- **默认行为**：
  - `Dept*`：未传 `department_ids` → 默认取当前用户部门
  - `Project*`：未传 `project_ids` → 默认取当前用户参与项目
  - `Multi*`：同上（默认取当前用户部门/参与项目）

### 6.3 AI 问答（按可见范围检索）

- **路径**：`POST /api/knowledge/ask`

```json
{
  "query": "问题文本",
  "selected_collection_ids": ["c_company_public_1"],
  "selected_table_ids": []
}
```

### 6.4 管理后台：知识库类型默认可读（模板）

- **路径**：`GET /api/settings/kb-meta/default-read-policies`
- **说明**：`policy.allow_owner` 永远为 `true`（强制勾选不可取消）。

```json
{
  "tenant_id": "tenant1",
  "items": [
    { "kb_kind": "ProjectPublic", "policy": { "allow_project_member": true, "allow_owner": true } }
  ]
}
```

- **保存**：`PUT /api/settings/kb-meta/default-read-policies`（后端会强制 `allow_owner=true`）

### 6.5 管理后台：特殊知识库 · 文件夹读权限

- **路径**：`GET /api/settings/kb-meta/special-docs`
- **归集规则**：按**文件夹**一行（含子树内全部文档），不再逐文档列出；绑定特殊 collection 的文件夹及其子树文档合并展示。
  - `special_collections` 用于展示“特殊知识库”的中文名称/类型
  - `doc_count` 子树文档数；`share_scope` 来自文件夹共享元数据
  - 未归入任何特殊文件夹、且存在「单篇共享」记录的文档归入 `folder_id: "__unfiled__"`（「单独共享（未挂文件夹）」）；私人「未归档」文档不在此列
- **保存**：`PUT /api/settings/kb-meta/special-docs`，`items[].folder_id` + `acl`；保存时对该文件夹子树内全部文档写入 `kb_special_doc_acl`（兼容旧字段 `doc_id` 单篇保存）
  - `share_scope` 仅用于展示 Multi* 的共享范围（部门/项目），不在后台修改
  - Multi* 默认不会返回 `allow_all=true`；CompanyPublic 默认会显示 `allow_all=true`

```json
{
  "items": [
    {
      "folder_id": "f_6f3638e4513f492c9610ddb5dda77c20",
      "name": "竞品财报25",
      "owner_username": "example_lead",
      "doc_count": 339,
      "special_collections": [
        { "collection_id": "c_management_public_1", "label": "管理层资料库", "space_type": "ManagementPublic" }
      ],
      "share_scope": { "kinds": ["DeptPublic", "ManagementPublic"], "department_ids": ["财务部"], "project_ids": [] },
      "acl": { "allow_management": true, "allow_owner": true }
    }
  ]
}
```

---

## 7. Docling Sidecar（内网，`docker/docling-sidecar`，不对外暴露）

仅供 **backend** 在 `DOCLING_MODE=http` 时调用，**不**作为前端或公网 API。

### 7.1 健康检查

- **路径**：`GET /health`
- **响应示例**：

```json
{
  "ok": true,
  "docling_version": "Docling CLI version x.y.z"
}
```

### 7.2 解析（multipart 上传）

- **路径**：`POST /convert`
- **请求**：`multipart/form-data`，字段名 `file`，内容为待解析文件（与 Docling 支持的格式一致，如 PDF）。
- **成功响应**：`application/json`

```json
{
  "markdown": "# 由 Docling 导出的 Markdown 全文",
  "document": {},
  "docling_version": "Docling CLI version x.y.z"
}
```

- **字段说明**：
  - `markdown`：与本地 `docling --to md` 等价的文本。
  - `document`：与本地 `docling --to json` 等价的结构化对象（JSON 可序列化）。
  - `docling_version`：sidecar 内 Docling CLI 版本信息（可选）。

- **错误**：HTTP 4xx/5xx，`detail` 为可读错误信息；超时返回 504。

**backend 侧约定**：将 `DOCLING_HTTP_BASE_URL` 设为 sidecar 根地址（如 `http://docling:8080`），由 [backend/services/docling_runner.py](backend/services/docling_runner.py) 请求 `POST {base}/convert` 并写入 `archive/full.md`、`archive/full.json`。

---

## 8. 股权全景（实验性，前缀 `/api/equity`）

> **说明**：供内网 `/equity` 及 `/analysis`、`/compare`、`/targets` 等页使用；**为临时增加能力，后续可能移除**。  
> **可见性（2026-05）**：侧栏入口与全部只读/导入 API **仅管理员**（`admin` 角色）；非管理员访问路由将重定向，接口返回 403。

- **最新快照**：`GET /api/equity/snapshots/latest`
- **目标主体列表**：`GET /api/equity/targets`（可选查询参数以实现为准）
- **地理聚合**：`GET /api/equity/targets/geo`、`GET /api/equity/entities/geo`
- **实体检索与详情**：`GET /api/equity/entities/search`、`GET /api/equity/entities/{entity_id}`
- **图谱**：`GET /api/equity/graph/ownership`、`GET /api/equity/graph/panorama`
- **分析**：`GET /api/equity/analysis/summary`、`GET /api/equity/analysis/compare`
- **导出**：`GET /api/equity/export/subgraph`、`GET /api/equity/export/csv`
- **管理导入**（内网后台/运维）：`POST /api/equity/admin/import*` 系列（CSV/压缩包/天眼导出等，详见实现与 README）
  - **权限要求**：管理员（admin/管理层）；未登录 401，非管理员 403。

---

## 9. AI 互动（前缀 `/api/ai-interaction`）

- **对话**：`POST /api/ai-interaction/chat`
  - **用途**：AI 互动页发送消息，支持纯对话、RAG 检索与“显式文档引用直读”三种模式。
  - **请求体新增字段**：
    - `attached_doc_ids: string[]`（可选）：前端 composer 附件中显式引用的文档 ID（如 `ud_xxx`）。
  - **行为约定**：
    - 当 `attached_doc_ids` 或显式 `folder_ids` 存在时，后端优先走“文档直读模式”，直接读取文档内容注入模型上下文；
    - 仍会执行 ACL 过滤，仅允许当前用户可访问文档参与回答；
    - 若同时显式选择 `collections/tables`，可在直读回答后追加知识库证据补充。
  - **响应补充字段**（按场景返回）：
    - `read_mode: "direct"`：表示本次走了直读模式；
    - `skipped_note`：提示被跳过的未解析/无权限文档数量说明。

---

## 10. Agent / Hermes（前缀 `/api/agent`，内网）

- **流式对话**：`POST /api/agent/chat/stream`（SSE）
  - **用途**：AI 内网 Agent 模式；可带 `kb_scope`、`X-Agent-Run-Id`、`mode`（auto/fast/standard/deep）。
  - **汇报助理**：`assistant=report`（或 `mode=work_report`）时后端强制 skill 白名单 + 汇报 folder RAG scope，默认 `skip_kb_prefetch`；落库权威仍是 §11，不依赖 MCP persist。
  - **行为**：按 tier 走 fast path / Hermes lite / Hermes full；可选 native MCP 成稿（`HERMES_NATIVE_MCP_REPLY`）。

### 10.1 Hermes MCP 会话桥（内网，前缀 `/api/internal/hermes`）

仅供 **Hermes MCP 子进程** 回调 backend 解析 `session_key` → JWT / kb_scope / ask budget。**不**对浏览器暴露。

- **鉴权**：请求头 `X-OrientG-MCP-Bridge-Secret` 须等于 `ORIENTG_MCP_BRIDGE_SECRET`（生产必填专用密钥；开发可回退 `AUTH_SECRET`）。
- **解析会话**：`POST /api/internal/hermes/session/resolve`
  - 请求：`{ "hermes_session_key": "orientg-..." }`
  - 成功：`{ "ok": true, "user_token": "...", "kb_scope": {}, "allow_kb_write": bool, "orientg_route": str|null, "native_mcp_reply": bool }`
  - 失败：403（密钥无效）、404（session 未登记或过期）
- **消费 ask 预算**：`POST /api/internal/hermes/session/kb-ask-budget/consume`
  - 请求：`{ "hermes_session_key": "..." }`
  - 响应：`{ "ok": true|false, "denied": bool, "reason": str? }`

---

## 11. 工作汇报（前缀 `/api/work-reports`，1.2.4.a）

> 详细验收与可见性见 `specs/features/1.2.4.a-页面汇报闭环.md`。鉴权：登录 JWT；读写默认 owner；负责人/管理层可读部门相关条目（以实现为准）。

- **Bootstrap**：`GET /api/work-reports/assistant/bootstrap` → ensure 汇报目录 + `kb_scope.selected_folder_ids`
- **草稿**：`POST /api/work-reports/draft`（`report_kind` / `period` / `title` / `body_md` / 可选 `report_id`）
- **定稿 / 提交 / 飞书重试**：`POST /api/work-reports/finalize` · `submit` · `feishu-retry`（body：`{ "report_id" }`）
- **列表 / 详情 / 删除**：`GET /api/work-reports/list`、`GET /api/work-reports/{report_id}`、`DELETE /api/work-reports/{report_id}`
- **跨期提示**：`GET /api/work-reports/hints/cross-period`
- **合成 / 过滤**（负责人路径）：`POST …/synthesize/personal-weekly|personal-monthly|dept-weekly`、`POST …/filter-basic-finance-ops`、`POST …/rebuild-dept-weekly-open-cross`
- **响应卡片**：写接口可附 `card`（前端结果卡；**正文权威以 HTTP 落库字段为准**）

### 11.1 飞书管理（前缀 `/api/admin`，admin）

- **身份映射**：`GET/PUT/DELETE /api/admin/feishu/identity…`
- **Bot 状态 / 到期轻推**：探测与 `due-push`（默认 dry-run）
- **长连接事件入口**：`POST /api/admin/feishu/bot/event`（内网 Gateway；`FEISHU_BOT_EVENT_TOKEN` 或 admin JWT；**禁止**公网 Webhook）

---

## 12. 账号偏好（前缀 `/api/auth`）

> 实现：`backend/routers/auth.py` + `backend/services/user_preferences_store.py`（表 `user_preferences`，Alembic `20261216_125a_user_prefs`）；前端 `frontend/app/contexts/ThemeContext.tsx`、`lib/theme.ts`。UI 见 [`specs/ui/theme-and-settings.md`](../ui/theme-and-settings.md)。

| 方法 | 路径 | 鉴权 | 说明 |
|------|------|------|------|
| GET | `/api/auth/me` | 登录 JWT | 新增字段 `preferences: { "theme": "dark" \| "light" \| "system" \| null }`；读取失败（如迁移未执行）时为 `{ "theme": null }`，不影响登录 |
| GET | `/api/auth/preferences` | 登录 JWT（且用户仍存在） | 仅本人；无记录时 `{ "theme": null }`。未登录 401，用户已删除 403 |
| PUT | `/api/auth/preferences` | 同上 | 请求体 `{ "theme": "dark" \| "light" \| "system" }`；字段白名单（多余字段 422）；用户名取自 JWT，不接受请求体指定。响应 `{ "theme": "..." }` |

- 用户名按小写存储；只存外观偏好，不存业务数据。
- 前端取值优先级：服务端偏好 > 本人 localStorage 缓存（仅防首屏闪烁）> 默认深色；登出/会话失效时清缓存回到深色。
