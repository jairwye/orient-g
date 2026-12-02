# 飞书云文档镜像与长连接机器人（1.2.4.b / c）

运维说明：在 [飞书开放平台 · 开发者后台](https://open.feishu.cn/app) 按**控制台真实菜单路径**配置两个企业自建应用，并写入项目根 `.env`（**勿提交**真实密钥）。

> 下文菜单名与权限「控制台展示名」以开放平台中文文档（2025–2026）为准。若界面改版，以 **scope 标识**（如 `docx:document`）在「权限管理」搜索框检索为准，见文末「与控制台对不上时」。

## 推荐架构：两个企业自建应用

飞书里的「机器人」是**企业自建应用的一种能力**，不是独立产品类型。Orient-G 推荐拆成两个应用：

| 应用 | 用途 | 环境变量 | 事件订阅 |
|------|------|----------|----------|
| **应用 A · 文档镜像** | 定稿后出站 Open API 创建/更新云文档、扩可见范围（**1.2.4.b**） | `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | **不需要** |
| **应用 B · 财务汇报 Bot** | 长连接收消息、到期轻推发消息（**1.2.4.c**） | `FEISHU_BOT_APP_ID` / `FEISHU_BOT_APP_SECRET` | **仅长连接**（禁止公网 Webhook） |

**为何拆开：** 镜像只需文档/协作者 API 权限；Bot 需要事件订阅与单活 Gateway。合并到同一 App 时，开发/生产易抢长连接，权限面也更大。生产长期**不推荐**两套能力共用一个 App。

**过渡回退（不推荐生产长期共用）：** 若未设置 `FEISHU_BOT_*`，代码可将 Bot 凭证回退到 `FEISHU_APP_*`。联调可临时用；正式环境请配齐独立 Bot App。

云文档镜像与机器人收消息解耦：**只配镜像 App 时，b 仍可验收**；Bot 未就绪时保持 `FEISHU_CONNECTION_MODE=disabled`。

### Bot × 智能体演进（产品口径 · 与 Phase 1–3 并存）

> 运维 Phase 仍只管应用 A 镜像落盘 / 应用 B 长连接；**智能演进不改 A/B 分工**。完整裁定见总览 [§0.2](../specs/features/1.2.4-财务汇报与日程助理.md)、通道边界 [1.2.4.c](../specs/features/1.2.4.c-飞书长连接机器人.md)、后延步骤 [1.2.4.e](../specs/features/1.2.4.e-后延项.md)。

| 层 | 本仓对应 |
|----|----------|
| **通道** | 应用 B：`FEISHU_BOT_*` + WS Gateway（ACK / 转发 / 轻推）；私聊 + 群收消息 |
| **编排** | Hermes + Skill（现 `work_report`；可多 Skill）；Gateway **不**跑模型 |
| **权威** | 汇报 = KB + finalize/submit；任务终局 = Vikunja（**d**）；飞书消息 / 气泡 **不是**唯一真相 |

落地顺序（摘要）：① 稳 Bot×Hermes 读/写边界 + 身份映射（**c**）→ ② 群只读摘要 / 待办候选（不落权威，**e**）→ ③ Vikunja 就绪后确认卡片建任务（**e** 依赖 **d**）→ ④ 再评重模型乱群聊（不先换底座）。**不做：** 合并 A/B 成超级 Bot；未接 Vikunja 大规模自动建任务；智能堆进 Bot 本体。企微 / WorkBuddy 本期不作为通道。

---

## 权限生效层级（必读）

在控制台勾选权限 ≠ 立即可调正式 API。自建应用常见链路：

1. **开发配置 → 权限管理** → 搜索并勾选 → **开通权限** / **批量开通**（此时多为「已申请」，正式租户未必已生效）。
2. **应用发布 → 版本管理与发布** → **创建版本** → 核对「应用能力、权限变更」与**可用范围** → **保存**。
3. 弹窗中 **申请线上发布**（或免审时的确认发布）。
4. 企业管理员在 **飞书管理后台 → 工作台 → 应用审核**（或企业配置的飞书审批）通过后，该版本内的权限才对正式租户生效。

| 阶段 | 说明 |
|------|------|
| 免审权限 | 租户管理员若把该权限划入免审，开通后可立即用于联调；仍建议发版固化。 |
| 需审核权限 | 必须「创建版本 → 申请发布 → 管理员审批」后正式生效。 |
| 测试企业与人员 | 切到测试版时，权限可免审立即生效；**不会**自动带到正式版，正式版需再开权限并再发版。 |

官方说明：[申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction?lang=zh-CN) · [发布与审核自建应用](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review?lang=zh-CN)

---

## 出站与代理

- 生产机须能访问 `https://open.feishu.cn`（云文档 Open API；机器人长连接同域出站）。
- 若走企业代理：仅配置后端/Hermes 进程出站代理；**禁止**把业务正文发往非飞书第三方。
- **禁止**为收飞书消息暴露公网 Webhook / 内网穿透；收消息**仅**长连接（WebSocket）。

---

## 应用 A：文档镜像 App（1.2.4.b）

代码凭证：`FEISHU_APP_*`。调用方：`backend/services/feishu_sync.py`（`tenant_access_token`）。

### 本仓库实际调用的 API（据此申请权限，勿臆造）

| API | 用途 |
|-----|------|
| `POST /open-apis/auth/v3/tenant_access_token/internal` | 取应用身份 token |
| `POST /open-apis/docx/v1/documents` | 创建 docx（可选 `folder_token`） |
| `GET/POST .../docx/v1/documents/{id}/blocks/{id}/children` | 列出/追加正文块 |
| `DELETE .../blocks/{id}/children/batch_delete`（及单块 DELETE 回退） | 定稿更新前清空子块 |
| `POST /open-apis/drive/v1/permissions/{document_id}/members?type=docx` | submit 时给管理层 `open_id` 加「可阅读」 |

**未使用：** 电子表格 `sheets:*`、知识库 wiki 读写、IM 发消息等。不要为本 App「顺便」开 Bot 事件订阅。

### 逐步：创建与取凭证

1. 打开 [开发者后台](https://open.feishu.cn/app)（登录企业开发者账号）。
2. 进入 **企业自建应用** 页签 → 点击 **创建企业自建应用**（**不要**创建商店应用）。
3. 填写应用名称 / 描述 / 图标 → 创建。
4. 进入该应用 → 左侧 **基础信息 → 凭证与基础信息** → 复制 **App ID**、**App Secret** → 写入 `.env` 的 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`。

### 逐步：申请 API 权限（应用身份）

路径：

`开放平台 → 开发者后台 → 企业自建应用 → [应用 A] → 开发配置 → 权限管理`

1. 打开 **权限管理**（常见为 **API 权限** 页签）。
2. 点击 **开通权限**。
3. 在搜索框粘贴下表的 **scope 标识**（比中文名更稳），勾选后 **确认开通权限**；若一次勾多项，在权限配置区使用 **批量开通**。
4. 注意区分 **应用身份权限**（`tenant_access_token`）与 **用户身份权限**页签——Orient-G 镜像全程用应用身份，请在**应用身份**下开通。

#### 应用 A 权限表

| 权限名称（控制台展示名） | scope 标识 | 用途 | 是否必需 |
|--------------------------|------------|------|----------|
| 创建及编辑新版文档 | `docx:document` | 创建文档 + 读写/删除块（定稿 upsert） | **必需** |
| 创建新版文档 | `docx:document:create` | 仅创建、不含编辑块 | 否（被上一行覆盖；若只开此项，更新正文会失败） |
| 创建云空间文件夹 | `space:folder:create` | `POST .../drive/v1/files/create_folder`（应用身份自建镜像文件夹） | **Option A 需要**（Phase 2 走 Option A 时开通 → **再发版**；日常定稿写 docx **不**依赖此项） |
| 添加云文档协作者 | `docs:permission.member:create` | `drive/v1/permissions/.../members` 扩可见范围 | **生产需要**（Phase 3：1.2.4 E2E/冒烟测通后开通并发版）；最小权限优先选此项 |
| 查看、评论、编辑和管理云空间中所有文件 | `drive:drive` | create_folder / 协作者等接口「开启任一即可」的宽权限备选 | 否（权限面大；Option A 优先 `space:folder:create`；仅当搜不到窄权限、或审核策略只放行此项时考虑） |

说明：

- 展示名与 scope 对照来自官方接口文档：[创建文档](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/create?lang=zh-CN)、[新建文件夹](https://open.feishu.cn/document/server-docs/docs/drive-v1/folder/create_folder?lang=zh-CN)（`drive:drive` **或** `space:folder:create`）、[增加协作者权限](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create?lang=zh-CN)、[文档概述 · 块 API](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/docx-overview?lang=zh-CN)。
- **`docx:document` 不足以调用 create_folder**；Option A 运维建文件夹前必须另开 `space:folder:create`（或 `drive:drive`）并**再发版**。
- **不要**为镜像单独申请 `sheets:*` 或「查看新版文档」只读权限代替 `docx:document`。
- **`.env` 与应用权限必须成对**：只写 `FEISHU_DOC_FOLDER_TOKEN` / `FEISHU_MANAGEMENT_OPEN_IDS`、却未在应用 A 开通对应能力，正式调用会失败——**不是**「只改 .env、与自建应用无关」。见下「分阶段配置」。

### 分阶段配置（推荐）

**生产目标态两项都要配齐**：`FEISHU_DOC_FOLDER_TOKEN`（含资源 ACL）与 `FEISHU_MANAGEMENT_OPEN_IDS`（含协作者 scope + 发版）——**不是**「可永久不做的可选项」。差别只在**时机**：文件夹随镜像落盘一起配；管理层 open_ids **故意后置**到生产侧 1.2.4 E2E/冒烟测通之后，避免早期联调就把管理层加成飞书协作者。运行时 open_ids 为空会跳过分享。

#### 开发 vs 生产（Phase 3 · 硬运维约定 · 2026-12-02）

| 环境 | `FEISHU_MANAGEMENT_OPEN_IDS` | 说明 |
|------|------------------------------|------|
| **开发 / 联调 / 本机 `.env`** | **必须留空** | **禁止**配置真实管理层 open_id，避免误把开发定稿/submit 分享给管理层。空 = 运行时跳过分享（已有行为）；这是**刻意的安全默认**，不是疏忽。 |
| **生产** | **测通后必配** | 仅在生产（或专用生产联调）环境填写；配齐 + 应用 A 协作者 scope + 再发版。 |

> **不要**为了「在开发环境验证 Phase 3」而写入真实管理层 open_ids。若必须测分享 API，用**一次性测试 open_id**（非管理层正式账号）或在隔离租户测，测完清空。

| 阶段 | 目标 | `.env` | 应用 A 须具备的能力（控制台） |
|------|------|--------|------------------------------|
| **Phase 1** | 定稿镜像创建/更新（1.2.4.b 最小验收） | 仅 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`；**暂留空** `FEISHU_DOC_FOLDER_TOKEN`、`FEISHU_MANAGEMENT_OPEN_IDS` | **必需** `docx:document` → 发版生效。先验证创建/更新；文件夹与管理层分享按 Phase 2/3 补齐。 |
| **Phase 2** | 创建进指定云盘文件夹（**需要**；镜像落盘生产配置） | 填入 `FEISHU_DOC_FOLDER_TOKEN` | **仍须** `docx:document`；且完成**资源级**写权限（见下「Phase 2」Option A / B）。Option A：**另须** `space:folder:create`（或宽权限 `drive:drive`）→ **再发版**，再用应用身份 create_folder。仅勾 scope、未完成资源级 ACL 仍会 `1770040`。 |
| **Phase 3** | 部门周/月报 `submit` 扩飞书「可阅读」（**仅生产**；测通后必做；非永久可选） | **仅生产**填入 `FEISHU_MANAGEMENT_OPEN_IDS`；**开发环境保持空** | **必需** `docs:permission.member:create`（或宽权限 `drive:drive`）→ **再发版**。时机：**生产侧** 1.2.4 页面闭环 E2E/冒烟通过后再配。 |

**草稿与管理层可见性（防误配）：**

- **草稿永不同步飞书**（代码路径仅定稿 `finalized` 才调镜像；见 `feishu_sync.mirror_work_report_to_feishu`）。
- `FEISHU_MANAGEMENT_OPEN_IDS` **只**在 **部门周报 / 部门月报**（`dept_weekly` / `dept_monthly`）**已定稿且已有 `feishu_document_id`** 后，走 **submit** 时调用 `share_doc_with_open_ids`（给镜像文档加「可阅读」）。个人日/周/月报**不会**走这条飞书分享路径。
- **开发 / 冒烟 / 1.2.4.a–b 联调：`FEISHU_MANAGEMENT_OPEN_IDS` 必须为空**——空则审计记 `feishu_management_open_ids_empty` 并跳过，**不会**把任何人加成飞书协作者；管理层因此也**看不到**草稿，也看不到「仅定稿未 submit」的飞书侧扩权。
- Phase 1–2 可在开发安心测定稿镜像与文件夹落盘；**Phase 3 只在生产配**（测通后补 open_ids + 协作者权限 + 再发版）。开发长期留空是正确状态，**不是**「忘了做 Phase 3」。

### 逐步：发布使权限生效

路径：

`[应用 A] → 应用发布 → 版本管理与发布 → 创建版本`

1. 填写 **应用版本号**（如 `1.0.0`）、**更新说明**。
2. 核对 **应用能力、权限变更**；编辑 **可用范围**（至少覆盖需要收到文档协作通知/联调的人员；镜像以应用身份建文，可用范围仍影响部分企业策略与后续加协作者可见性）。
3. **保存** → **申请线上发布** → 等管理员审批通过。
4. 每从 Phase 1 → 2/3 **新开 scope** 后，须再走本步骤发版，否则正式租户仍可能 `permission denied`。

### Phase 2 · 指定云盘文件夹（资源级写权限，**需要**）

> **生产需要**配置 `FEISHU_DOC_FOLDER_TOKEN`，且**必须完成资源级授权**，不能只改 `.env`。  
> 控制台勾选 `docx:document` 只解决「能调创建文档 API」；往具体文件夹落盘还要应用对该文件夹有**写/管理权**，否则创建接口返回 **`1770040`（no folder permission）**。

#### 两层权限（勿混淆）

| 层级 | 做什么 | 不够时的典型现象 |
|------|--------|------------------|
| **API scope** | 应用 A → 权限管理 → 开通 `docx:document` → 发版 | 未发版 / 未开通时 permission denied、99991672 等 |
| **资源级 ACL** | 应用对该 `folder_token` 对应文件夹可写（见下方 Option A / B） | 已开 `docx:document` 仍 **`1770040`** |

官方依据：[创建文档 · folder_token](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/create?lang=zh-CN)（`tenant_access_token` 下「仅可指定应用有权写入的文件夹」，文案常写作「应用创建的文件夹」）· [如何为应用开通云文档相关资源的权限 · 开通文件夹权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app?lang=zh-CN) · [增加协作者权限 · 注意事项](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create?lang=zh-CN)（**不支持**把应用直接加成文件夹协作者）。

#### 诚实结论：镜像专用、未开机器人的应用 A

- **单文档**可用网页「… → 更多 → **添加文档应用**」把应用加成协作者；**文件夹没有等价的「添加文件夹应用」入口**。
- 官方写明：**不支持**将应用直接添加到文件夹作为协作者（API 用应用 `open_id` 加成员即便「成功」，对文件夹也**实际仍无权限**）。要给应用文件夹权，须走「**应用开机器人 → 入群 → 把文件夹分享给该群**」。
- 因此：应用 A 若坚持「镜像专用、永不加机器人」，**只能**用下方 **Option A**（应用自建文件夹 / 应用云空间内文件夹），**不能**把人工建的个人/共享文件夹 token 直接塞进 `.env` 指望生效。
- Option B 会给应用 A **临时/轻量加机器人能力**（仅用于入群拿文件夹 ACL）。这**不等于**把 1.2.4.c 长连接 Bot 合并进 A：仍不要在 A 上配事件订阅；财务汇报收消息继续用独立应用 B。

#### 推荐路径 Option A：应用自建文件夹（优先）

最贴合创建文档接口对 `tenant_access_token` 的约束，且**不必**给应用 A 开机器人。

##### 先弄清：API 调试台**不在**应用侧栏

开放平台**没有**「开发者后台 → 某应用 → 左侧菜单 → API 调试台」这条路径。  
官方入口（[API 调试台使用指南](https://open.feishu.cn/document/tools-and-sdks/api-explorer-guide?lang=zh-CN)）：

| 入口 | 页面路径 / URL |
|------|----------------|
| **直达（推荐收藏）** | [https://open.feishu.cn/api-explorer](https://open.feishu.cn/api-explorer)（亦可 `/api-explorer/`） |
| **从接口文档进入** | 开放平台文档 → [新建文件夹](https://open.feishu.cn/document/server-docs/docs/drive-v1/folder/create_folder?lang=zh-CN) → 页内 **「尝试一下」** → 跳入该接口的调试台 |
| **工具总览** | 开放平台文档 → 开发指南 → [开发工具概述](https://open.feishu.cn/document/tools-and-sdks/developer-tools-portal?lang=zh-CN) → 服务端 API → API 调试台 |

调试台里再**绑定/切换**到应用 A（左上角「切换应用」一类控件），并选用 **`tenant_access_token`**（应用身份），不是在应用详情页里找菜单。

##### Option A 逐步（页面路径风格）

1. **开通 Option A 所需 scope 并发版**（`docx:document` **不够**调 create_folder）  
   路径：`开放平台 → 开发者后台 → 企业自建应用 → [应用 A] → 开发配置 → 权限管理 → 开通权限`（**应用身份**页签）  
   - 搜索并开通 **`space:folder:create`（创建云空间文件夹）** —— **Option A 需要**；或备选宽权限 `drive:drive`。  
   - 路径：`[应用 A] → 应用发布 → 版本管理与发布 → 创建版本 → 申请线上发布` → 管理员通过后再继续。

2. **进入 API 调试台并绑定应用 A**  
   - 打开 [API 调试台](https://open.feishu.cn/api-explorer)（或文档「新建文件夹」页点 **尝试一下**）。  
   - 登录开发者账号 → **切换应用** → 选 **应用 A**（可用测试版联调；正式版会写正式租户数据）。  
   - 鉴权选 **`tenant_access_token`** → 一键获取/查看凭证（无需手抄 Secret 进调试台）。

3. **调用新建文件夹**  
   - 接口：`POST /open-apis/drive/v1/files/create_folder`  
     （文档：[新建文件夹](https://open.feishu.cn/document/server-docs/docs/drive-v1/folder/create_folder?lang=zh-CN)）  
   - **API 调试台必填字段**（表单 / JSON 请求体二选一，内容须一致）：

| 位置 | 字段 | 填什么 | 勿填 |
|------|------|--------|------|
| 鉴权 | access token 类型 | **`tenant_access_token`（应用身份）** | `user_access_token`（Option A 要用应用云空间根） |
| 请求体 | `name` | 非空字符串，如 `Orient-G 定稿镜像`（1～256 **字节**） | 留空、只有空格、超长 |
| 请求体 | `folder_token` | **根目录必须显式传空字符串 `""`**（字段必须存在） | 省略该字段、`null`、`"0"`、`"root"`、文档 token、URL 整段 |

   - 正确请求体示例（两字段**均为必填**；根目录 = 空字符串，**不是**省略）：

```json
{
  "name": "Orient-G 定稿镜像",
  "folder_token": ""
}
```

   - **调试台易踩坑：** 表单里把 `folder_token` 留空时，有的界面会**整字段不发**（相当于 omit），服务端会报 **HTTP 400 / `1061002` params error**。请切到「JSON / 原始请求体」视图，确认发出去的 JSON **含有** `"folder_token": ""`，不要只留表单空白。  
   - 若提示缺权限 / `99991672`：回到步骤 1 开通 `space:folder:create`（或 `drive:drive`）并**再发版**，不要只点「开始调试」重试。  
   - 成功后取响应 `data.token`（即后续写入 `.env` 的 `folder_token`）；也可打开 `data.url`，按下方「如何取 folder_token」从地址栏拷贝。

##### Option A · 错误码 `1061002` 排障（HTTP 400）

官方含义（[新建文件夹 · 错误码](https://open.feishu.cn/document/server-docs/docs/drive-v1/folder/create_folder?lang=zh-CN)）：

| HTTP | code | 描述 | 排查建议（官方） |
|------|------|------|------------------|
| 400 | **1061002** | **params error.** | **请检查请求参数是否正确。** |

**这是参数错误，不是缺权限。** 第三方博客把 `1061002` 写成「无权限」是错的；权限类请对照：

| code | 含义 | 常见原因 |
|------|------|----------|
| **1061002** | 参数错误 | `name` / `folder_token` 缺失、类型不对、根目录未传 `""`、父 token 非法格式等 |
| **1061004** | forbidden（HTTP 403） | 当前身份对目标父文件夹无编辑权（资源级 ACL） |
| **1061003** / **1061007** | not found / 已删除 | 父 `folder_token` 不存在或已删 |
| **99991672** 等 | 应用缺 scope | 未开 `space:folder:create` / `drive:drive` 或未发版 |

**按概率排查（Option A · 调试台）：**

1. **`folder_token` 未真正发出（最常见）** — 表单留空 → 请求体缺字段 → `1061002`。改为 JSON：`"folder_token": ""`。  
2. **根目录用了错误哨兵** — 填了 `"0"` / `"root"` / `null` / 数字 `0`。官方只认**空字符串**表示根目录。  
3. **`name` 非法** — 空串、未填、超过 256 字节。改成短中文名如 `Orient-G 定稿镜像`。  
4. **父 token 不是文件夹 token** — 粘贴了文档 / wiki / 表格 token，或带了 URL 路径与 `#` 片段。Option A 首次建镜像夹应直接用根：`""`。  
5. **鉴权选错身份（次常见于「以为在根建却参数怪」）** — Option A 必须 `tenant_access_token` + 应用 A；不要用个人 `user_access_token` 再去填应用云空间里的 token。  
6. **若已是 `1061004` / 缺 scope** — 不要按本小节改参数；回去步骤 1 开权限发版，或查 Option B 资源 ACL。

4. **写入 `.env`**（勿提交 Git）：`FEISHU_DOC_FOLDER_TOKEN=<token>`。

5. 按下方「Phase 2 验收」做一次定稿。

##### 备选：不用调试台时用 curl（凭证仍从应用控制台取）

路径取 App ID / Secret：

`开放平台 → 开发者后台 → 企业自建应用 → [应用 A] → 基础信息 → 凭证与基础信息`

（勿把 Secret 写进文档/聊天；下列占位符仅示意。）

```bash
# 1) 取 tenant_access_token（响应里的 tenant_access_token；勿提交日志）
curl -s -X POST "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" \
  -H "Content-Type: application/json; charset=utf-8" \
  -d "{\"app_id\":\"<FEISHU_APP_ID>\",\"app_secret\":\"<FEISHU_APP_SECRET>\"}"

# 2) 应用云空间根下建文件夹（Authorization: Bearer <上一步 token>）
curl -s -X POST "https://open.feishu.cn/open-apis/drive/v1/files/create_folder" \
  -H "Authorization: Bearer <tenant_access_token>" \
  -H "Content-Type: application/json; charset=utf-8" \
  -d "{\"name\":\"Orient-G 定稿镜像\",\"folder_token\":\"\"}"
```

> 运维提示：该文件夹落在**应用云空间**，人工在飞书客户端「我的空间」里不一定一眼看到；可用返回的 `url` 收藏，或再按下方「给人账号开文件夹可见/可编辑」用 API 把人加成协作者（推荐），或按 Option B 把该文件夹分享给运维群以便人眼检查（可选）。

##### Option A · 给人账号开文件夹可见/可编辑

**现象：** Option A 用 `tenant_access_token` 在**应用云空间**建夹后，个人账号在「我的空间」通常**看不到**该文件夹；直接打开 `data.url` 也会因无协作权而无法进入。

**鸡生蛋：** 飞书客户端「分享 / 添加协作者」入口挂在**已打开的文件夹**上。人打不开夹 → **客户端 UI 加不了自己**。应用侧又**不能**把「应用」直接加成文件夹协作者（官方明确对文件夹无效）。因此给人开可见/可编辑的正路是：**用应用身份调「增加协作者」API**（应用是 Option A 文件夹的所有者，具备加成员权）。

官方接口：[增加协作者权限](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create?lang=zh-CN)

| 项 | 值 |
|----|----|
| Method / URL | `POST https://open.feishu.cn/open-apis/drive/v1/permissions/:token/members` |
| 路径 `:token` | 即 `folder_token`（create_folder 返回的 `data.token` / `.env` 的 `FEISHU_DOC_FOLDER_TOKEN`） |
| Query | **`type=folder`**（必填；与 token 类型一致） |
| 鉴权 | **`tenant_access_token`（应用 A）** |
| Body `member_type` | **`openid`**（官方枚举字面量；对应个人 `open_id`，值形如 `ou_…`） |
| Body `member_id` | 目标用户的 **open_id**（对该应用 A） |
| Body `perm` | `view`（可阅读）/ `edit`（可编辑）/ `full_access`（可管理） |

**所需 scope（开启任一即可）→ 再发版：**

| 权限名称（控制台展示名） | scope 标识 | 说明 |
|--------------------------|------------|------|
| 添加云文档协作者 | `docs:permission.member:create` | **优先**（最小权限；与 Phase 3 同源） |
| 查看、评论、编辑和管理云空间中所有文件 | `drive:drive` | 宽权限备选 |

路径：`[应用 A] → 开发配置 → 权限管理`（**应用身份**）开通 → `[应用 A] → 应用发布 → 版本管理与发布 → 创建版本 → 申请线上发布`。仅勾选未发版时正式租户仍可能 `permission denied` / `99991672`。

**API 调试台路径与请求体：**

1. 打开 [API 调试台](https://open.feishu.cn/api-explorer)（或文档 [增加协作者权限](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create?lang=zh-CN) 页点 **「尝试一下」**）→ **切换应用** → 应用 A → 鉴权 **`tenant_access_token`**。  
2. 接口选 **云文档权限 → 增加协作者权限**（`POST .../drive/v1/permissions/:token/members`）。  
3. **路径参数** `token` = 文件夹 token；**查询参数** `type` = **`folder`**。  
4. 请求体示例（可编辑；只要可阅读则把 `perm` 改为 `"view"`）：

```json
{
  "member_type": "openid",
  "member_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "perm": "edit"
}
```

5. **开始调试** → `code == 0` 后，用 create_folder 时返回的文件夹 `url`（或 `https://<租户>.feishu.cn/drive/folder/<folder_token>`）在飞书客户端/浏览器打开，应可进入。

**如何查自己的 open_id（对该应用 A）：**

> 同一用户在不同应用下的 `open_id` **不同**；必须用**应用 A** 调出的值，不要混用 Bot 应用 B 的 open_id。

推荐（官方「调试台一键获取」，见 [如何获取指定用户的 Open ID](https://open.feishu.cn/document/faq/trouble-shooting/how-to-obtain-openid?lang=zh-CN) · [如何获取不同的用户 ID](https://open.feishu.cn/document/platform-overveiw/basic-concepts/user-identity-introduction/open-id?lang=zh-CN)）：

1. [API 调试台](https://open.feishu.cn/api-explorer) → 切换到 **应用 A**。  
2. 左侧找到 **发送消息**（`im/v1/messages`）。  
3. **查询参数**里将 `receive_id_type`（界面若写作 user_id_type 以实际控件为准）设为 **`open_id`** → 点 **「快速复制 open_id」**。  
4. 弹窗搜索本人 → **复制成员 ID**（`ou_` 开头）。

备选：开通 `contact:user.id:readonly` 后，用 [通过手机号或邮箱获取用户 ID](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/batch_get_id?lang=zh-CN)，`user_id_type=open_id`。

**注意：**

- Query 的 `type=folder` 与 body 里可选字段 `type`（`user`/`chat`/…）不是一回事；给人账号时 body 可不传 `type`，或显式 `"type": "user"`。  
- `need_notification` **仅** `user_access_token` 有效；应用身份加协作者默认不走该通知参数。  
- 本小节只解决**运维/开发者人眼可见应用云空间文件夹**；与 Phase 3「部门周/月报 submit 给管理层文档加可阅读」是同一类 API、不同资源（`type=folder` vs `type=docx`）。

##### Option A · 错误码 `1063001` 排障（加人协作者 · HTTP 400）

官方含义（[增加协作者权限 · 错误码](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create?lang=zh-CN)）：

| HTTP | code | 描述 | 排查建议（官方摘要） |
|------|------|------|----------------------|
| 400 | **1063001** | **Invalid parameter** | 参数异常：token 与 `type` 不匹配；云文档/文件夹不存在；`member_id` 与 `member_type` 不匹配；协作者不存在；或不支持的参数调用（如 `tenant_access_token` 加部门协作者、给妙记加可管理角色） |

**这是参数错误，不是缺 scope / 无分享权。** 相近码不要混查：

| code | 含义 | 常见场景（本仓库 Option A） |
|------|------|------------------------------|
| **1063001** | Invalid parameter | `type` 写错、`member_type` 写成 `open_id`、token/open_id 无效或不匹配 |
| **1063002** | Permission denied | 应用对该资源无管理/协作权，或「谁可以添加协作者」限制 |
| **1063003** | Invalid operation | 可见性（互相不可搜）、已是所有者、协作者上限、企业管控等 |
| **1063004** | no share permission | 调用身份无分享权限 |
| **99991672** 等 | 缺 API scope | 未开 `docs:permission.member:create` / `drive:drive` 或未发版 |

**场景：** 应用 A · `tenant_access_token` · 路径 token = `folder_token` · Query `type=folder` · Body `member_type=openid` + 个人 `member_id`（`ou_…`）。

**按概率排查：**

1. **`member_type` 拼写（最常见）** — 官方枚举是 **`openid`**（无下划线）。写成 `open_id` / `openId` / `OpenId` → `member_id` 与 `member_type` 不匹配 → **1063001**。值字段仍叫用户的 open_id，但枚举字面量必须是 `openid`。  
2. **Query `type` 与 token 类型不一致** — 文件夹必须 **`type=folder`**。误用 `file` / `docx` / `doc`，或漏传 `type` → token 与 type 不匹配 → **1063001**。勿把文档 token 当文件夹用，也勿把文件夹 token 配成 `docx`。  
3. **`folder_token` 无效 / 不是夹** — 粘贴了文档/表格 token、URL 整段、末尾 `#`、空串、或已删资源。应用 A `create_folder` 返回的 `data.token` 或 URL `/drive/folder/<token>` 才对。  
4. **`member_id` 不是「应用 A 下的用户 open_id」** — 混用应用 B（Bot）的 open_id、填了 `user_id`/`union_id`/邮箱/App ID、截断/多空格。必须用应用 A 调试台「快速复制 open_id」得到的 `ou_…`；协作者不存在或不匹配 → **1063001**。  
5. **不支持的 member 形态（次常见）** — `tenant_access_token` **不能**加 `opendepartmentid` 部门协作者（官方点名 → 1063001）。给人账号只用 `openid`（或 `email` / `userid` 等个人类型）。  
6. **`need_notification` / 多余字段** — 应用身份下 `need_notification` **无效且通常可省略**（仅 `user_access_token` 有效）；缺通知**不会**单独构成 1063001。不要为「必须通知」去改参数；先把 1–4 修好。  
7. **「不能加自己」/ 应用云空间限制** — **不是** 1063001 的主因。Option A 夹由应用拥有时，用 `tenant_access_token` 给**用户**加 `openid` 正是官方路径。若参数已正确却仍失败且变成 **1063002/1063003/1063004**，再查：应用是否仍是夹的所有者/可管理、企业可见性、是否误把应用 open_id 当用户（官方：文件夹上直接加应用即便「成功」也无实际权——那是另一类问题，不是 1063001）。  
8. **缺 scope** — 表现多为 **99991672** / **1063002**，不是 1063001。回去开通 `docs:permission.member:create`（或 `drive:drive`）并**发版**。

**对照正确请求（调试台 / curl）：**

```http
POST /open-apis/drive/v1/permissions/{folder_token}/members?type=folder
Authorization: Bearer <应用A tenant_access_token>
Content-Type: application/json; charset=utf-8

{
  "member_type": "openid",
  "member_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "perm": "edit"
}
```

> 英文文档个别处写 folder「not supported for tenant_access_token」易误导；**中文官方**写明：应用为文件夹所有者（或具备可管理）时可用 `tenant_access_token` + `type=folder`。Option A 建夹场景以中文文档为准。

#### 备选路径 Option B：人工文件夹 + 官方 FAQ（机器人入群再分享）

适用于必须写入「某个人已经建好的云盘文件夹」。对齐官方「开通文件夹权限」五步：

1. **开发者后台 → 应用 A → 应用能力 → 添加应用能力 → 机器人 → +添加**  
   （注意：加的是**应用机器人**，不是群里的「自定义机器人」Webhook。）
2. **版本管理与发布 → 创建版本 → 申请线上发布**；**可用范围**须包含该文件夹的所有者（否则群里搜不到 / 加不上机器人）。
3. **飞书客户端**新建一个群（建议专用于「镜像落盘授权」，成员含文件夹所有者与运维）。
4. 群设置 → **添加群机器人** → 搜索并添加**应用 A**（再次确认不是自定义机器人）。
5. 打开目标文件夹 → **分享** / 协作者 → 邀请**刚建的群** → 权限至少 **可编辑**（官方协作者接口对文件夹场景常要求群具备**可管理**；若可编辑仍 `1770040`，改为可管理）。  
   对照：[如何为应用开通云文档相关资源的权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app?lang=zh-CN) · [云空间常见问题 · 为 tenant_access_token 开个人云空间文件夹权限](https://open.feishu.cn/document/server-docs/docs/drive-v1/faq?lang=zh-CN)。
6. 取得该文件夹的 `folder_token` → 写入 `FEISHU_DOC_FOLDER_TOKEN`。
7. 按下方「验收」做一次定稿。

**不要做（无效或易误导）：**

- 只在控制台多勾几个 drive scope、却从未让应用对该文件夹有协作权。
- 用「添加文档应用」去授权**文件夹**（该入口针对文档/表格等，不是文件夹）。
- 指望把应用 `open_id` / App ID 直接加成文件夹协作者后，`tenant_access_token` 即可写入（官方明确对文件夹无效）。
- 把应用 B（财务汇报 Bot）加进群却仍用应用 A 的凭证调创建文档——**镜像调用身份是应用 A**，资源 ACL 必须落在 A 上。

#### 如何从飞书 URL 取 `folder_token`

在浏览器打开目标文件夹，地址形如：

`https://<租户域名>.feishu.cn/drive/folder/<folder_token>`

- 例：`https://sample.feishu.cn/drive/folder/cSJe2JgtFFBwRuTKAJK6baNGUn0` → token 为 `cSJe2JgtFFBwRuTKAJK6baNGUn0`。
- 复制时去掉末尾多余 `#` 等片段。  
  官方说明：[云文档常见问题 · 如何获取云文档资源相关 token](https://open.feishu.cn/document/server-docs/docs/faq?lang=zh-CN)。

#### Phase 2 验收（定稿应落进该文件夹）

1. `.env` 已配 `FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_DOC_FOLDER_TOKEN`；后端已加载新环境变量。
2. 用联调账号走一遍：**汇报助理 → 短日报 → 定稿**（或对已有定稿点「重试同步」）。
3. 成功时：`feishu_sync_status=ok`，且结果卡 / KB 回写的 `feishu_url` 对应文档出现在**该文件夹**下（浏览器打开文件夹 URL 可见新 docx）。
4. 若仍 `1770040`：先核 Option A/B 资源 ACL，再查是否缺云空间类 scope 未发版；**不要**只反复重试定稿。

#### 本仓库联调记录（诚实）

| 日期 | Phase | 结果 |
|------|-------|------|
| 2026-11-17 | **1** | **通过**：`fin_pro01_member01` 汇报助理短日报 → 定稿 → 飞书 docx 可开；再次定稿同一 `feishu_document_id`。曾踩 httpx **0.28** `delete(json=)` TypeError → `_clear_root_children` 已改为 `httpx.request("DELETE", content=…)`。 |
| 2026-11-17 | **2** | **通过**：`FEISHU_DOC_FOLDER_TOKEN` 已非空；drive 列表确认新 docx 落在该夹。 |
| — | **3** | **未做**（联调期 `FEISHU_MANAGEMENT_OPEN_IDS` 仍空；用户本轮 exclude）。 |

---

### Phase 3 · 管理层 open_id（**仅生产 · 测通后必做**）

> **只在生产配置** `FEISHU_MANAGEMENT_OPEN_IDS`。开发 / 本机联调 **禁止**填真实管理层 open_id（防误分享）。生产需要该项：后置原因是避免早期联调就把管理层加成协作者，**不是**功能可永久不做。时机：**生产侧** 1.2.4 页面闭环 E2E/冒烟测通后再配。配了就必须在应用 A 开通协作者能力并**再发版**。开发留空 → 运行时跳过分享 = **预期行为**。

1. **仅在生产 `.env`**：收集管理层成员的 `open_id`（逗号分隔）写入 `FEISHU_MANAGEMENT_OPEN_IDS`。
2. 应用 A 开通 `docs:permission.member:create`（或宽权限 `drive:drive`）→ **再发版**。
3. 仅供 **部门周/月报 submit** 时对**已镜像的定稿文档**加「可阅读」；个人汇报不走此路径；草稿永不同步。
4. **不要**为本 App 配置 **事件与回调** 或「将事件发送至开发者服务器」——镜像只作出站 API 客户端（即便 Option B 开了机器人能力，也不要在 A 上订长连接事件）。
5. **开发环境**：本变量保持空；勿从生产 `.env` 拷贝 open_ids 到开发机。

### 环境变量（应用 A）

```env
FEISHU_APP_ID=
FEISHU_APP_SECRET=
# Phase 2 需要：创建进指定云盘文件夹（须资源级写权限，见上文 Option A/B；不是只填 token）
FEISHU_DOC_FOLDER_TOKEN=
# Phase 3（仅生产 · 测通后必做）：部门周/月报 submit 时给管理层 open_id 加「可阅读」（逗号分隔）
# 开发/本机/联调：必须留空（跳过分享，防误加管理层协作者）
# 生产：E2E 测通后配齐；应用须开通 docs:permission.member:create（或 drive:drive）并发版
FEISHU_MANAGEMENT_OPEN_IDS=
```

---

## 应用 B：财务汇报 Bot App（1.2.4.c）

代码凭证：`FEISHU_BOT_*`（未设时回退 `FEISHU_APP_*`）。调用方：

- 发消息 / Bot 回复：`feishu_due_push.send_feishu_text` → `POST /open-apis/im/v1/messages`（或 `…/messages/{id}/reply`）；写报事件处理后由 `handle_im_message` 调用
- 收消息：本机长连接 Gateway（`backend/scripts/feishu_ws_gateway.py`，lark-oapi）转发 → `POST /api/admin/feishu/bot/event` → `feishu_work_report_bot.handle_im_message`（Hermes 飞书 WS 未就绪；勿把该 URL 配成飞书公网 Webhook）

### 逐步：另建企业自建应用

1. `开放平台 → 开发者后台 → 企业自建应用 → 创建企业自建应用`（**另建**，勿与应用 A 共用；长连接**不支持**商店应用）。
2. `[应用 B] → 基础信息 → 凭证与基础信息` → 记下 App ID / App Secret → `FEISHU_BOT_APP_ID` / `FEISHU_BOT_APP_SECRET`。

### 逐步：开启机器人能力

路径：

`[应用 B] → 应用能力 → 添加应用能力`（或「按能力添加」页签）

1. 找到 **机器人** 卡片 → 点击 **添加** / **+添加**。
2. 能力变更后必须再走 **版本管理与发布** 才会在客户端生效（见下）。

官方教程表述：[应用配置说明（自动回复机器人）](https://open.feishu.cn/document/develop-an-echo-bot/faq?lang=zh-CN)

### 逐步：申请 IM 权限（应用身份）

路径：

`[应用 B] → 开发配置 → 权限管理 → 开通权限`（应用身份）

#### 应用 B 权限表

| 权限名称（控制台展示名） | scope 标识 | 用途 | 是否必需 |
|--------------------------|------------|------|----------|
| 以应用的身份发消息 | `im:message:send_as_bot` | 到期轻推、Bot 回复文本（`im/v1/messages`） | **必需** |
| 读取用户发给机器人的单聊消息 | `im:message.p2p_msg:readonly` | 订阅「接收消息」后推送单聊内容 | **必需**（收写报入口） |
| 接收群聊中@机器人消息事件 | `im:message.group_at_msg:readonly` | 群内 @ 机器人才推送 | 否（仅当要用群 @ 写报时） |
| 获取与发送单聊、群组消息 | `im:message` | 发消息接口「开启任一即可」的宽权限 | 否（优先用 `im:message:send_as_bot`） |

对照：[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create?lang=zh-CN) · [接收消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive?lang=zh-CN) · [Echo Bot 教程权限表](https://open.feishu.cn/document/develop-an-echo-bot/faq?lang=zh-CN)

本仓库**当前未调用**卡片搭建/卡片回调专用 API；若控制台另有「卡片回调」页签，可与事件一样选长连接，但**不要**因此去申请文档类 `docx:*` 权限到 Bot App（除非你刻意合并两 App，不推荐）。

### 逐步：本机拉起长连接 Gateway（保存控制台前）

路径（命令，项目根 PowerShell）：

1. 确认 `.env` 已填 `FEISHU_BOT_APP_ID` / `FEISHU_BOT_APP_SECRET`（**应用 B**，勿用镜像 App A）。
2. 设服务令牌（Gateway → backend 内网鉴权；随机长串，勿提交 Git）：

```env
FEISHU_BOT_EVENT_TOKEN=请换成随机长串
FEISHU_CONNECTION_MODE=websocket
# 可选；默认 http://127.0.0.1:8000
# FEISHU_WS_FORWARD_BASE_URL=http://127.0.0.1:8000
```

3. 安装依赖（含 `lark-oapi`）并先起 Orient-G backend（uvicorn 等既有方式）。
4. **另开终端**启动单活 Gateway（阻塞进程；保持开着）：

```powershell
cd <ORIENT-G_ROOT>
.\.venv\Scripts\python.exe -m pip install "lark-oapi>=1.4.0"
.\.venv\Scripts\python.exe -m backend.scripts.feishu_ws_gateway --check-only
.\.venv\Scripts\python.exe -m backend.scripts.feishu_ws_gateway
```

- 不落库联调可加 `--dry-run`。
- 未设 `FEISHU_BOT_EVENT_TOKEN` 时，脚本会用 `AUTH_SECRET` 签发 `admin` JWT（须存在 admin 用户）；生产请配专用令牌。
- **同 App 只跑一个** Gateway 实例；默认 `FEISHU_CONNECTION_MODE=disabled` 不抢连接。

### 逐步：事件订阅（仅长连接）

路径：

`[应用 B] → 开发配置 → 事件与回调 → 事件配置`

1. **先**确认上节 Gateway 进程已在线（日志含 connecting / connected；保存前须有连接，否则控制台可能提示「应用未建立长连接」）。
2. 点击 **编辑**「订阅方式」→ 选择 **使用长连接接收事件** → **保存**。  
   - **禁止**选择 **将事件发送至开发者服务器**（即公网「请求网址」Webhook；内网地址也无法通过飞书云校验）。
3. 在 **已添加事件** 区域 → **添加事件** → 添加 **接收消息**（事件类型 `im.message.receive_v1`，控制台也可能显示为「接收消息 v2.0」）。

官方步骤：[使用长连接接收事件](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case?lang=zh-CN)

> Orient-G 内网 `POST /api/admin/feishu/bot/event` 仅供本机 Gateway（或未来 Hermes）转发，**勿**填入飞书「请求网址」。

### 逐步：发布、可用范围与单活

路径：

`[应用 B] → 应用发布 → 版本管理与发布 → 创建版本`

1. 填写版本号与更新说明；确认机器人能力 + IM 权限 + 事件订阅变更已列入本版本。
2. **可用范围**：须包含所有会被 Bot 私聊/轻推的用户（否则发消息报不在可用范围类错误）。
3. **申请线上发布** → 管理员审批。
4. 开发与生产使用**不同 App ID**；同一 App 保持**单活** Gateway（长连接为集群投递，多实例会随机抢连接）。

### 逐步：Orient-G 侧绑定

1. 管理后台「飞书汇报身份映射」绑定 `username ↔` **应用 B** `open_id`（与镜像应用 A 的 open_id 不同）。
   - 群场景：Gateway 会透传 `chat_id` / `chat_type` / `speaker_open_id`，但 **预留 ≠ 群可写权威**；群消息当前回绝落库（`group_write_disabled`），深度写报请私聊。
2. `.env`：`FEISHU_CONNECTION_MODE=websocket`，并按上节启动 `feishu_ws_gateway`。
3. 能力白名单只绑汇报编排器；聊天只回摘要 + 链接，不贴全文。`handle_im_message` 在非 dry_run 时会经 `im/v1/messages`（或带 `message_id` 的 reply）把「未映射 / 已收草稿 / 无写报意图」等文案发回飞书。

### Bot × Hermes MVP（写报质量对齐汇报助理）

目标：飞书私聊写报的**整理质量**贴近页面「汇报助理」，但 **Gateway 仍保持薄**（只 ACK + 内网转发，**不在 WS 进程跑 Hermes**）。

| 步骤 | 行为 |
|------|------|
| 1 | Gateway 收 `im.message` → `POST /api/admin/feishu/bot/event` |
| 2 | 映射 `open_id → username`；未映射 → 立即回「未配置映射…」 |
| 2b | 群聊（`chat_type=group`）：事件可带 `chat_id`/发言人，但 **`group_write_disabled`**（预留≠可写；不 Hermes、不落草稿） |
| 3 | **私聊**有写报意图 **或** 活跃会话续写 → **立即**出站「已收到，正在整理…」 |
| 4 | **异步**（FastAPI `BackgroundTasks` / 线程）：以映射用户身份调用 **与汇报助理同源**的 scoped Hermes（`assistant=report`：`skill.finance.work_report.v1` + `work_report_agent_scope`）。**个人与部门周报 NL 均走 Hermes**（注入已有稿/合成种子 + **多轮 history**）；Gateway **仍不**跑 Hermes。 |
| 5 | **个人日/周/月**：成功 → 飞书摘要（超长按 ~3500 字多气泡分段）；**不**附助理深链；**不**对用户展示 `wr_` id。写报意图且可解析确认稿 → `strip_hermes_meta_from_body` 后 **save_draft**（**不定稿**）→ 会话 `confirm_pending` + 互动卡片「确认定稿 / 继续修改」。**读取/需要/查看…草稿** → Hermes 只读 + 代码侧**禁止** save_draft（即使模型误吐确认稿）。**部门周报**（与页面一致）：注入本期已有 `dept_weekly` 后 Hermes 摘要（**不** synthesize、**不**新建）；无现有且「需要/给我…」→ Hermes 询问是否汇总；无现有且明确「生成/汇总/初稿/根据成员」→ `synthesize_dept_weekly_from_members` **种子** + Hermes 润色落草稿。飞书摘要 bullet **去重**。非负责人明确拒绝。**部门月报**：Bot 暂不自动汇总（薄守卫文案）。 |
| 6 | 超时/失败 → 回退文案（无深链）；**不**半成品 finalize |
| 7 | **C11 显式定稿**：用户回复「定稿」/「确认定稿」或点卡片「确认定稿」→ 编排器 `finalize`（映射用户 ACL）→ 成功气泡 + 可选飞书文档链；「继续修改」回 `collecting`。**无确认永不自动 finalize**。 |

**已知限制（诚实）：** 飞书部门周报与 Orient-G 汇报助理**同属** scoped Hermes + 编排器；Bot 侧另有**代码守卫**（读取意图拒 save_draft；已有稿优先于再次 synthesize；非负责人拒汇总）。会话为 **backend 进程内**（重启丢失；多 worker 不共享）。多 bot / **群聊深度写报与确认建任务未扩面**（群侧演进见上文「Bot × 智能体演进」与 **e**）。飞书「回复」接口会在 UI 引用原消息——属客户端引用样式，并非 Bot 再贴一遍用户话。落库正文会剥离 Hermes「自检 / 说明 report_id / 我不会自动定稿 / 页面汇报助理」等 meta footer。

**本机私聊验收（最短路径 · 草稿）：**

1. backend + `FEISHU_CONNECTION_MODE=websocket` + `feishu_ws_gateway` 在线；Hermes 已配且可用。
2. 管理后台已绑定本人 `open_id ↔ username`。
3. 飞书私聊 Bot 发：`写日报：完成竞品半年报口径核对，风险无，下期重点签署协议`。
4. 应先收到「已收到，正在整理…」，稍后收到摘要（**不**附汇报助理深链）；可选在 Orient-G「我的汇报」看到草稿（未定稿）。

**本机私聊验收（C11 · 多轮 + 定稿）：**

1. 同上环境；Gateway 日志应能注册 `card.action.trigger`（与 `im.message` 同进程）。
2. 私聊先发写报口述 → 收到摘要 +（若落草稿）互动卡片。
3. 再发一句补充（可不含「日报」二字，如 `补充：跨期签署协议`）→ 应再次 ACK + Hermes，证明会话续写。
4. 回复 `定稿` **或** 点卡片「确认定稿」→ 应收到「已定稿」；Orient-G「我的汇报」该条为 `finalized`（质量门不过则会回失败文案且保持草稿）。
5. 测完用 `python scripts/purge_work_report_test_junk.py` 或汇报助理侧清理本轮标题稿，避免污染云盘夹。

> **UX：** Bot 写报/Hermes/部门周报等对话回复不再附 `FEISHU_REPORT_ASSISTANT_URL` 或「请打开 Orient-G 汇报助理…」行（飞书内链效果差）；用户自行打开 AI内网。该 URL 仍用于**到期轻推** CTA。卡片按钮依赖飞书开放平台对该应用开启卡片交互 / 长连接回调能力；若卡片点击无响应，仍可用文本「定稿」完成同一 finalize 路径。

### 环境变量（应用 B）

```env
FEISHU_BOT_APP_ID=
FEISHU_BOT_APP_SECRET=
# 唯一允许：websocket；默认 disabled（未就绪不抢连接）
FEISHU_CONNECTION_MODE=disabled
# Gateway → POST /api/admin/feishu/bot/event（Bearer）
FEISHU_BOT_EVENT_TOKEN=
# FEISHU_WS_FORWARD_BASE_URL=http://127.0.0.1:8000
# 到期轻推（控频：到期前 N 天，每事项每天 ≤1 条）
FEISHU_DUE_PUSH_ENABLED=false
FEISHU_DUE_PUSH_DAYS_BEFORE=1
# 到期轻推 CTA（绝对 URL）；Bot 对话回复不再附此链
FEISHU_REPORT_ASSISTANT_URL=https://orient-g.example/ai-interaction?view=report
# Bot 异步 Hermes 超时（秒）；默认 90
# FEISHU_BOT_HERMES_TIMEOUT_S=90
```

长连接**只**挂在 Bot App 上；镜像 App 无需、也不应开事件订阅。

---

## 环境变量总览（写入项目根 `.env`，勿提交）

```env
# —— 文档镜像 App（b；生产需配齐 FOLDER + MANAGEMENT；开发 MANAGEMENT 必须空）——
FEISHU_APP_ID=
FEISHU_APP_SECRET=
FEISHU_DOC_FOLDER_TOKEN=
FEISHU_MANAGEMENT_OPEN_IDS=

# —— 财务汇报 Bot App（c；推荐与上表独立）——
FEISHU_BOT_APP_ID=
FEISHU_BOT_APP_SECRET=
FEISHU_CONNECTION_MODE=disabled
FEISHU_BOT_EVENT_TOKEN=
# FEISHU_WS_FORWARD_BASE_URL=http://127.0.0.1:8000
FEISHU_DUE_PUSH_ENABLED=false
FEISHU_DUE_PUSH_DAYS_BEFORE=1
# 到期轻推 CTA；Bot 对话回复不再附此深链
FEISHU_REPORT_ASSISTANT_URL=https://orient-g.example/ai-interaction?view=report
# FEISHU_BOT_HERMES_TIMEOUT_S=90
```

凭证示例与字段说明亦见仓库根 `.env.example` 中「飞书」一节（注释模板，无真实密钥）。

---

## 行为摘要（1.2.4.b）

| 状态 | 含义 |
|------|------|
| `feishu_sync_status=skipped` | 未配置飞书镜像凭证 |
| `ok` | 定稿镜像成功；`feishu_document_id` / `feishu_url` 已回写 |
| `failed` | KB 定稿仍成功；结果卡可「重试同步」→ `POST /api/work-reports/feishu-retry` |

- **格式策略：** 定稿镜像把 `body_md` 解析为飞书结构化块再写入（`#`/`##`→heading、`**`→加粗、列表→bullet/ordered、GFM/管道表→table），对齐人工排版观感；**禁止**把整篇 Markdown 当纯 text 灌入（否则飞书会露出 `#`/`**`）。解析失败时才回退纯 text。若「跨期/待办」仅为可解析 bullet（含「（负责人：…）」），镜像侧升成两列 `事项 | 说明`（说明含时点与负责人，**不回写 KB**）；创建 table 时写入 `column_width`（总宽约 700px，按内容比例分配），避免飞书默认窄列导致狭长换行。无法可靠推断列时保持 bullet，禁止瞎转错表。
- **草稿永不同步**飞书；仅定稿镜像。改稿回 draft 时**保留** `feishu_document_id`（再定稿 upsert 同一文档），但**清空** `feishu_url` / `feishu_sync_status`，避免草稿 UI 像已同步。
- 再次定稿更新**同一** `feishu_document_id`（有 id 则 update，无 id 才 create；更新失败不自动新建散落文档）。
- 删除汇报 / 测完 purge：best-effort **删除**对应飞书镜像；`scripts/purge_work_report_test_junk.py` 默认会扫 `FEISHU_DOC_FOLDER_TOKEN` 夹，清孤儿与 pytest fixture 短标题残留，**保留** index 仍挂接的非冒烟 `feishu_document_id`。
- **运维约束：** pytest 默认 `conftest` 禁用真飞书（`feishu_app_id/secret=None`）；真机联调须显式 `@pytest.mark.feishu_live`，且 teardown / purge 必须删飞书镜像，禁止只清 KB/index 留夹内孤儿。
- `FEISHU_MANAGEMENT_OPEN_IDS`：仅 **部门周/月报 submit**、且文档**已镜像**时扩飞书「可阅读」；**开发必须留空**（跳过分享=预期）；**仅生产**测通后配齐（见「分阶段配置」Phase 3）。**个人汇报不走此路径**。
- 轻推与写报追问并存；**一期无**站内催办条。

相关规格：[1.2.4.b 云文档镜像](../specs/features/1.2.4.b-飞书云文档镜像.md) · [1.2.4.c 长连接机器人](../specs/features/1.2.4.c-飞书长连接机器人.md) · 总览 §8.4。

---

## 与控制台对不上时

1. **先搜 scope，再对中文名**：在 **权限管理 → 开通权限** 搜索框粘贴 `docx:document`、`docs:permission.member:create`、`im:message:send_as_bot` 等；展示名可能微调，scope 相对稳定。
2. **菜单改名**：若找不到「事件与回调」，在应用内搜「事件」「订阅方式」「长连接」；目标文案仍是 **使用长连接接收事件**（对比项多为「将事件发送至开发者服务器」）。
3. **勾了权限仍 99991672 / permission denied**：多半未 **创建版本并发布通过**，或只改了测试版未同步正式版。
4. **文档 API 403 / `1770040` 无文件夹权限**：API scope 已开仍不够时，是**资源级**问题。文件夹**不能**直接把应用加成协作者；见上文 Phase 2 Option A/B 与[云文档资源权限 FAQ](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app?lang=zh-CN)。
5. **找不到 API 调试台**：它**不在**应用左侧菜单。请用 [api-explorer](https://open.feishu.cn/api-explorer) 或接口文档页的 **「尝试一下」**；见 Option A 小节与[调试台指南](https://open.feishu.cn/document/tools-and-sdks/api-explorer-guide?lang=zh-CN)。
6. **create_folder 报缺权限**：确认已开 `space:folder:create`（或 `drive:drive`）且**发版通过**；仅有 `docx:document` 不够。
7. **create_folder 报 HTTP 400 / `1061002`（params error）**：这是**参数错误**，不是缺权限。优先检查请求体是否同时含非空 `name` 与显式 `"folder_token": ""`（根目录）；勿 omit 字段、勿填 `"0"`。详见上文「Option A · 错误码 1061002 排障」。
8. **Option A 建夹后个人账号看不到 / 打不开**：属预期——夹在应用云空间。客户端无法在未打开的夹上点「分享」加自己；用应用身份 `POST .../permissions/{folder_token}/members?type=folder` 加 `openid` 协作者。见上文「Option A · 给人账号开文件夹可见/可编辑」。
9. **加人协作者报 HTTP 400 / `1063001`（Invalid parameter）**：这是**参数错误**，不是缺 scope。优先核：`member_type` 必须是 **`openid`**（不是 `open_id`）、Query **`type=folder`** 与 `folder_token` 匹配、`member_id` 是**应用 A** 下的用户 `ou_…`。详见上文「Option A · 错误码 1063001 排障」。权限/可见性问题对照 **1063002 / 1063003 / 1063004**。
10. **保存长连接失败**：须先有在线 WS 客户端，再保存订阅方式；见官方「应用未建立长连接」说明。
11. **不要发明本仓库未用的 scope**（如 `sheets:spreadsheet`）；以本节「实际调用的 API」与上表「是否必需」为准。
12. **私聊机器人无反应**：按序查 — (a) Gateway 终端是否出现 `im.message receive`（无则事件未到：可用范围/未发版/未订 `im.message.receive_v1`/长连接未保存）；(b) 随后是否有 `forwarded bot/event … code=`（`401` 多为重启后 `FEISHU_BOT_EVENT_TOKEN` 与 backend 不一致，须同令牌重启两边）；(c) `feishu_reply_ok=True` 才表示已出站；映射可用 `GET /api/admin/feishu/identity`（admin）或库表 `feishu_identity_map` 核对 open_id。

### 研究来源（文档修订依据）

- [申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction?lang=zh-CN)
- [发布与审核自建应用](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review?lang=zh-CN)
- [创建文档（docx）](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/create?lang=zh-CN)（含 `folder_token` / `1770040`）
- [新建文件夹](https://open.feishu.cn/document/server-docs/docs/drive-v1/folder/create_folder?lang=zh-CN)（`drive:drive` 或 `space:folder:create`；错误码含 **1061002 params error**）
- [API 调试台使用指南](https://open.feishu.cn/document/tools-and-sdks/api-explorer-guide?lang=zh-CN)（入口：文档「尝试一下」或 [api-explorer](https://open.feishu.cn/api-explorer)）
- [开发工具概述](https://open.feishu.cn/document/tools-and-sdks/developer-tools-portal?lang=zh-CN)
- [文档概述 / 块 API 权限](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/docx-overview?lang=zh-CN)
- [增加协作者权限](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create?lang=zh-CN)（`type=folder` 可加用户 openid；文件夹不可直接加应用；错误码含 **1063001 Invalid parameter**）
- [如何获取指定用户的 Open ID](https://open.feishu.cn/document/faq/trouble-shooting/how-to-obtain-openid?lang=zh-CN) · [如何获取不同的用户 ID](https://open.feishu.cn/document/platform-overveiw/basic-concepts/user-identity-introduction/open-id?lang=zh-CN)
- [如何为应用开通云文档相关资源的权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app?lang=zh-CN)
- [云空间常见问题](https://open.feishu.cn/document/server-docs/docs/drive-v1/faq?lang=zh-CN)
- [云文档常见问题（token / 应用 open_id）](https://open.feishu.cn/document/server-docs/docs/faq?lang=zh-CN)
- [发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create?lang=zh-CN)
- [接收消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive?lang=zh-CN)
- [使用长连