# PR #31 经营数据看板 — Review 问题清单与后续要求

| 项 | 内容 |
|----|------|
| PR | #31 `feat(business-analysis): 经营数据看板模块1-4与项目核算明细`（merge `2193afa`，功能提交 `2ab0e7e`） |
| 范围 | `backend/routers/business_analysis.py`、`backend/services/business_source_parser.py`、`frontend/app/components/BusinessDashboard.tsx`、`frontend/app/components/business-analysis/**`、`frontend/app/finance/page.tsx`（上传）、`frontend/app/globals.css` |
| 对照 | `规则/提交检查清单.md`、`规则/规则.md`、[`specs/api/api-contract.md`](../../specs/api/api-contract.md)、[`specs/features/1.2.0.a-权限模型与页面可见性.md`](../../specs/features/1.2.0.a-权限模型与页面可见性.md)、`frontend-design` 约束 |
| Review 日期 | 2026-12-11 |

> 本文件会进入公开仓库：按《规则》§零.1，**文中不出现真实项目名、人名、金额**；需要举例时用「项目 A」「人名项目」等占位。

---

## 1. CI 失败原因与本轮修复

**现象**：Action 构建 frontend 镜像时 `next build` 的 ESLint 阶段失败（`@typescript-eslint/no-unused-vars` 为 error 级），镜像打不出。

| 文件 | 未使用的符号 | 处理 |
|------|--------------|------|
| `BusinessDashboard.tsx` | `PlaceholderModule` | 删除 |
| `ProfitTreemap.tsx` | `NODE_H` | 删除 |
| `ProjectAccountingModule.tsx` | `OverseasDonut`、`FlowAchievementBar`、`MonthlyTrendChart`（组件）；`RATIO_W`、`AXIS_X`（常量） | 删除，并移除随之不再使用的 `BarChart/Bar/Legend/LineChart/Line`、`ChartPanel`、`BUSINESS_CHART_COLORS` import |
| `ProjectDetailModule.tsx` | `BarChart`（import）、`MonthlyTrend`（组件） | 删除，并移除随之不再使用的 `ReferenceLine`、`ChartPanel`、`PROFIT_POS/PROFIT_NEG` |

另外删除了 ESLint 查不出来的**整份未引用文件** `ProfitTreemapVertical.tsx`（213 行，无任何 import）。

**本地验证**（在 `frontend/` 下）：

```powershell
npx next lint     # ✔ No ESLint warnings or errors
npm run build     # exit 0，全部路由产物生成
```

**根因**：PR 合入前未在本地跑 `npm run build`，迭代过程中替换掉的旧图表组件没有删掉；合并时 CI 是红的。

---

## 2. Code review 发现（按严重度）

状态说明：✅ 本轮已在仓库修复；⏳ 留给作者 / 团队跟进（见 §4）。

### P0 — 阻断 / 规则硬伤

| # | 问题 | 状态 |
|---|------|------|
| P0-1 | CI 构建失败（§1）。 | ✅ |
| P0-2 | **公开代码写死真实业务名称**：`build_profit_drivers` 的树状图里硬编码了 4 个真实项目名作兜底叶子、1 个排除项目名，以及「不参与核算项目」下一个**以负责人称谓命名的项目**和一个真实研发项目名。违反《规则》§零.1（公开仓库不得出现可识别主体/人名/真实项目信息）。 | ✅ 改为从数据源推导：分组下的明细行取自「利润构成」sheet 中该分组行之后、下一个结构行之前的行；项目叶子取自「项目列表」归属 + 「项目核算」利润；需要隐藏的项目改为运行时配置 `{UPLOAD_DIR}/business_analysis_treemap.json`（`uploads/` 已 gitignore）。用本地真实数据源对比，四个接口输出与修复前**逐字节一致**。⚠️ 名称仍存在于 git 历史 `2ab0e7e`，是否改写历史由仓库负责人决定（见 §4-11）。 |
| P0-3 | **上传会直接写坏线上数据源**：`/upload` 接受任意 `.xlsx/.xls`、不校验内容、无大小上限，直接覆盖数据源。上传错文件后所有读接口 500（缺 sheet 时 `KeyError`）；`.xls` 实际 openpyxl 读不了。 | ✅ 仅接受 `.xlsx`，上限 50MB（超出返回 413）；先写临时文件并校验必需 sheet（`利润表/现金流量表/资金/流水`），通过后 `os.replace` 原子替换，失败返回 400 且不动旧文件。财务后台 `<input accept>` 同步为 `.xlsx`。 |
| P0-4 | **数据源缺失或损坏时接口 500**：`load_source_cached` 先 `p.stat()`，新环境未上传文件时抛 `FileNotFoundError`；文件损坏时 openpyxl 抛异常；空数据源时 `build_project_detail` 对 `int("")` 抛 `ValueError`。 | ✅ 缺失/损坏/缺 sheet 时返回空结构（200），日志只记文件名和异常类型。 |

### P1 — 正确性 / 架构 / 合规

| # | 问题 | 状态 |
|---|------|------|
| P1-1 | **数据源不唯一**：`DEFAULT_SOURCE_PATH = parents[3]` 指向仓库**之外**的开发目录，并按 mtime 在它和上传文件之间「取较新」。开发目录副本可以覆盖财务正式上传的数据，这和《规则》§三「财务通过后台上传」的流程冲突；在容器里 `parents[3]` 会解析到 `/`。 | ✅ 唯一来源改为 `{UPLOAD_DIR}/网页经营分析数据源.xlsx`。本地开发请把文件放到 `uploads/`（或走财务后台上传）。 |
| P1-2 | **报告期默认值是凭空写的**：资金 sheet 无数据时 `report_month` 固定为 9，四处重复。 | ✅ 抽出 `_report_month()`：先取资金最新时点，没有时取本年利润表最新月份。 |
| P1-3 | **上传无审计**（《规则》§四「最小权限与审计」）。 | ✅ `_require_admin` 改为返回用户名（原来返回 `None`，调用方不受影响）；上传成功记录 `by=<用户> bytes=<n>`，不记录内容。 |
| P1-4 | **契约 / 权限规制未更新**（清单 §二）：新增 5 个端点和切换上传路径，`api-contract.md`、`1.2.0.a` 都没写。 | ✅ `api-contract.md` 新增 §3A（数据源、必需 sheet、缓存、报告期、鉴权、上传约束），旧 §3 标注「前端已无调用、兼容保留」；`1.2.0.a` 后端鉴权条目补充新端点。同时把 §3 示例里的真实项目名换成了占位。 |
| P1-5 | **跨模块耦合 + 格式化 bug**：经营分析组件从 `competitor/lib/format.ts` 引 `formatDecimal1`，该函数沿用了竞品页「1990–2099 的整数当年份显示」的规则，导致恰好四舍五入成整数 2026 万元的金额显示成 `2026`（没有千分位）。 | ✅ 移到 `business-analysis/format.ts`，去掉年份规则；从 competitor 中删除这个函数（没有其它调用方）。 |
| P1-6 | **前端请求竞态 / 重复请求**：`useProjectDetail` 快速切换项目时，旧请求的响应可能覆盖新项目的数据；总览数据在 `BusinessDashboard` 和 `OverviewModule` 各请求一次。 | ✅ 加取消标记；总览改为父组件请求一次后通过 props 传下去。 |
| P1-7 | **资源治理**（《规则》§二）：多个请求同时到达时会各自整本解析（含明细账），没有加锁。 | ✅ 首次解析加锁串行。⏳ 每次 `project-detail` 请求都要全量扫描明细账（算上年同期时扫两遍），见 §4-7。 |
| P1-8 | **缺方案 / 规制文档**（清单 §二「新功能须有方案文档」、《规则》§三「先方案论证再执行」）：没有 `规划/` 论证，也没有 `specs/features/` 可验收规制，指标口径只写在代码注释里。 | ⏳ §4-3 |
| P1-9 | **代码里写死的口径假设，未经财务确认**（《规则》「禁止编造」）：<br>• 4.x 税金及附加 = 主营收入 × 6% × 12%（估算，不是取数）<br>• 人均收入 = 收入 × 1.06 ÷ 人数<br>• 总览「海外资金」只取资金归属 = `香港`，而 3.2「海外流水」取入账归属 = `海外`，两处海外口径不一致<br>• 「项目核算」sheet 按列号解析（`r[1+m*3]`、`r[37+m*2]`，明细账 `r[25]`），列位写死为「本年 3 列×12 + 上年 2 列×12」，表头变动会静默错位<br>• 注释提到「随机数导致的流水与收入量级差异忽略」，说明开发期用的是随机数据 | ⏳ §4-4 |
| P1-10 | **UI 偏离设计基线**（清单 §二「UI baseline 须更新 `specs/ui/`」、`frontend-design` 约束）：大量硬编码颜色（`#f59e0b`、`#589fe7`、`#2a6f79`、橙色堆叠色阶、`#67e8f9` 表头、`#0a1421→#0d1b2c` 天蓝渐变卡片），没有走 `BUSINESS_CHART_COLORS`；页面壳层也从 zinc 改成了 sky 渐变；没有 `specs/ui/` 规制。 | ⏳ §4-5 |
| P1-11 | **错误状态不可区分**：401（登录过期）、403、500、真的没数据，前端都显示「暂无数据」。 | ⏳ §4-6 |

### P2 — 可维护性 / 清理

| # | 问题 | 状态 |
|---|------|------|
| P2-1 | 后端返回了前端从未使用的字段：`project-accounting.accountingTable`、`monthlyTrend`、`profitByProject`、`overseasRatio.overseasRatioPct`、`projects[].cost/other`（恒为 0）、`project-detail.peopleFlow`、`monthlyTrend`、`overview.period.latestMonth` 等。 | ⏳ §4-8 |
| P2-2 | 旧链路成了孤儿：`/api/business/*` 路由、`business.xlsx`、`scripts/seed_business_dashboard_xlsx.py`、`scripts/restore_business_xlsx.md` 已经没有前端调用；财务后台「月份（可选）」输入框新旧接口都不读。 | ⏳ §4-9 |
| P2-3 | 单文件过大、重复代码：`ProjectAccountingModule.tsx` 约 800 行、`ProjectDetailModule.tsx` 约 950 行；`ProjectTargetChart` 和 `ProfitTargetChart` 的轴/条形逻辑几乎相同；`MonthRows` 和 `ComparisonRows` 重复；各文件各有一套 `signed/fmtNeg/fmtAmount/fmtPct` 格式化函数。 | ⏳ §4-10 |
| P2-4 | `globals.css` 新增 `.proj-list-scroll` / `.proj-scroll-thin`：只是按类名主动启用的滚动条样式，没有元素级或全局选择器，作用域可控，**可以接受**。小问题：Firefox 回退只覆盖了 `.proj-list-scroll`；注释里的「3.3/3.4/3.6」编号没有对应的规制文档可查。 | ⏳ 随 §4-5 一并处理 |
| P2-5 | `changelog.md` 没有记录本功能（清单 §三）。 | ⏳ §4-3 |
| P2-6 | （**不是 PR #31 引入的**，顺带记录）`backend/services/data_parse_chat.py` 注释和 `backend/tests/test_data_parse_chat_auto_chart.py` 用了真实项目名作示例，同样违反 §零.1。 | ⏳ 由该模块负责人替换为占位 |

---

## 3. 检查清单 / 规则 / 架构对照

| 条目 | 结论 |
|------|------|
| 清单 §一 敏感项：`.env`、`uploads/`、构建产物未入库 | ✅ 符合 |
| 清单 §一 / 规则 §零.1：公开仓库不得出现真实主体、项目、人名 | ❌→✅ 代码已修（P0-2）；git 历史仍有，待决定（§4-11） |
| 清单 §一：不写死密钥 / 内网地址 | ✅ 符合（鉴权沿用现有 JWT + `_require_*`） |
| 清单 §二：API 变更同步 `api-contract.md` | ❌→✅ 本轮已补 §3A |
| 清单 §二：新功能须有方案 + `specs/` 规制 | ❌ 待作者补（§4-3） |
| 清单 §二：UI baseline 变更须更新 `specs/ui/` | ❌ 待作者补（§4-5） |
| 清单 §二：环境变量 / 依赖变更 | ✅ 不涉及（新增的运行时配置文件放在 `UPLOAD_DIR`，不是环境变量） |
| 清单 §三：`待更新计划` / `changelog` | ❌ 待作者补（§4-3） |
| 清单 §四：本地 build 无报错 | ❌→✅ 本轮已修，`npm run build` 通过 |
| 清单 §四：无调试代码 | ✅ 未发现 `console.log` / `print` |
| 清单 §四.五：DB 变更 | ✅ 不涉及（纯文件解析，不落库） |
| 规则 §三：财务通过独立后台上传、仅管理员 | ✅ 上传 `_require_admin`；读接口 `_require_view_business_dashboard`，和竞品财报同一组 |
| 规则 §四：仅内网 / 无第三方 / 本地化 | ✅ 不调用外部服务、不用外部 CDN |
| 规则 §四：审计、日志脱敏 | ❌→✅ 已补上传审计；日志不再输出完整路径和指标 |
| 规则 §二：资源治理 | ⚠️ 已加解析锁；明细账逐请求全量扫描待优化（§4-7） |
| 规则「禁止编造」 | ⚠️ 写死的估算口径待财务确认（§4-4） |
| 架构：薄路由 + service 解析（仿 competitor parser/store 分层） | ✅ 方向正确；现已有单测覆盖鉴权、上传、健壮性 |
| 架构：前后端契约以固定 JSON 形状为准 | ⚠️ 有类型定义（`types.ts`），但存在冗余字段（P2-1） |

---

## 4. 给作者的后续操作要求

1. **PR 前本地必跑，CI 必须是绿的才能合**
   - `frontend/`：`npx next lint` 和 `npm run build` 都要 0 错误；
   - 后端：`python -m pytest backend/tests/test_business_analysis_api.py -q`；
   - 合并前在 PR 页面确认 Action（frontend 镜像构建）是绿的，红的不要点合并。

2. **不提交死代码**：替换掉的旧组件、试验版本（例如竖版树状图）直接删，需要时从 git 历史找回；不要用 `eslint-disable` 绕过 unused-vars。

3. **补方案与规制文档**（合规硬性要求）：
   - `规划/`：经营数据看板方案论证（目标、范围、对应规则条款）；
   - `specs/features/<版本>-经营数据看板.md`：模块 1–4 的验收标准和**指标口径表**（每个指标的来源 sheet、列、公式、单位、报告期规则）；
   - `规划/待更新计划.md` 勾选对应项，`changelog.md` 记一条（注明不涉及 DB 迁移）。

4. **找财务确认口径，并写进 §4-3 的口径表**：税金及附加 6%×12% 估算、人均收入 ×1.06、海外资金只算「香港」与海外流水按「入账归属=海外」两处不一致、「项目核算」sheet 的年份/列布局。确认后：
   - 能取数的改为取数，不能取数的在页面上标注「估算」；
   - 列号解析改为**按表头名定位**，表头不符时拒绝上传或在页面提示，不要静默错位；
   - 用**真实结构、虚构数值**的 fixture 补每个模块的口径单测（fixture 里不得出现真实名称）。

5. **UI 对齐设计基线**：先读 `frontend-design` skill 和 `.cursor/rules/frontend-ui-design.mdc`；把用到的语义色（本年实际、上年同期、KPI、成本色阶、亏损色）收敛到 `BUSINESS_CHART_COLORS`（或在里面扩展有名字的 token），组件里不再直接写十六进制颜色；新建 `specs/ui/business-dashboard.md` 记录版式、配色和滚动条类（`.proj-list-scroll`）的用法。

6. **前端错误状态**：`useBusinessData` 返回 `error/status`；401 提示重新登录，403 提示无权限，5xx 提示稍后重试，只有真正空数据才显示「暂无数据，请联系财务上传」。

7. **性能**：`load_source` 时把明细账按项目建索引（`{项目: [行]}`），`project-detail` 只遍历该项目的行；上年同期不要整份递归重算。大文件（几十 MB 的明细账）要实测首次解析耗时和内存，并写进规制。

8. **精简接口**：删掉 §2 P2-1 列出的未使用字段（同步 `types.ts` 和 `api-contract.md` §3A），或者在规制里说明这些字段的用途。

9. **旧链路处理**（不要破坏性删除）：评估 `/api/business/*` 是否还有调用方，在 `api-contract.md` 标注弃用日期，然后下线路由和 `business.xlsx` 相关脚本；财务后台的「月份」输入框要么实现，要么删掉，避免误导。

10. **拆分组件**：按模块拆成 `project-accounting/`、`project-detail/` 子目录，三层条形图和可展开表格各抽成一个可复用组件；格式化函数统一放到 `business-analysis/format.ts`。

11. **git 历史里的敏感名称**：`2ab0e7e` 中仍有真实项目名和人名称谓。请负责人决定是否改写历史（会影响所有人的本地 clone）；不论是否改写，之后提交前都要执行清单 §一的扫描命令，并把本 PR 的项目名加进扫描关键词。

12. **部署前确认**：
    - 生产 `UPLOAD_DIR` 下要有数据源（由财务后台上传；新环境没有文件时页面为空，但不会报错）；
    - 如需隐藏个别项目叶子，在 `UPLOAD_DIR` 放 `business_analysis_treemap.json`（格式见 `api-contract.md` §3A），**不要写进代码**；
    - 权限冒烟（账号见 [`docs/test-accounts.md`](../test-accounts.md)）：`fin_pro01_member01`（财务部）读接口 200、上传 403；`rd_pro01_member01`（无经营数据权限）读接口 403；管理员上传错误文件返回 400 且页面数据不变，上传正确文件后页面刷新。

---

## 5. 已落地的修复（随合入后修复 PR 一并提交）

| 文件 | 改动 |
|------|------|
| `backend/services/business_source_parser.py` | 数据源唯一化（`source_path()`）；`REQUIRED_SHEETS` / `MAX_SOURCE_BYTES` / `missing_required_sheets()`；缺失、损坏、缺 sheet 时返回空结构；缓存加锁；`_report_month()`；树状图分组明细由「利润构成」推导，删除写死的真实名称；`load_treemap_exclude()` 运行时配置；`build_project_detail` 空年份保护；日志脱敏 |
| `backend/routers/business_analysis.py` | 上传：只收 `.xlsx`、50MB 上限、先校验后原子替换、审计日志；`project` 参数长度校验；树状图排除配置接线 |
| `backend/routers/settings.py` | `_require_admin` 返回用户名（兼容原调用方） |
| `backend/tests/test_business_analysis_api.py` | 新增 14 个用例：未登录 401、无权限 403、只读用户上传 403、无数据源 / 损坏数据源 200、`.xls` / 非工作簿 / 缺 sheet 返回 400 且不覆盖旧文件、有效上传后可读、报告期回退、树状图分组由数据推导、排除配置 |
| `frontend/app/components/BusinessDashboard.tsx` | 删除 `PlaceholderModule`；总览只请求一次 |
| `frontend/app/components/business-analysis/ProjectAccountingModule.tsx` | 删除 3 个死组件、2 个死常量和多余 import |
| `frontend/app/components/business-analysis/ProjectDetailModule.tsx` | 删除 `MonthlyTrend`、`BarChart` 和多余 import / 常量 |
| `frontend/app/components/business-analysis/ProfitTreemap.tsx` | 删除 `NODE_H` |
| `frontend/app/components/business-analysis/ProfitTreemapVertical.tsx` | 删除（未被引用的文件） |
| `frontend/app/components/business-analysis/format.ts` | 新增：经营分析专用 `formatDecimal1`（不再按年份特殊处理） |
| `frontend/app/components/business-analysis/{MonthlyYoyChart,WaterfallChart}.tsx` | 改为从本模块的 `format.ts` 引入 |
| `frontend/app/components/business-analysis/useBusinessAnalysis.ts` | `useProjectDetail` 防止旧响应覆盖新数据 |
| `frontend/app/competitor/lib/format.ts` | 移除 PR #31 加进来的 `formatDecimal1` |
| `frontend/app/finance/page.tsx` | 上传控件 `accept=".xlsx"` |
| `specs/api/api-contract.md` | 新增 §3A 经营分析契约；§3 标注兼容保留；示例名称改为占位 |
| `specs/features/1.2.0.a-权限模型与页面可见性.md` | 后端鉴权条目补充 `/api/business-analysis/*` |
| `docs/README.md` | 索引新增 `reviews/` |

### 5.1 合并前全量复审（2026-12-16）追加修复

| 文件 | 改动 |
|------|------|
| `frontend/app/components/business-analysis/ProjectDetailModule.tsx` | UI 迭代中又写死了一个真实项目名作「默认选中项目」（同 P0-2 性质）。改为默认选中 `projects[0]`（后端已按「端游优先、本年流水降序」排序，效果不变） |
| `backend/routers/business_analysis.py` | 上传临时文件名改为每次唯一（并发上传不再互相覆盖），校验失败或替换失败都在 `finally` 中清理临时文件；单测断言目录内无残留 |
| `frontend/app/components/OgCustomScrollbar.tsx` | 自绘滚动条去掉不完整的 `role="scrollbar"`（缺 `aria-controls`），整条标记 `aria-hidden`；消除最后一条 ESLint 告警 |
| `frontend/app/user/page.tsx` | 侧栏入口与路由都已取消后残留的不可达页面，删除 |
| `specs/api/api-contract.md` §12、`specs/ui/theme-and-settings.md`、`CHANGELOG.md` | 补账号偏好接口、主题/设置 UI 规制、DB 迁移上线说明 |

提交前的敏感信息扫描关键词应包含数据源「项目列表 / 部门列表」中的全部名称（在本机从 `uploads/` 提取后扫描，不要把名单写进仓库）。
