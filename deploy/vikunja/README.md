# Vikunja 内网部署与运维手册（1.2.4.d）

> **Feature**：[specs/features/1.2.4.d-Vikunja团队待办.md](../../specs/features/1.2.4.d-Vikunja团队待办.md)  
> **Plan**：D1 compose · **D2** 本手册（模板 + 账号角色 + 提醒去重）· D3 `/utils` 新标签  
> **边界**：本栈**不含**汇报 finalize→写库、Bot 确认建任务（→ **e / post-d**）；**不含** iframe 内嵌。

与 Orient-G 业务 compose **隔离**（独立 PG / volume），模式对齐 [`deploy/gitea/`](../gitea/)。

---

## D1 · 启动

### 1. 准备环境变量

```bash
cd deploy/vikunja
cp .env.example .env
# 编辑 .env：VIKUNJA_PUBLIC_URL、VIKUNJA_JWT_SECRET、VIKUNJA_DB_PASSWORD
```

| 变量 | 含义 | 仓库约定 |
|------|------|----------|
| `VIKUNJA_PUBLIC_URL` | 浏览器可达根 URL（无尾斜杠） | 占位即可；真实内网地址只写本机 `.env` |
| `VIKUNJA_BIND_IP` | 宿主机绑定 | 默认 `127.0.0.1`；生产用内网 IP 或 `0.0.0.0`+防火墙 |
| `VIKUNJA_HOST_PORT` | 宿主机端口 | 默认 `3456` |
| `VIKUNJA_JWT_SECRET` | API JWT | **必改**；`openssl rand -hex 32` |
| `VIKUNJA_DB_*` | 独立库账号 | **必改**口令；勿复用 Orient-G 主库 |
| `VIKUNJA_ENABLE_REGISTRATION` | 自助注册 | 默认 `false`（显式开通） |

Orient-G 前端入口（D3）读取同名 **`VIKUNJA_PUBLIC_URL`**（见仓库根 `.env.example` / `frontend/.env.local.example`）。两边须一致。

### 2. 拉起

```bash
docker compose -f docker-compose.vikunja.yml --env-file .env up -d
```

健康检查：浏览器打开 `VIKUNJA_PUBLIC_URL`；首次访问按 Vikunja 向导创建**本地管理员**（口令只存运维密码库，**勿写入本仓库**）。

### 3. 停止 / 备份卷

```bash
docker compose -f docker-compose.vikunja.yml --env-file .env down
# 数据在 Docker volume：vikunja-pgdata（库）、vikunja-files（附件）
# 备份示例（主机名按实际改）：
#   docker run --rm -v deploy_vikunja_vikunja-pgdata:/data -v "$PWD":/backup alpine \
#     tar czf /backup/vikunja-pgdata-$(date +%F).tgz -C /data .
```

卷名前缀随 compose 项目名变化；用 `docker volume ls | findstr vikunja` 核对。

---

## D2a · 推荐项目模板（团队共享 + 个人）

采访锁定：**团队共享看板与个人看板并存**；禁止默认「全员一个大杂烩、无个人区」。

### 建议结构（财务组一期）

| 项目 | 可见性 | 用途 | 何类事项放这里 |
|------|--------|------|----------------|
| **财务部 · 共享看板** | 财务成员 + lead 共享 | 跨人协作、互指、部门可见进度 | 需同事接手/联办；负责人盯的跨人交付；部门周节奏相关待办 |
| **个人 · {姓名或 Orient-G 用户名}** | 仅本人（可选加 lead 只读） | 个人执行清单 | 仅自己推进、暂不需互指；写报线索拆出的私事项（未确认进团队前） |

可选第三类（非一期必达）：**财务部 · 管理层只读视图**（或把管理层加为共享项目 Viewer）——可见性走角色，**不**用「全员进同一飞书文件夹」替代。

### 看板列表（共享项目建议列）

与 Vikunja 默认 Kanban 对齐即可，推荐四列：

1. **待办**（Open / To Do）  
2. **进行中**  
3. **待确认 / 阻塞**  
4. **完成**

个人项目可用更简三列：待办 · 进行中 · 完成。

### 事项分流口诀

- **要互指 / 改派 / 部门盯** → 团队共享项目  
- **只提醒自己、未确认是否公开** → 个人项目；确认需协作后再挪到共享（或 post-d 经人确认写入时标注个人/团队）  
- **禁止**把汇报正文、飞书日历描述当第二套任务真相（due 只在 Vikunja）

### 套用步骤（管理员 / lead）

1. 用 Vikunja 管理员建「财务部 · 共享看板」，按上表加成员。  
2. 为每位已开通用户建「个人 · …」项目（或指导用户自建，但须在开通清单勾选）。  
3. 在共享项目说明（Description）贴一句：「团队协作进本板；个人执行进个人板。」

---

## D2b · Orient-G → Vikunja 账号 / 角色手册

**Source of truth = Orient-G**（用户身份、部门、lead/member 意图）。  
**禁止**「碰巧同名即视为同一人」；必须**显式开通**并在清单留痕。

### 开通步骤

- **自动化（推荐 · D4）**：见下方 **D4**（`scripts/provision_vikunja_users.py`）。开发/生产共用同一 Vikunja 时，权威源用**生产** Orient-G；开发库勿全量灌入。  
- **人工（仍可用）**：

1. 在 Orient-G 确认用户存在且部门/角色正确（参考 [`docs/test-accounts.md`](../../docs/test-accounts.md) 命名；**勿改** `admin` / 内网登记的受保护业务管理户密码策略以外的约定）。  
2. Vikunja 管理员 → Users → **Create user**（邮箱可用公司邮箱；**用户名建议与 Orient-G `username` 一致**，但这是便利而非身份证明——仍以开通记录为准）。  
3. 将用户加入 **财务部 · 共享看板**，并确保其有**个人项目**。  
4. 按角色表授予项目权限（见下）。  
5. 登记开通表：`orient_g_username` · `vikunja_user_id/username` · 角色 · 操作人 · 日期。  
6. 通知用户：入口为 Orient-G **`/utils` → 团队待办**（新标签），勿与「数据解析 / Excel 看板」混淆。

OIDC / SSO：仍为后延可选项，非 d 一期 blocker。

### 角色对照

| Orient-G 意图 | Vikunja 建议 | 能力（产品期望） |
|---------------|--------------|------------------|
| 部门 **member** | 共享项目 **Member**；个人项目 Owner | 建任务、**互指**同事、改自己负责任务状态 |
| 部门 **lead**（`is_department_lead`） | 共享项目 **Admin**（或等价可管理成员/权限） | 上列 + **改派**、**关闭**他人任务、调整成员 |
| 系统 **admin** | Vikunja **Admin** | 开通用户、全局设置；日常任务仍走项目角色 |
| **管理层**（只读浏览意图） | 共享项目 **Viewer**（或只读成员） | 看进度；默认不互指（若业务需要可升 Member，须手册注明） |

权限变更：**谁操作**——日常项目成员变更由部门 **lead** 或 Vikunja Admin；全局注册开关 / JWT / 库口令仅运维 Admin。变更后更新开通表。

### 明确禁止

- 未开通就假设「同名账号能登录」  
- 打开 `VIKUNJA_ENABLE_REGISTRATION=true` 让全员自助注册充当开通  
- 把 excel-kanban 或汇报助理说成「内置看板」

---

## D4 · 开通自动化（脚本 · 幂等）

脚本：`scripts/provision_vikunja_users.py`  
实现：`backend/services/vikunja_provision.py`

### 拓扑（本环境锁定）

**开发 Orient-G 与生产 Orient-G 复用同一 Vikunja Docker**（单一账号空间）。

| 原则 | 说明 |
|------|------|
| 权威开通源 | 默认 **生产** Orient-G 库（`ORIENTG_PROVISION_SOURCE_LABEL=prod`） |
| 禁止 | 对开发库 + 生产库各跑一遍「全量灌入」同一 Vikunja（测号污染、同名冲突） |
| 开发侧写入 | 必须 `--dry-run` **或** `--usernames` 白名单 **或** 显式 `--allow-nonprod-write-to-shared-vikunja` |
| 生产用户集 | 适用；请用**生产** DB + 本共享 Vikunja 的 env 跑脚本，**不要**用开发库全量同步 |

`VIKUNJA_SHARED_WITH_ORIENTG_ENVS=true`（默认）启用上述闸。若将来拆成独立 Vikunja，可设 `false`。

### 过滤规则（谁会被开通）

同时满足「活跃」且命中任一：

1. 部门 = **财务部**（`user_department_roles.department_id`）  
2. 角色含 **管理层**  
3. 系统 **admin**（需要 Vikunja 运维访问；**纳入**开通。实例级 `is_admin` 仅在 Admin API/Pro 可用时尝试；否则共享项目 Admin + 文档人工提升）

默认排除 ephemeral 测号（`wr_*` 等，见 `ephemeral_test_accounts`）。`--include-ephemeral` 可关闭过滤。

### 角色 → 共享项目权限

| Orient-G | Vikunja「财务部 · 共享看板」`permission` |
|----------|------------------------------------------|
| 财务 member | Read&Write = **1** |
| 财务 lead（`is_department_lead`） | Admin = **2** |
| 管理层（非财务优先 Viewer） | Viewer = **0** |
| 系统 admin | Admin = **2**（并尝试实例 admin） |

项目标题可用 `VIKUNJA_SHARED_PROJECT_TITLE` 覆盖，默认「财务部 · 共享看板」；不存在则由管理员身份创建。  
个人板：「个人 · {username}」——对新用户用默认口令代登录创建；**已存在且已改密**的用户会标 `personal=skipped`（可手工建）。

### 默认口令

- `VIKUNJA_PROVISION_DEFAULT_PASSWORD` 默认 **`123456`**（对齐 Orient-G 管理重置默认）  
- **无** Orient-G↔Vikunja 密码同步；**已存在用户不改密**  
- 请通知用户首次登录后修改（Vikunja 若强制改密则跟其产品行为；脚本不代改）  
- 建用户：优先 `POST /api/v1/admin/users`；免费版无 Admin Panel 时回退  
  `docker exec $VIKUNJA_DOCKER_CONTAINER /app/vikunja/vikunja user create …`  
- 项目成员始终走 HTTP API（管理员 JWT / API Token）

### 环境变量

写入仓库根 `.env`（推荐）或 shell（**勿提交密钥**）。`deploy/vikunja/.env.example` 有同名占位。

**重要**：`scripts/provision_vikunja_users.py` 启动时会用 `python-dotenv` **显式加载**仓库根 `.env`，并合并可选的 `deploy/vikunja/.env`（不覆盖已在进程环境中的键）。仅靠 pydantic Settings **不会**把 `VIKUNJA_*` 灌进 `os.environ`；compose 的 `deploy/vikunja/.env` 也不会自动被脚本读到，除非路径如上或你自行 `export`。

| 变量 | 含义 |
|------|------|
| `VIKUNJA_API_URL` 或 `VIKUNJA_PUBLIC_URL` | API 根 URL（无尾斜杠） |
| `VIKUNJA_ADMIN_USERNAME` / `VIKUNJA_ADMIN_PASSWORD` | 管理员登录换 JWT（推荐） |
| `VIKUNJA_API_TOKEN` | 可选；无 Admin Panel 时可能无法建用户，仍可用于项目 API |
| `VIKUNJA_PROVISION_DEFAULT_PASSWORD` | 新用户口令，默认 `123456` |
| `VIKUNJA_SHARED_PROJECT_TITLE` | 默认 `财务部 · 共享看板` |
| `VIKUNJA_CREATE_PERSONAL_PROJECTS` | 默认 `true` |
| `VIKUNJA_DOCKER_CONTAINER` | CLI 回退容器名，默认 `vikunja` |
| `VIKUNJA_PROVISION_EMAIL_DOMAIN` | 占位邮箱域，默认 `orient-g.local` |
| `VIKUNJA_SHARED_WITH_ORIENTG_ENVS` | 默认 `true`（共享实例安全闸） |
| `VIKUNJA_PROVISION_AUTHORITATIVE_SOURCE` | 默认 `prod` |
| `ORIENTG_PROVISION_SOURCE_LABEL` | 当前连接的 Orient-G 库标签：`prod` / `dev` |
| `VIKUNJA_PROVISION_SYNC_PERMISSIONS` | 默认 `false`（只升不降）；`true` 或 `--sync-permissions` 可强制对齐（含降级） |
| `DATABASE_URL` | Orient-G 库；权威全量时须为生产，脚本会打印脱敏 host/db |

注册保持关闭：`VIKUNJA_ENABLE_REGISTRATION=false`。

权限默认**只升不降**：若人工已把管理层升为更高项目权限，重跑不会打回 Viewer；需要强制对齐时加 `--sync-permissions`。

### 怎么跑

**生产 Orient-G（权威全量，幂等可重跑）：**

```bash
# 确保 DATABASE_URL 指向生产 Orient-G；Vikunja 指向共享实例
# 仓库根 .env 写好 VIKUNJA_* / DATABASE_URL 后：
set ORIENTG_PROVISION_SOURCE_LABEL=prod
python scripts/provision_vikunja_users.py --confirm-prod-db
```

**开发 Orient-G（共用同一 Vikunja）：**

```bash
set ORIENTG_PROVISION_SOURCE_LABEL=dev
python scripts/provision_vikunja_users.py --dry-run
python scripts/provision_vikunja_users.py --usernames fin_pro01_lead01,fin_pro01_member01
# 危险全量（一般不要）：
# python scripts/provision_vikunja_users.py --allow-nonprod-write-to-shared-vikunja
```

失败按用户打印；结尾有汇总。退出码：`0` 成功，`2` 缺 API URL，`3` 安全闸，`4` 部分用户失败。
仅设 `ORIENTG_PROVISION_SOURCE_LABEL=prod` **不够**：本地/测试形态的 `DATABASE_URL` 仍会被拒绝；权威全量还须 `--confirm-prod-db`。

---

## D2c · 提醒去重原则

对齐 feature §6.6（采访锁定）：

| 维度 | 归属 |
|------|------|
| 到期日 / 任务状态 **权威存储** | **Vikunja** |
| 站内到期提醒 | Vikunja in-app |
| 飞书轻推 | 连贯性催办（continuity nudge）：控频、摘要级；**不**另造第二套 due |

**原则（写死）：**

1. **单一权威 due**：截止日期只以 Vikunja 为准；飞书消息不得成为另一套到期日。  
2. **通道分工**：Vikunja = 任务态与到期提醒主通道；飞书 = 对已登记事项的轻量连续催促（及一期写报跨期线索），避免同一 due 在同一自然日对同一用户重复轰炸。  
3. **控频**：同一 `task_id`（或等价键）× 同一用户 × 同一自然日，飞书轻推 **最多 1 条**。  
4. **与 Vikunja 站内提醒的关系（本期选定）**：若 Vikunja 已送达站内提醒，飞书侧 **跳过当日轻推**（缺席/未读补推留待后续运维开关；默认跳过，避免双通道同日双推）。  
5. **禁止双真相**：不得在飞书日历事件描述里复制任务正文当同步；日历深度属 **e**。

实现飞书轻推时须遵守本表；d 验收以**文档化**为准，不要求本期改推送代码。

---

## D2d · 管理员初始账号与备份（附页）

| 项 | 说明 |
|----|------|
| 初始 Admin | 首次 Web 向导创建；口令进运维密码库，**不入库** |
| 日常 Admin | 至少 2 名运维可登录；离职即关 Vikunja 账号并轮换 JWT（若怀疑泄露） |
| 备份 | 定期备份 `vikunja-pgdata` + `vikunja-files`；恢复前 `compose down`，再还原 volume |
| 与 Orient-G 主库 | **禁止**把 Vikunja 表建进 `mgmt_web`；本 compose 自带 `vikunja-db` |
| 升级 | 先备份；再改 `VIKUNJA_IMAGE` tag 后 `compose up -d`；关注官方 release note |

---

## D5 边界声明（摘录）

- 本项 ≠ excel-kanban（数据可视化）。  
- 飞书日历深度、Bot 确认写 Vikunja、汇报定稿→候选→人确认→写库：**不在** d 勾选；属 **e / post-d**。  
- **禁止** finalize 静默 `create task`。

## 验收冒烟（互指 · 运维执行）

1. 两名已开通用户登录 Vikunja，在共享项目互相指派，看板可见状态变化。  
2. lead 改派 / 关闭一条任务。  
3. Orient-G `/utils`「团队待办」新标签打开 `VIKUNJA_PUBLIC_URL`（网络允许时）。

**证据（2026-12-01）：** 真机互指 + lead 改派/关闭 + `/utils` 新标签冒烟已跑；**1.2.4.d** Done bar 达成（D5 文档收口 2026-12-02）。
