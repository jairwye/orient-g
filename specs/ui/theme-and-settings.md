# 全站外观（深色 / 浅色）与右上角设置

| 项 | 内容 |
|----|------|
| 状态 | **draft**（2026-12） |
| 实现 | `frontend/app/styles/theme.css`、`frontend/app/lib/theme.ts`、`frontend/app/contexts/ThemeContext.tsx`、`frontend/app/components/FloatingSettings.tsx`、`ChangePasswordForm.tsx`、`lib/session_actions.ts` |
| 接口 | [`api-contract.md`](../api/api-contract.md) §12（`/api/auth/preferences`、`/me.preferences`） |
| 关联 | [`viewport-adaptive.md`](viewport-adaptive.md)（浅色阴影与裁切）、[`ai-interaction.md`](ai-interaction.md)（输入卡浅色阴影） |

## 1. 外观模式

| 选项 | 行为 |
|------|------|
| 深色（默认） | `html.dark`；历史 zinc 深色壳层，视觉不变 |
| 浅色 | `html.light`；语义 token `--og-*` 切换，并在 `theme.css` 中把常见 zinc 工具类重映射到浅色值，覆盖存量页面 |
| 随系统 | 按**本地时钟**判定：06:00–17:59 浅色，其余深色（不读 OS `prefers-color-scheme`）；每分钟复查一次 |

- 取值优先级：账号偏好（服务端）> 本人 localStorage 缓存 > 深色。缓存记录归属用户名，换号时不沿用他人偏好。
- 未登录页面（登录页）一律深色；登出、会话过期、改密成功后清缓存并回到深色。
- 首屏防闪：`layout.tsx` 内联 `THEME_BOOTSTRAP_SCRIPT` 在 hydrate 前写入 `html` class。
- 图表颜色经 `business_chart_colors.ts` 的 `CHART_CHROME` / `setResolvedChartTheme` 跟随主题；深色取值保持历史值不变。

## 2. 右上角设置（`FloatingSettings`）

- 位置：`fixed`，右缘对齐 AI 互动页圆角主框外缘（`--og-align-inset-r`），由 `DashboardLayout` 渲染，所有已登录用户可见（无角色区分）。
- 触发钮仅图标、无底无框。颜色用 `--og-text-muted`，不透明度约 0.84（悬停 / 展开约 0.94，键盘焦点为 1），深于 `--og-text-faint`、浅于正文。
- 面板内容：外观三选一、修改密码（成功后需重新登录）、退出登录。Esc / 点击面板外关闭。
- 原侧栏「用户管理」页（`/user`）取消；旧链接由 `AuthGuard` 重定向到 `/ai-interaction`。首次登录强制改密仍走 `/change-password`（复用 `ChangePasswordForm`）。

## 3. 滚动条

- 滚动宿主加 `og-scroll-host` 隐藏原生条，由 `OgCustomScrollbar` / `OgScrollArea` 自绘（Chrome / Edge / Firefox 外观一致）。自绘条仅供指针拖动，标记 `aria-hidden`；键盘与读屏仍使用宿主的原生滚动。
- 视口适配型面板禁止为装内容出现滚动条，见 [`viewport-adaptive.md`](viewport-adaptive.md) §滚动策略。

## 4. 约束

- 新组件优先用 `--og-*` token 与 `BUSINESS_CHART_COLORS`，不要新增依赖 zinc 重映射的写法；浅色重映射只为兼容存量页面。
- 不引入外部字体或 CDN；偏好只存外观，不存业务数据。

## 5. 验收

1. 切换浅色后刷新页面，首屏无深色闪烁；换另一账号登录，不继承上一账号的浅色。
2. 账号 A 设为浅色，在另一浏览器登录 A，自动应用浅色。
3. 登出后登录页为深色。
4. 随系统：把本机时间调到 05:59 / 06:00 / 17:59 / 18:00，外观在一分钟内按上表切换。
5. 后端迁移未执行时，`/me` 仍返回 200（`preferences.theme = null`），页面按深色显示。
