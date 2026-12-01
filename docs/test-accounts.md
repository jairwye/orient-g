# 测试账户命名与维护清单

> **仅内网 / 开发库使用。** 下列明文密码便于本地与 CI 联调，**禁止**用于生产，也**禁止**把真实生产密码写进本文件。  
> 用户主数据在 PostgreSQL：`app_users` + `user_department_roles` / `user_project_roles`（不是 `.env`）。  
> 本文件**应入库**（勿 gitignore）；新测试前先查表复用，禁止随意新开前缀。

---

## 1. 命名规则

统一格式：

```text
{部门缩写}_{项目编号}_{角色和编号}
```

示例：`fin_pro01_member01`

| 段 | 规则 | 说明 |
|----|------|------|
| 部门缩写 | 小写英文缩写 | 见下表；与 ACL 部门中文名对应 |
| 项目编号 | `proNN` | **默认一律 `pro01`**；仅当测试必须区分多个项目时才用 `pro02`、`pro03`…（与库内 `proj1`/`proj2`/`proj3` 语义对齐时再升号） |
| 角色和编号 | `memberNN` / `leadNN` | 普通成员 / 部门或项目负责人；同语义多户则递增 `01`、`02`… |

### 1.1 部门缩写表

| 缩写 | 部门（库内 `department_id`） | 备注 |
|------|------------------------------|------|
| `fin` | 财务部 | 财务矩阵 / 汇报助理 SOP 主账号所在部门 |
| `rd` | 研发部 | ACL 部门/项目矩阵常用 |
| `zb` | 总裁办 | 需要时再开标准户并登记本表 |
| `mgmt` | （系统角色「管理层」） | **特殊角色**前缀；见 §1.3，勿与部门缩写混用 |

### 1.2 角色段约定

| 角色段 | 含义 |
|--------|------|
| `memberNN` | 部门成员；若同时挂项目，则为该 `proNN` 的项目成员（非 lead） |
| `leadNN` | 部门负责人（`is_department_lead=true`）或项目负责人（`is_project_lead=true`）；具体以账户表「部门/项目」列为准 |

### 1.3 特殊角色（可单独命名，必须在本表标注）

| 用户名 | 说明 |
|--------|------|
| `admin` | 系统管理员习惯名；**禁止改名/改密/删除** |
| （受保护业务管理户） | 实名用户名**仅存内网运维名册**（不上公开仓）；**禁止改名/改密/删除** |
| `mgmt_pro01_member01` 等 | 若需长期「管理层」角色测试户，用 `mgmt_` 前缀并登记；当前开发库可暂无常驻户 |

### 1.4 禁止事项

- 再为每类测试新开前缀（如历史 `wr_*` 长期户、`finance_test`、`qa_*`、`u_*`）
- 无清单登记的长期 `test` / `demo` / `tmp` / `*_pytest` 常驻户
- 用随机乱码建「永不清理」账号
- 动 `admin` / 内网登记的受保护业务管理户

### 1.5 推荐入口

- 财务部标准户：`scripts/create_finance_test_user.py`（默认 `fin_pro01_member01` / `FinanceTest!2026`）
- 财务部负责人：`scripts/create_finance_test_user.py --username fin_pro01_lead01 --lead`（`is_department_lead=true`）
- 代码：`backend.services.dev_users.ensure_department_test_user`（临时户须成对 `delete_user`；负责人传 `is_department_lead=True`）
- 删除：`backend.services.user_acl_store.delete_user(username)`（会清部门/项目角色行）

---

## 2. 标准测试账户（当前开发库）

统一测试密码（可用环境变量 `ORIENTG_FINANCE_TEST_PASSWORD` 覆盖登录脚本默认值）：

| 项 | 值 |
|----|-----|
| **明文密码** | `FinanceTest!2026` |
| 覆盖变量 | `ORIENTG_FINANCE_TEST_PASSWORD`（可选） |

| 用户名 | 密码 | 部门 | 项目 | 角色语义 | 用途 | 对应旧名 |
|--------|------|------|------|----------|------|----------|
| （受保护业务管理户） | （勿改；实名仅内网名册） | 财务部 · lead | — | 系统 `admin` | 真实业务/管理；公开仓不写实名 | — |
| `admin` | （勿改；本表不记录） | 财务部 · lead | proj2 lead / proj3 成员 | 系统 `admin` | 系统管理员 | — |
| `fin_pro01_member01` | `FinanceTest!2026` | 财务部 | — | 财务成员 | 浏览器 E2E / 汇报助理 / Hermes / 财务矩阵 **SOP 主账号** | `finance_test` |
| `fin_pro01_member02` | `FinanceTest!2026` | 财务部 | — | 财务成员 | ACL：第二财务成员（与 member01 同部门语义，便于双用户场景） | `u_fin_1` |
| `fin_pro01_member03` | `FinanceTest!2026` | 财务部 | — | 财务成员 | 1.2.4 部门周报汇总：第三财务成员（与 01/02 三人成员周报→部门汇总） | — |
| `fin_pro01_lead01` | `FinanceTest!2026` | 财务部 · lead | — | 财务部门负责人 | 1.2.4.a A15：部门周报浏览器负责人全链路（synthesize→定稿→submit） | — |
| `rd_pro01_member01` | `FinanceTest!2026` | 研发部 | — | 研发成员 | ACL：研发部成员 | `u_rd_1` |
| `rd_pro01_lead01` | `FinanceTest!2026` | 研发部 · lead | — | 研发部门负责人 | ACL：部门 lead | `u_rd_lead` |
| `rd_pro02_member01` | `FinanceTest!2026` | 研发部 | proj2 成员 | 项目成员 | ACL：proj2 成员 | `u_proj2_1` |
| `rd_pro03_member01` | `FinanceTest!2026` | 研发部 | proj3 成员 | 项目成员 | ACL：proj3 成员 | `u_proj3_member` |
| `rd_pro03_lead01` | `FinanceTest!2026` | 研发部 | proj3 lead | 项目负责人 | ACL：proj3 lead | `u_proj3_lead` |

**合并说明**：`finance_test` 与 `u_fin_1` 同为财务部成员、无项目；未强行删并为一户，而是保留 `member01`（SOP）+ `member02`（ACL 第二财务户），避免破坏需要两个财务账号的场景。  
**1.2.4 部门周报汇总**：标准三成员为 `fin_pro01_member01` / `member02` / `member03`（均财务部成员、非 lead）；部门负责人标准户为 `fin_pro01_lead01`（`is_department_lead=true`，密码同统一测试密码）。内网另有受保护业务管理户（财务部 lead，**禁止改密**，实名不上公开仓）；浏览器 E2E 请用 `fin_pro01_lead01`。

清理/对齐基准日：2026-11-17。之后变更请改本表。

---

## 3. 使用约定

1. **新测试先查本表**：能复用标准户就复用；只有 ACL 覆盖面不够时才新增，并**立即登记**本表。
2. **禁止随意新开前缀**：长期户必须符合 `{dept}_{proNN}_{roleNN}`；不要再引入 `qa_` / `u_` / `finance_test` 等历史风格。
3. **项目号默认 `pro01`**：与「是否挂载 proj2/proj3」无关时仍用 `pro01`；仅当账户本身代表 proj2/proj3 成员或 lead 时用 `pro02`/`pro03`。
4. **创建后复核**：`list_users()` 或 SQL 查 `app_users`，确认部门/项目/lead 与本表一致。

---

## 4. pytest 临时账户规则

| 规则 | 说明 |
|------|------|
| 必须 teardown | `finally` / fixture 结束时调用 `delete_user`；禁止留在开发库 |
| **测完必清** | pytest / 浏览器 E2E / HTTP 冒烟结束后必须清 KB + `work_report_index` + 公共库挂载；部门周月报夹测完必须 purge。共用：`cleanup_ephemeral_owners` / `cleanup_ephemeral_bot_identity` / `purge_all_ephemeral_wr_junk`；运维一键：`python scripts/purge_work_report_test_junk.py`（收口 seed 加 `--prune-member-seeds`） |
| 命名倾向 | 优先贴近规则，如 `fin_pro01_member01_<8hex>`（见 `test_auth_finance_user_login.py`） |
| 历史 ephemeral 前缀 | 凡 `wr_*`（含 `wr_fs_` / `wr_xph_` / `wr_hj_` 等）、`finance_seed_*`、`finance_test_*`、`kb_incr_*`、含 `_e2e_` / `_pytest`、以及「本表标准户名 + `_` 后缀」的进程内临时号**仅允许**临时 + 强制删除；**不得**升为长期户。识别/清理：`backend/services/ephemeral_test_accounts.py` + `backend/tests/work_report_ephemeral_cleanup.py` |
| 汇报/KB 不得污染生产公共库 | 创建用户/夹/文档或挂载共享 collection 的用例必须有 module/`finally` teardown；跑完后 `c_finance_public_1` 不得残留 `wr_*` / `finance_test_*` / `*_pytest` 等测试夹；§2 标准户本体永不清，但其名下标题含「冒烟/E2E/smoke/Feishu mirror」的稿**必须**测后删除 |
| 密码 | 临时户密码可任意符合 `ensure_department_test_user` 约束（非 `123456`）；**不要**把一次性临时密码当标准清单维护 |

---

## 5. 运维备注

- **存储**：`app_users` + `user_department_roles` + `user_project_roles`；ACL 覆盖另见表 `kb_user_acl_overrides` / `kb_user_collection_write_overrides`
- **无硬外键**到 `app_users`；删除用户后可能残留 `owner_username` 软引用（文档/文件夹/汇报索引等），属历史测试垃圾时可另做清理
- **重启**：仅改库内用户行，**无需**重启前后端；已登录会话 JWT 可能仍有效至过期
- **身份行备份**（含 hash，勿提交远程）：`uploads/_ops_backups/app_users_cleanup_*.json`（`uploads/` 已 gitignore）
