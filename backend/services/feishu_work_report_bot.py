"""
1.2.4.c 财务汇报飞书机器人通道（第二入口）。

原则：
- 收消息仅长连接（WebSocket）；禁止公网 Webhook。
- Bot 是通道，不是第二套大脑：NL 推理走 scoped Hermes（同汇报助理
  `assistant=report` + skill.finance.work_report.v1）；落库走 work_report_orchestrator。
- 读取/需要/查看…草稿 ≠ 生成：注入已有稿上下文 + 代码侧禁止 save_draft；
  部门周报仅在明确「生成/汇总」且无现有稿时 synthesize 种子再 Hermes 润色。
- 未映射 open_id → 拒绝写入；非负责人拒部门汇总（薄守卫）。
- 群聊（chat_type=group）：字段可预留透传，但本项**不强开群写权威**（group_write_disabled）。
- ACK 秒级确认；Hermes 异步（勿在 feishu_ws_gateway 进程内跑 Hermes）。

本模块提供：
1) 事件处理（Gateway 内网转发 → handle_im_message / handle_card_action）
2) Bot×Hermes：即时 ACK → 异步 scoped Hermes → 摘要/草稿（对话回复不再附助理深链）
3) C11 私聊多轮会话 + 显式定稿（文本「定稿」/卡片确认）；**无确认不 finalize**
4) 连接模式检查与运维探测
不在此实现企微 / Vikunja / 群确认建任务（→ e）。

说明：`format_report_assistant_cta` 仍供到期轻推（feishu_due_push）使用；
Bot 写报/Hermes/部门周报等用户可见回复不再追加深链或「AI内网 → 汇报助理」行。
"""
from __future__ import annotations

import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout
from typing import Any, Callable

import jwt

from backend.config import settings
from backend.services.feishu_bot_session import (
    get_or_create_session,
    get_session,
    mark_collecting,
    mark_confirm_pending,
    mark_finalized,
    save_session,
)
from backend.services.feishu_identity_map import get_username_by_open_id
from backend.services.user_acl_store import get_user
from backend.services.work_report_agent_scope import (
    WORK_REPORT_SKILL_ID,
    resolve_work_report_agent_scope,
)
from backend.services.work_report_orchestrator import (
    WorkReportError,
    _can_aggregate_dept,
    _extract_section,
    compose_canonical_body_md,
    finalize,
    list_reports,
    public_card,
    save_draft,
    synthesize_dept_weekly_from_members,
)

logger = logging.getLogger(__name__)

# 简单写报意图：含「日报/周报/月报/写汇报」等
_WRITE_INTENT = re.compile(
    r"(写|提交|定稿|汇报|日报|周报|月报|工作总结)",
    re.I,
)

# 部门周/月报：负责人走 dept_*；非负责人拒绝，禁止静默落个人稿
_DEPT_WEEKLY_INTENT = re.compile(r"部门\s*周报|dept[_\s-]?weekly", re.I)
_DEPT_MONTHLY_INTENT = re.compile(r"部门\s*月报|dept[_\s-]?monthly", re.I)
_PERSONAL_WEEKLY_INTENT = re.compile(r"周报|weekly", re.I)
_PERSONAL_MONTHLY_INTENT = re.compile(r"月报|monthly", re.I)
# 明确「从成员生成/汇总」才走 synthesize；「需要/给我/获取…草稿」先取现有
_DEPT_WEEKLY_SYNTHESIZE_INTENT = re.compile(
    r"(生成|汇总|合成|根据\s*成员|从\s*成员|初稿)",
    re.I,
)
_DEPT_WEEKLY_FINALIZED_PREFER = re.compile(r"(定稿|已提交|submitted|finalized)", re.I)
_DEPT_WEEKLY_DRAFT_PREFER = re.compile(r"(草稿|draft)", re.I)
# 读取/查看已有稿（≠ 写/生成）；与 generate 词互斥
_WORK_REPORT_READ_INTENT = re.compile(
    r"(?:"
    r"(?:需要|给我|请给我|获取|读取|查看|看看|调阅|发我|发一下).{0,40}(?:草稿|定稿|日报|周报|月报)|"
    r"(?:读取|查看|看看).{0,20}(?:草稿|定稿)|"
    r"(?:日报|周报|月报).{0,16}(?:写了|内容是|是什么)"
    r")",
    re.I,
)
_WORK_REPORT_EXPLICIT_WRITE = re.compile(
    r"(?:写日报|写周报|写月报|写汇报|提交日报|提交周报|提交月报)",
    re.I,
)

# C11：显式定稿 / 继续修改（短句；勿与「写日报…定稿」长口述混淆）
_EXPLICIT_FINALIZE_RE = re.compile(
    r"^\s*(?:"
    r"(?:请)?(?:帮我)?(?:确认)?定稿(?:吧|了|一下)?|"
    r"确认定稿|"
    r"确认提交|"
    r"就这样定稿|"
    r"可以定稿"
    r")\s*[。.!！]?\s*$",
    re.I,
)
_CONTINUE_EDIT_RE = re.compile(
    r"^\s*(?:继续修改|再改改|继续改|修改草稿|先不定稿)\s*[。.!！]?\s*$",
    re.I,
)

_CONFIRM_MARKER_RE = re.compile(
    r"<!--\s*orientg:work_report_confirm\s*-->",
    re.I,
)

_FINALIZE_HINT = (
    "若确认无误，请回复「定稿」或「确认定稿」；"
    "也可点卡片「确认定稿」。继续改请回复「继续修改」。"
)

# Hermes 聊天气泡 meta footer（不得进 save_draft body）
_HERMES_META_LINE_RE = re.compile(
    r"(?:"
    r"^自检[：:].*$|"
    r"^待补量化.*$|"
    r"^待补充[：:].*$|"
    r"^待补(?!录).*$|"
    r"^.*不影响定稿.*$|"
    r"^.*可后续补充.*$|"
    r"^.*缺量化[，,]?请补数.*$|"
    r"^说明[：:].*该草稿已存在.*$|"
    r"^说明[：:].*report_id.*$|"
    r"^.*我不会自动定稿.*$|"
    r"^.*定稿请在页面[「\"']?汇报助理.*$|"
    r"^.*如需定稿请在页面.*汇报助理.*$|"
    r"^.*如需补充其他成员贡献.*$|"
    r"^.*口述给我即可补充.*$|"
    r"^同周期已定稿.*$|"
    r"^.*仍为草稿.*可点.*定稿.*$"
    r")",
    re.M,
)

BOT_CAPABILITY = "work_report_orchestrator"
BOT_ID = "finance_work_report"
_JWT_ALG = "HS256"

# 飞书 text content 实务上限约 4000；留余量后分段多气泡
_FEISHU_TEXT_SOFT_LIMIT = 3500
# 异步 Hermes 默认超时（秒），可被 settings 覆盖
_DEFAULT_HERMES_TIMEOUT_S = 90

# 到期轻推用：未配置绝对深链时的站内导航提示（禁止发不可点的相对路径）
_REPORT_ASSISTANT_NAV_HINT = "请在 Orient-G 打开：AI内网 → 汇报助理"


def connection_mode() -> str:
    mode = (settings.feishu_connection_mode or "disabled").strip().lower()
    if mode in {"websocket", "ws", "long_connection"}:
        return "websocket"
    return "disabled"


def assert_no_public_webhook() -> None:
    """回归：配置不得暗示 webhook 入站。"""
    mode = connection_mode()
    if mode != "websocket" and mode != "disabled":
        raise ValueError(f"unsupported_feishu_connection_mode:{mode}")


def bot_status() -> dict[str, Any]:
    assert_no_public_webhook()
    aid, _ = settings.feishu_bot_app_credentials
    return {
        "bot_id": BOT_ID,
        "capability": BOT_CAPABILITY,
        "connection_mode": connection_mode(),
        "credentials_configured": settings.feishu_bot_configured,
        "app_id_suffix": (aid[-6:] if len(aid) >= 6 else (aid or None)),
        "webhook_enabled": False,
        "hermes_async": True,
        "note": (
            "事件须在飞书开放平台选「长连接」；本机用 "
            "`python -m backend.scripts.feishu_ws_gateway`（FEISHU_CONNECTION_MODE=websocket）。"
            "写报：即时 ACK → 后端异步 scoped Hermes（assistant=report；"
            "私聊多轮会话；读取意图禁 save_draft；部门周报明确汇总才 synthesize）；"
            "草稿后可文本「定稿」或卡片确认 → finalize（无确认不定稿）；"
            "未配置凭证时可 dry-run；生产开发请分 App ID，同 App 保持单活。"
        ),
    }


def multi_bot_config_placeholder() -> dict[str, Any]:
    """admin bot-status 用：多 Bot 配置占位（尚未接线真实多实例）。"""
    return {
        "enabled": False,
        "bots": [],
        "note": "multi-bot 配置占位；当前仅单 Bot 长连接写报。",
    }


def report_assistant_deep_link() -> str:
    """
    汇报助理深链：仅返回可打开的绝对 URL（http/https）。
    供到期轻推等非对话场景；Bot 写报回复不再追加此链。
    须配置 FEISHU_REPORT_ASSISTANT_URL，例如
    https://orient-g.example/ai-interaction?view=report
    相对路径或未配置时返回空串（调用方改用 format_report_assistant_cta）。
    """
    raw = (settings.feishu_report_assistant_url or "").strip()
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    return ""


def format_report_assistant_cta() -> str:
    """
    到期轻推等场景的 CTA：绝对深链，或站内导航文案（无破损相对路径）。
    Bot 对话回复（Hermes 完成/回退/部门周报等）不要调用本函数。
    """
    link = report_assistant_deep_link()
    if link:
        return f"继续完善 / 定稿请打开 Orient-G 汇报助理：{link}"
    return _REPORT_ASSISTANT_NAV_HINT


def is_dept_weekly_synthesize_intent(text: str) -> bool:
    """部门周报是否明确要求「从成员生成/汇总/初稿」（否则先取现有稿）。"""
    raw = (text or "").strip()
    if not raw or not _DEPT_WEEKLY_INTENT.search(raw):
        return False
    return bool(_DEPT_WEEKLY_SYNTHESIZE_INTENT.search(raw))


def is_work_report_read_intent(text: str) -> bool:
    """
    读取/需要/查看…草稿/定稿/周报 = 查已有；禁止静默生成。
    明确「生成/汇总/新建/写X报」时返回 False。
    """
    raw = (text or "").strip()
    if not raw:
        return False
    if is_explicit_finalize_confirm(raw) or is_continue_edit_intent(raw):
        return False
    if is_dept_weekly_synthesize_intent(raw):
        return False
    if _DEPT_WEEKLY_SYNTHESIZE_INTENT.search(raw) and re.search(
        r"(生成|汇总|合成|新建)", raw
    ):
        return False
    if _WORK_REPORT_EXPLICIT_WRITE.search(raw):
        return False
    return bool(_WORK_REPORT_READ_INTENT.search(raw))


def is_explicit_finalize_confirm(text: str) -> bool:
    """用户明确要求定稿（短句）；卡片按钮同语义。"""
    return bool(_EXPLICIT_FINALIZE_RE.match((text or "").strip()))


def is_continue_edit_intent(text: str) -> bool:
    """用户选择继续改稿（短句）；卡片「继续修改」同语义。"""
    return bool(_CONTINUE_EDIT_RE.match((text or "").strip()))


def dept_weekly_status_preference(text: str) -> str:
    """取现有稿时的状态偏好：draft | finalized。"""
    raw = (text or "").strip()
    if _DEPT_WEEKLY_FINALIZED_PREFER.search(raw) and not _DEPT_WEEKLY_DRAFT_PREFER.search(
        raw
    ):
        return "finalized"
    return "draft"


def dedupe_feishu_summary_lines(text: str) -> str:
    """飞书摘要去重：去掉重复 bullet / 相同语义行（忽略列表前缀与空白）。"""
    raw = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    if not raw.strip():
        return ""
    seen: set[str] = set()
    out: list[str] = []
    for line in raw.split("\n"):
        stripped = line.strip()
        if not stripped:
            if out and out[-1] != "":
                out.append("")
            continue
        norm = re.sub(r"^[-*•◦]\s*", "", stripped)
        norm = re.sub(r"\s+", " ", norm).strip().casefold()
        if norm in seen:
            continue
        seen.add(norm)
        out.append(stripped)
    while out and out[-1] == "":
        out.pop()
    return "\n".join(out)


def _pick_report_by_status_preference(
    items: list[dict[str, Any]],
    *,
    prefer_status: str = "draft",
) -> dict[str, Any] | None:
    if not items:
        return None
    prefer = (prefer_status or "draft").strip().lower()
    if prefer in {"finalized", "submitted"}:
        order = ("submitted", "finalized", "draft")
    else:
        order = ("draft", "finalized", "submitted")
    by_status: dict[str, list[dict[str, Any]]] = {}
    for row in items:
        st = str(row.get("status") or "").strip() or "draft"
        by_status.setdefault(st, []).append(row)
    for st in order:
        hit = by_status.get(st)
        if hit:
            return hit[0]
    return items[0]


def find_existing_dept_weekly(
    tenant_id: str,
    username: str,
    *,
    period: str,
    prefer_status: str = "draft",
) -> dict[str, Any] | None:
    """查找本期已有 dept_weekly；prefer_status 优先，再回落同周期其他状态。"""
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    per = (period or "").strip()
    if not un or not per:
        return None
    items = list_reports(
        tid, un, report_kind="dept_weekly", period=per, limit=20
    )
    return _pick_report_by_status_preference(items, prefer_status=prefer_status)


def find_existing_work_report(
    tenant_id: str,
    username: str,
    *,
    report_kind: str,
    period: str,
    prefer_status: str = "draft",
) -> dict[str, Any] | None:
    """查找本期已有个人/部门稿（按 kind）。"""
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    kind = (report_kind or "").strip()
    per = (period or "").strip()
    if not un or not kind or not per:
        return None
    items = list_reports(tid, un, report_kind=kind, period=per, limit=20)
    return _pick_report_by_status_preference(items, prefer_status=prefer_status)


def build_work_report_hermes_context(
    *,
    report: dict[str, Any] | None,
    report_kind: str,
    period: str,
    seed_body_md: str | None = None,
    mode: str = "read",
) -> str:
    """注入 Hermes 的已有稿/种子上下文（只读或润色种子）。"""
    kind = (report_kind or "").strip() or "personal_daily"
    per = (period or "").strip() or "—"
    mode_l = (mode or "read").strip().lower()
    if seed_body_md and mode_l in {"polish", "synthesize"}:
        body = strip_hermes_meta_from_body(seed_body_md)[:6000]
        return (
            f"【系统上下文·合成种子·待润色】period={per} kind={kind}\n"
            "以下为编排器 synthesize 种子（非终稿）。请按 skill 合并去重后输出确认稿；"
            "勿编造种子未出现的事实；勿假装已定稿。\n"
            f"{body}"
        )
    if report:
        body = strip_hermes_meta_from_body(str(report.get("body_md") or ""))[:6000]
        status = str(report.get("status") or "draft").strip() or "draft"
        return (
            f"【系统上下文·已有汇报·只读】period={per} kind={kind} status={status}\n"
            "以下为已落库正文。请据此用中文摘要回复用户；"
            "禁止输出新确认稿（勿写 <!-- orientg:work_report_confirm -->）；"
            "禁止编造新进展；禁止暗示已新建/已保存草稿。"
            "仅当用户明确要求生成/汇总/新建时才可谈生成。\n"
            f"{body or '（正文为空）'}"
        )
    return (
        f"【系统上下文】本期（{per}）尚无 {kind} 草稿或定稿。\n"
        "读取意图下禁止编造正文；可询问用户是否「汇总生成」或改去写报。"
        "禁止输出确认稿、禁止暗示已落库。"
    )


def detect_bot_report_intent(text: str) -> dict[str, Any]:
    """
    从用户口述推断落库 kind。
    部门周/月报 → dept_*（权限与汇总在 process_bot_hermes_job 判定；禁止静默改个人稿）。
    """
    raw = (text or "").strip()
    if _DEPT_WEEKLY_INTENT.search(raw):
        return {
            "report_kind": "dept_weekly",
            "kind_note": None,
            "dept_requested": True,
        }
    if _DEPT_MONTHLY_INTENT.search(raw):
        return {
            "report_kind": "dept_monthly",
            "kind_note": None,
            "dept_requested": True,
        }
    if _PERSONAL_WEEKLY_INTENT.search(raw) and "日报" not in raw:
        return {
            "report_kind": "personal_weekly",
            "kind_note": None,
            "dept_requested": False,
        }
    if _PERSONAL_MONTHLY_INTENT.search(raw) and "日报" not in raw:
        return {
            "report_kind": "personal_monthly",
            "kind_note": None,
            "dept_requested": False,
        }
    return {
        "report_kind": "personal_daily",
        "kind_note": None,
        "dept_requested": False,
    }


def _period_for_kind(report_kind: str) -> str:
    from datetime import datetime
    from zoneinfo import ZoneInfo

    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    kind = (report_kind or "").strip()
    if kind in {"personal_weekly", "dept_weekly"}:
        return now.strftime("%G-W%V")
    if kind in {"personal_monthly", "dept_monthly"}:
        return now.strftime("%Y-%m")
    return now.strftime("%Y-%m-%d")


def split_feishu_text_bubbles(
    text: str,
    *,
    limit: int = _FEISHU_TEXT_SOFT_LIMIT,
) -> list[str]:
    """
    按飞书 text 软上限切多气泡；优先在换行/句号处切断。
    多段时附加「摘要过长已分段 i/n」。
    """
    raw = (text or "").strip()
    if not raw:
        return []
    lim = max(200, int(limit))
    if len(raw) <= lim:
        return [raw]

    chunks: list[str] = []
    remaining = raw
    while remaining:
        if len(remaining) <= lim:
            chunks.append(remaining)
            break
        window = remaining[:lim]
        cut = window.rfind("\n")
        if cut < lim // 3:
            cut = window.rfind("。")
        if cut < lim // 3:
            cut = window.rfind("；")
        if cut < lim // 3:
            cut = window.rfind(" ")
        if cut < lim // 3:
            cut = lim
        piece = remaining[:cut].rstrip()
        if not piece:
            piece = remaining[:lim]
            cut = lim
        chunks.append(piece)
        remaining = remaining[cut:].lstrip()

    n = len(chunks)
    if n <= 1:
        return chunks
    return [f"{c}\n（摘要过长已分段 {i}/{n}）" for i, c in enumerate(chunks, 1)]


def _ack_text() -> str:
    return "已收到，正在整理…"


def _unmapped_text() -> str:
    return "未配置飞书身份映射，无法在此写报。请联系管理员在 Orient-G 管理后台绑定 open_id。"


def _group_write_disabled_text() -> str:
    """C9：群默认可写权威本项不做；深度写报请私聊。"""
    return (
        "群聊暂不落库权威正文（预留 chat 字段 ≠ 可写）。"
        "请私聊本机器人写报，或打开 Orient-G「AI内网 → 汇报助理」。"
    )


def is_group_chat(chat_type: str | None) -> bool:
    """飞书 chat_type：group / topic_group 等视为群；缺省或 p2p 视为私聊。"""
    ct = (chat_type or "").strip().lower()
    if not ct or ct in {"p2p", "private", "dm"}:
        return False
    return ct in {"group", "topic_group", "super_group"} or "group" in ct


def _bot_hermes_timeout_s() -> int:
    raw = getattr(settings, "feishu_bot_hermes_timeout_s", None)
    try:
        n = int(raw) if raw is not None else _DEFAULT_HERMES_TIMEOUT_S
    except (TypeError, ValueError):
        n = _DEFAULT_HERMES_TIMEOUT_S
    return max(15, min(n, 300))


def _preview_from_hermes(hermes_reply: str) -> str:
    """摘要预览：优先本期进展全文（再拼短风险/跨期）；不再硬切 280 中途截断。"""
    preview_src = hermes_reply or ""
    body = try_parse_hermes_confirm_body(preview_src)
    if body:
        progress = (_extract_section(body, "progress") or "").strip()
        risk = (_extract_section(body, "risk") or "").strip()
        cross = (_extract_section(body, "cross") or "").strip()
        parts: list[str] = []
        if progress:
            parts.append(progress)
        if risk and risk not in {"无", "—", "-"}:
            parts.append(f"风险：{risk}")
        if cross:
            parts.append(f"跨期：{cross}")
        return "\n".join(parts).strip() or body.strip()
    return _CONFIRM_MARKER_RE.sub("", preview_src).strip()


def strip_hermes_meta_from_body(md: str) -> str:
    """
    落库前剥离 Hermes 自检/说明/定稿 coaching 等 meta footer；保留 canonical 分节。
    覆盖用户复现脚注：自检：… / 说明：该草稿已存在…report_id… / 我不会自动定稿… / 页面汇报助理 coaching。
    """
    raw = (md or "").strip()
    if not raw:
        return ""
    # 先整行剥；再对残留行内夹带做二次清理
    cleaned = _HERMES_META_LINE_RE.sub("", raw)
    lines_out: list[str] = []
    for line in cleaned.splitlines():
        t = line.strip()
        if not t:
            lines_out.append("")
            continue
        if (
            t.startswith("自检：")
            or t.startswith("自检:")
            or t.startswith("待补量化")
            or t.startswith("待补充")
            or (t.startswith("待补") and not t.startswith("待补录") and "（待补录）" not in t)
            or "不影响定稿" in t
            or "可后续补充" in t
            or re.search(r"缺量化[，,]?请补数", t)
            or "该草稿已存在" in t
            or "我不会自动定稿" in t
            or t.startswith("同周期已定稿")
            or ("仍为草稿" in t and "定稿" in t)
            or re.search(r"report_id\s*[:：]\s*wr_", t, re.I)
            or re.search(r"定稿请在页面.*汇报助理", t)
            or re.search(r"如需定稿请在页面.*汇报助理", t)
            or "口述给我即可补充" in t
            or "如需补充其他成员贡献" in t
        ):
            continue
        lines_out.append(line.rstrip())
    text = "\n".join(lines_out)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text


def try_parse_hermes_confirm_body(hermes_reply: str) -> str | None:
    """
    若 Hermes 回复含可解析的确认稿分节，返回 canonical body_md；否则 None。
    不要求必须有 HTML 注释标记；至少「本期进展」非空且非纯占位。
    """
    raw = strip_hermes_meta_from_body(hermes_reply or "")
    if not raw:
        return None
    has_marker = bool(_CONFIRM_MARKER_RE.search(raw))
    has_progress_hdr = bool(re.search(r"##\s*本期进展", raw))
    if not has_marker and not has_progress_hdr:
        return None

    cleaned = _CONFIRM_MARKER_RE.sub("", raw).strip()
    cleaned = strip_hermes_meta_from_body(cleaned)
    progress = _extract_section(cleaned, "progress")
    risk = _extract_section(cleaned, "risk")
    cross = strip_hermes_meta_from_body(_extract_section(cleaned, "cross") or "")
    note = strip_hermes_meta_from_body(_extract_section(cleaned, "note") or "")
    asks = strip_hermes_meta_from_body(_extract_section(cleaned, "asks") or "")

    prog = strip_hermes_meta_from_body(progress or "").strip()
    if not prog or prog in {"（待补录）", "待补录", "-", "—"}:
        return None

    composed = compose_canonical_body_md(
        progress=prog,
        risk=(risk or "").strip() or "无",
        cross=(cross or "").strip() or "下期重点：待补录",
        notes=(note or "").strip() or "来源：飞书机器人 × Hermes",
        asks=(asks or "").strip(),
        include_asks_section=bool((asks or "").strip()),
    )
    return strip_hermes_meta_from_body(composed)


def format_hermes_complete_reply(
    *,
    hermes_reply: str,
    card: dict[str, Any] | None,
    draft_saved: bool,
    kind_note: str | None = None,
) -> str:
    """
    异步完成后的飞书文本：AI 草稿摘要；不贴超长全文、不暴露草稿 id、不附助理深链。
    过长时由 split_feishu_text_bubbles / 发送层分段。
    """
    preview = _preview_from_hermes(hermes_reply)
    lines = [
        "整理完成（AI 草稿摘要，非正式定稿）：",
        preview or "（可在 Orient-G「AI内网 → 汇报助理」继续）",
    ]
    if kind_note:
        lines.append(str(kind_note).strip())
    if draft_saved:
        lines.append("已保存草稿（未定稿）。")
        lines.append(_FINALIZE_HINT)
    if card:
        fu = str(card.get("feishu_url") or "").strip()
        if fu:
            lines.append(f"打开飞书文档：{fu}")
        # report_id 仅日志；不对用户展示 wr_…
    return "\n".join(lines)


def build_confirm_interactive_card(
    *,
    preview: str,
    report_id: str,
    open_id: str,
    chat_id: str | None = None,
    report_kind: str | None = None,
    period: str | None = None,
) -> dict[str, Any]:
    """飞书互动卡片：摘要 + 确认定稿 / 继续修改。value 供 card.action.trigger。"""
    summary = (preview or "").strip() or "（草稿已保存，请确认）"
    if len(summary) > 1200:
        summary = summary[:1190] + "…"
    kind = (report_kind or "").strip()
    per = (period or "").strip()
    subtitle_bits = [x for x in (kind, per) if x]
    header_title = "汇报草稿确认"
    if subtitle_bits:
        header_title = f"汇报草稿确认（{' · '.join(subtitle_bits)}）"
    base_value = {
        "orientg": "work_report_confirm",
        "report_id": (report_id or "").strip(),
        "open_id": (open_id or "").strip(),
        "chat_id": (chat_id or "").strip() or "",
    }
    return {
        "config": {"wide_screen_mode": True},
        "header": {
            "template": "blue",
            "title": {"tag": "plain_text", "content": header_title[:40]},
        },
        "elements": [
            {
                "tag": "div",
                "text": {
                    "tag": "lark_md",
                    "content": f"**草稿摘要（未定稿）**\n{summary}",
                },
            },
            {
                "tag": "action",
                "actions": [
                    {
                        "tag": "button",
                        "type": "primary",
                        "text": {"tag": "plain_text", "content": "确认定稿"},
                        "value": {**base_value, "action": "finalize"},
                    },
                    {
                        "tag": "button",
                        "type": "default",
                        "text": {"tag": "plain_text", "content": "继续修改"},
                        "value": {**base_value, "action": "continue_edit"},
                    },
                ],
            },
            {
                "tag": "note",
                "elements": [
                    {
                        "tag": "plain_text",
                        "content": "也可直接回复「定稿」或「继续修改」。无确认不会自动定稿。",
                    }
                ],
            },
        ],
    }


def format_finalize_success_reply(*, card: dict[str, Any] | None) -> str:
    lines = ["已定稿。"]
    if card:
        fu = str(card.get("feishu_url") or "").strip()
        if fu:
            lines.append(f"飞书文档：{fu}")
        title = str(card.get("title") or "").strip()
        if title:
            lines.append(f"标题：{title}")
    lines.append("亦可在 Orient-G「AI内网 → 汇报助理 / 我的汇报」查看。")
    return "\n".join(lines)


def format_finalize_error_reply(*, error: str) -> str:
    msg = (error or "").strip() or "定稿失败"
    return (
        f"定稿未成功：{msg[:200]}\n"
        "草稿仍保留。可补充后再次回复「定稿」，或打开汇报助理处理。"
    )


def format_hermes_fallback_reply(*, error: str | None = None) -> str:
    lines = [
        "整理未完成，请稍后重试，或自行打开 Orient-G「AI内网 → 汇报助理」继续写报。",
    ]
    if error:
        # 不对用户暴露内部堆栈；仅极短提示
        hint = str(error).strip()[:80]
        if hint and "timeout" in hint.lower():
            lines.insert(1, "（响应超时）")
    return "\n".join(lines)


def format_hermes_read_reply(
    *,
    hermes_reply: str,
    card: dict[str, Any] | None = None,
    fallback_preview: str | None = None,
) -> str:
    """读取意图飞书文案：摘要已有稿；不说「已保存草稿」、不贴 wr_。"""
    preview = dedupe_feishu_summary_lines(_preview_from_hermes(hermes_reply or ""))
    if not preview:
        preview = dedupe_feishu_summary_lines((fallback_preview or "").strip())
    lines = [
        "已按现有汇报整理摘要（未新建、未定稿）：",
        preview or "（本期未找到可展示正文）",
    ]
    if card:
        fu = str(card.get("feishu_url") or "").strip()
        if fu:
            lines.append(f"打开飞书文档：{fu}")
    return "\n".join(lines)


def _mint_user_token(username: str) -> str:
    return jwt.encode({"sub": (username or "").strip()}, settings.auth_secret, algorithm=_JWT_ALG)


def _bot_system_prompt(*, read_only: bool = False) -> str:
    base = (
        "你是 Orient-G 财务汇报助理（飞书第二入口），与页面「汇报助理」同源："
        f"技能 {WORK_REPORT_SKILL_ID}。"
        "禁止自动定稿；回复尽量精炼，适合飞书气泡（勿贴超长全文）。"
        "勿对用户暴露 wr_ report_id；勿假装已是部门正式周报。"
    )
    if read_only:
        return (
            base
            + "【硬·读取≠生成】本次为读取/查看已有稿："
            "只基于【系统上下文】中的已有正文摘要回复；"
            "禁止输出确认稿标记 <!-- orientg:work_report_confirm -->；"
            "禁止编造新进展；禁止暗示已新建或已保存草稿；"
            "若上下文标明尚无稿件，如实说明并可询问是否汇总生成（勿自行生成）。"
        )
    return (
        base
        + "请整理用户口述：追问缺项、分节润色、质量自检。"
        "若信息齐备：输出确认 Markdown（推荐首行 "
        "<!-- orientg:work_report_confirm -->，含 ## 本期进展 / ## 问题与风险 / ## 跨期/待办）。"
        "若缺项：用中文简短编号追问，勿编造事实。"
        "读取/要草稿 ≠ 生成：未获用户明确「生成/汇总/新建」时勿虚构新部门/个人周报。"
    )


def run_scoped_work_report_hermes(
    *,
    tenant_id: str,
    username: str,
    text: str,
    timeout_s: int | None = None,
    extra_context: str | None = None,
    read_only: bool = False,
    history: list[dict[str, str]] | None = None,
    hermes_session_id: str | None = None,
    chat_id: str | None = None,
) -> dict[str, Any]:
    """
    以映射用户身份调用与汇报助理相同的 scoped Hermes（非流式）。
    不在 WS Gateway 进程调用；由 backend 事件路径异步调度。
    extra_context：已有稿/合成种子；read_only：禁止确认稿/生成话术。
    history：私聊多轮（user/assistant），不含本轮 user_text。
    """
    from backend.services.hermes_client import (
        HermesClientError,
        HermesDisabledError,
        run_agent_chat,
    )

    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    user_text = (text or "").strip()
    if not un or not user_text:
        raise ValueError("username_and_text_required")

    scope = resolve_work_report_agent_scope(
        tenant_id=tid,
        username=un,
        user_text=user_text,
    )
    messages: list[dict[str, str]] = [
        {"role": "system", "content": _bot_system_prompt(read_only=read_only)},
    ]
    ctx = (extra_context or "").strip()
    if ctx:
        messages.append({"role": "system", "content": ctx})
    for turn in history or []:
        role = str(turn.get("role") or "").strip().lower()
        content = str(turn.get("content") or "").strip()
        if role in {"user", "assistant"} and content:
            messages.append({"role": role, "content": content[:4000]})
    messages.append({"role": "user", "content": user_text})
    token = _mint_user_token(un)
    limit = timeout_s if timeout_s is not None else _bot_hermes_timeout_s()
    cid = (chat_id or "").strip() or "p2p"
    og_sid = f"feishu_bot:{tid}:{un}:{cid}"

    def _call() -> dict[str, Any]:
        return run_agent_chat(
            messages=messages,
            username=un,
            user_token=token,
            kb_scope=scope.kb_scope,
            allow_kb_write=False,
            hermes_session_id=(hermes_session_id or None),
            orientg_chat_session_id=og_sid,
            attached_doc_ids=[],
            orientg_route="standard",
            enabled_skills=list(scope.enabled_skills),
        )

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            fut = pool.submit(_call)
            result = fut.result(timeout=limit)
    except FuturesTimeout as e:
        raise TimeoutError(f"hermes timeout after {limit}s") from e
    except HermesDisabledError:
        raise
    except HermesClientError:
        raise

    reply = str((result or {}).get("reply") or "").strip()
    return {
        "ok": True,
        "reply": reply,
        "hermes_session_id": (result or {}).get("hermes_session_id"),
        "tool_calls": (result or {}).get("tool_calls") or [],
        "read_only": bool(read_only),
    }


def _maybe_send_feishu_reply(
    *,
    open_id: str,
    reply: str,
    message_id: str | None,
    dry_run: bool,
) -> dict[str, Any] | None:
    """
    把 reply 真正发回飞书 IM；超长自动多气泡。
    dry_run / 未启用 websocket / 未配 Bot 凭证时跳过（仍返回 JSON 给 Gateway 日志）。
    说明：带 reply_to_message_id 时飞书 UI 会引用原消息，看起来像「复述」用户原文，
    属客户端引用样式，并非我们把用户话再贴一遍。
    """
    text = (reply or "").strip()
    oid = (open_id or "").strip()
    if not text or not oid:
        return None
    bubbles = split_feishu_text_bubbles(text)
    if dry_run or connection_mode() != "websocket" or not settings.feishu_bot_configured:
        return {
            "ok": True,
            "skipped": True,
            "reason": "dry_run_or_disabled",
            "bubbles": len(bubbles),
        }
    try:
        from backend.services.feishu_due_push import send_feishu_text

        results: list[dict[str, Any]] = []
        for i, bubble in enumerate(bubbles):
            # 仅首泡走 reply（线程感）；后续直发，减轻层层引用
            mid = message_id if i == 0 else None
            try:
                results.append(
                    send_feishu_text(
                        oid,
                        bubble,
                        dry_run=False,
                        reply_to_message_id=mid,
                    )
                )
            except Exception:
                if (mid or "").strip():
                    logger.warning(
                        "feishu reply-by-id failed, fallback send open_id=%s…",
                        oid[:8],
                        exc_info=True,
                    )
                    results.append(
                        send_feishu_text(
                            oid, bubble, dry_run=False, reply_to_message_id=None
                        )
                    )
                else:
                    raise
        last = results[-1] if results else {"ok": True}
        return {**last, "bubbles": len(bubbles), "parts": results}
    except Exception as e:
        logger.exception("feishu bot outbound reply failed open_id=%s…", oid[:8])
        return {"ok": False, "error": str(e)[:200]}


def _maybe_send_feishu_interactive(
    *,
    open_id: str,
    card: dict[str, Any],
    message_id: str | None,
    dry_run: bool,
) -> dict[str, Any] | None:
    """发送确认互动卡片；失败仅记日志（文本定稿路径仍可用）。"""
    oid = (open_id or "").strip()
    if not oid or not card:
        return None
    if dry_run or connection_mode() != "websocket" or not settings.feishu_bot_configured:
        return {"ok": True, "skipped": True, "reason": "dry_run_or_disabled", "msg_type": "interactive"}
    try:
        from backend.services.feishu_due_push import send_feishu_interactive

        try:
            return send_feishu_interactive(
                oid,
                card,
                dry_run=False,
                reply_to_message_id=message_id,
            )
        except Exception:
            if (message_id or "").strip():
                logger.warning(
                    "feishu interactive reply-by-id failed, fallback send open_id=%s…",
                    oid[:8],
                    exc_info=True,
                )
                return send_feishu_interactive(
                    oid, card, dry_run=False, reply_to_message_id=None
                )
            raise
    except Exception as e:
        logger.exception("feishu bot interactive send failed open_id=%s…", oid[:8])
        return {"ok": False, "error": str(e)[:200]}


def finalize_bot_draft(
    tenant_id: str,
    *,
    open_id: str,
    username: str,
    report_id: str,
    chat_id: str | None = None,
    message_id: str | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """
    显式确认后调用编排器 finalize（ACL=映射用户）。
    无确认不得调用；失败保持 confirm_pending。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    oid = (open_id or "").strip()
    rid = (report_id or "").strip()
    sess = get_or_create_session(tid, open_id=oid, username=un, chat_id=chat_id)

    if dry_run or connection_mode() == "disabled":
        reply = "（dry-run / 连接未启用，未真正定稿）"
        return {
            "ok": True,
            "code": "dry_run_finalize",
            "reply": reply,
            "username": un,
            "finalize": False,
            "report_id": rid,
            "feishu_reply": _maybe_send_feishu_reply(
                open_id=oid, reply=reply, message_id=message_id, dry_run=True
            ),
            "bot_id": BOT_ID,
        }

    try:
        row = finalize(tid, un, rid)
        card = public_card(row)
        mark_finalized(sess)
        sess.append_turn("user", "定稿")
        sess.append_turn("assistant", "已定稿")
        save_session(sess)
        feishu_text = format_finalize_success_reply(card=card)
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=False
        )
        logger.info(
            "feishu bot finalized report_id=%s user=%s",
            rid,
            un,
        )
        return {
            "ok": True,
            "code": "finalized",
            "reply": feishu_text,
            "username": un,
            "finalize": True,
            "draft_saved": False,
            "report": {
                "report_id": row.get("report_id") or rid,
                "status": row.get("status") or "finalized",
                "report_kind": row.get("report_kind"),
                "period": row.get("period"),
            },
            "card": card,
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
            "session": sess.to_public(),
        }
    except WorkReportError as e:
        detail = str(getattr(e, "message", None) or e)[:200]
        code = str(getattr(e, "code", None) or "finalize_failed")
        feishu_text = format_finalize_error_reply(error=detail)
        # 保持待确认，便于用户补全后再定稿
        if sess.state != "finalized":
            sess.state = "confirm_pending"
            if rid:
                sess.draft_report_id = rid
            save_session(sess)
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=False
        )
        logger.warning("feishu bot finalize failed code=%s detail=%s", code, detail)
        return {
            "ok": False,
            "code": code,
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "error": detail,
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
            "session": sess.to_public(),
        }
    except Exception as e:
        logger.exception("feishu bot finalize unexpected")
        feishu_text = format_finalize_error_reply(error=str(e)[:120])
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=False
        )
        return {
            "ok": False,
            "code": "finalize_failed",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "error": str(e)[:200],
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }


def handle_card_action(
    tenant_id: str,
    *,
    open_id: str,
    action: str,
    report_id: str | None = None,
    chat_id: str | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """
    飞书卡片按钮回调（Gateway 同步转发）。
    action=finalize → finalize_bot_draft；continue_edit → 回 collecting。
    返回 toast / card 片段供 WS 回调响应。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    oid = (open_id or "").strip()
    act = (action or "").strip().lower()
    rid = (report_id or "").strip()
    username = get_username_by_open_id(tid, oid) if oid else None

    def _toast(ok: bool, content: str) -> dict[str, Any]:
        return {
            "toast": {
                "type": "success" if ok else "error",
                "content": content[:100],
            }
        }

    if not username:
        return {
            "ok": False,
            "code": "unmapped",
            "reply": _unmapped_text(),
            **_toast(False, "未配置身份映射"),
        }

    sess = get_or_create_session(tid, open_id=oid, username=username, chat_id=chat_id)

    if act in {"continue_edit", "continue", "edit"}:
        mark_collecting(sess)
        reply = "好的，请继续补充或修改内容（仍不会自动定稿）。"
        _maybe_send_feishu_reply(
            open_id=oid, reply=reply, message_id=None, dry_run=dry_run
        )
        return {
            "ok": True,
            "code": "continue_edit",
            "reply": reply,
            "username": username,
            "finalize": False,
            "session": sess.to_public(),
            **_toast(True, "请继续修改"),
            "bot_id": BOT_ID,
        }

    if act in {"finalize", "confirm", "confirm_finalize"}:
        use_rid = rid or (sess.draft_report_id or "")
        if not use_rid:
            return {
                "ok": False,
                "code": "no_draft",
                "reply": "当前没有待定稿草稿。",
                "username": username,
                "finalize": False,
                **_toast(False, "无待定稿草稿"),
                "bot_id": BOT_ID,
            }
        out = finalize_bot_draft(
            tid,
            open_id=oid,
            username=username,
            report_id=use_rid,
            chat_id=chat_id,
            message_id=None,
            dry_run=dry_run,
        )
        toast_ok = bool(out.get("ok") and out.get("finalize"))
        toast_msg = "已定稿" if toast_ok else str(out.get("reply") or "定稿失败")[:80]
        return {**out, **_toast(toast_ok, toast_msg)}

    return {
        "ok": False,
        "code": "unknown_action",
        "reply": f"未知卡片操作：{act or '—'}",
        "username": username,
        "finalize": False,
        **_toast(False, "未知操作"),
        "bot_id": BOT_ID,
    }


def _default_schedule_async(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> None:
    t = threading.Thread(
        target=fn,
        args=args,
        kwargs=kwargs,
        daemon=True,
        name="feishu-bot-hermes",
    )
    t.start()


def _dept_forbidden_reply() -> str:
    return "部门周报仅可由本部门负责人或管理层汇总生成；你当前账号无汇总权限。"


def _dept_monthly_unsupported_reply(*, is_lead: bool) -> str:
    if is_lead:
        return (
            "部门月报请自行打开 Orient-G「AI内网 → 汇报助理」由负责人汇总"
            "（Bot 暂不自动生成部门月报）。"
        )
    return _dept_forbidden_reply().replace("部门周报", "部门月报")


def _preview_from_body_md(body_md: str) -> str:
    body = strip_hermes_meta_from_body(body_md or "")
    progress = (_extract_section(body, "progress") or "").strip()
    risk = (_extract_section(body, "risk") or "").strip()
    cross = (_extract_section(body, "cross") or "").strip()
    parts: list[str] = []
    if progress:
        parts.append(progress)
    if risk and risk not in {"无", "—", "-"}:
        parts.append(f"风险：{risk}")
    if cross:
        parts.append(f"跨期：{cross}")
    preview = "\n".join(parts).strip() or body.strip()
    return dedupe_feishu_summary_lines(preview)


def _format_dept_weekly_existing_reply(
    *,
    report: dict[str, Any],
    card: dict[str, Any] | None,
) -> str:
    status = str(report.get("status") or "draft").strip() or "draft"
    if status == "submitted":
        kind_label = "已提交部门周报摘要"
    elif status == "finalized":
        kind_label = "已定稿部门周报摘要"
    else:
        kind_label = "已有部门周报草稿摘要"
    preview = _preview_from_body_md(str(report.get("body_md") or ""))
    lines = [
        f"已找到本期{kind_label}（未重新汇总）：",
        preview or "（正文为空，可在 Orient-G「AI内网 → 汇报助理」继续）",
    ]
    if card:
        fu = str(card.get("feishu_url") or "").strip()
        if fu:
            lines.append(f"打开飞书文档：{fu}")
    return "\n".join(lines)


def _format_dept_weekly_offer_synthesize_reply() -> str:
    return "本期尚无部门周报草稿，是否根据成员已定稿汇总生成？回复「汇总生成部门周报」即可。"


def _format_dept_weekly_complete_reply(
    *,
    synth: dict[str, Any],
    card: dict[str, Any] | None,
    draft_saved: bool,
) -> str:
    body = strip_hermes_meta_from_body(
        str((synth.get("report") or {}).get("body_md") or synth.get("seed_body_md") or "")
    )
    preview = _preview_from_body_md(body)
    msg = str(synth.get("message") or "").strip()
    lines = [
        "整理完成（部门周报初稿摘要，非正式定稿）：",
        preview or "（可在 Orient-G「AI内网 → 汇报助理」继续）",
    ]
    if msg:
        lines.append(msg)
    else:
        lines.append("已按部门周报初稿汇总（未定稿）。")
    if draft_saved:
        lines.append("已保存草稿（未定稿）。")
    if card:
        fu = str(card.get("feishu_url") or "").strip()
        if fu:
            lines.append(f"打开飞书文档：{fu}")
    return "\n".join(lines)


def _process_dept_weekly_job(
    tid: str,
    *,
    open_id: str,
    username: str,
    intent: dict[str, Any],
    message_id: str | None,
    dry_run: bool,
    user_text: str = "",
) -> dict[str, Any]:
    """
    负责人部门周报（与汇报助理同源 scoped Hermes）：
    1) 已有稿 → Hermes 只读摘要（注入正文；禁止 save_draft / synthesize）
    2) 无现有 + 明确生成/汇总 → synthesize 种子 → Hermes 润色 → 回写草稿
    3) 无现有 + 读取/需要 → Hermes 只读追问是否汇总（禁止静默生成）
    非负责人：明确拒绝（薄守卫，不跑 Hermes）。
    """
    un = (username or "").strip()
    oid = (open_id or "").strip()
    raw_text = (user_text or "").strip()
    user = get_user(un) or {}
    dept = str(user.get("department") or "").strip()
    period = _period_for_kind("dept_weekly")
    want_synthesize = is_dept_weekly_synthesize_intent(raw_text)
    prefer_status = dept_weekly_status_preference(raw_text)

    if not dept or not _can_aggregate_dept(un, dept):
        feishu_text = _dept_forbidden_reply()
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
        )
        return {
            "ok": False,
            "code": "dept_forbidden",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": False,
            "report": None,
            "intent": intent,
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }

    if dry_run or connection_mode() == "disabled":
        feishu_text = (
            "（dry-run）将先查本期部门周报；无现有且明确汇总/生成时才 synthesize + Hermes。"
        )
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
        )
        return {
            "ok": True,
            "code": "dry_run",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": False,
            "intent": intent,
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }

    existing = find_existing_dept_weekly(
        tid, un, period=period, prefer_status=prefer_status
    )

    # 已有稿：优先只读（含「生成」措辞也不再合成第二份）
    if existing:
        card = public_card(existing)
        ctx = build_work_report_hermes_context(
            report=existing,
            report_kind="dept_weekly",
            period=period,
            mode="read",
        )
        existing_preview = _preview_from_body_md(str(existing.get("body_md") or ""))
        try:
            hermes_out = run_scoped_work_report_hermes(
                tenant_id=tid,
                username=un,
                text=raw_text,
                extra_context=ctx,
                read_only=True,
            )
            reply_text = str(hermes_out.get("reply") or "").strip()
            feishu_text = format_hermes_read_reply(
                hermes_reply=reply_text,
                card=card,
                fallback_preview=existing_preview,
            )
            # 模型未带回正文要点时，回退确定性摘要（保证飞书可见已有进展）
            first_line = (existing_preview.split("\n")[0] if existing_preview else "").strip()
            if first_line and first_line not in feishu_text:
                feishu_text = _format_dept_weekly_existing_reply(
                    report=existing, card=card
                )
        except Exception:
            logger.exception("feishu bot dept_weekly hermes read failed; fallback body")
            feishu_text = _format_dept_weekly_existing_reply(
                report=existing, card=card
            )
            hermes_out = {}
        feishu_text = dedupe_feishu_summary_lines(feishu_text)
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
        )
        logger.info(
            "feishu bot dept_weekly hermes-read existing report_id=%s status=%s user=%s",
            existing.get("report_id"),
            existing.get("status"),
            un,
        )
        return {
            "ok": True,
            "code": "existing_fetched",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": False,
            "report": {
                "report_id": existing.get("report_id"),
                "status": existing.get("status") or "draft",
                "report_kind": "dept_weekly",
                "period": period,
            },
            "card": card,
            "intent": intent,
            "hermes_session_id": (hermes_out or {}).get("hermes_session_id"),
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }

    if not want_synthesize:
        ctx = build_work_report_hermes_context(
            report=None,
            report_kind="dept_weekly",
            period=period,
            mode="read",
        )
        try:
            hermes_out = run_scoped_work_report_hermes(
                tenant_id=tid,
                username=un,
                text=raw_text,
                extra_context=ctx,
                read_only=True,
            )
            reply_text = str(hermes_out.get("reply") or "").strip()
            feishu_text = reply_text or _format_dept_weekly_offer_synthesize_reply()
            if "汇总" not in feishu_text and "生成" not in feishu_text:
                feishu_text = _format_dept_weekly_offer_synthesize_reply()
        except Exception:
            logger.exception("feishu bot dept_weekly hermes offer failed")
            feishu_text = _format_dept_weekly_offer_synthesize_reply()
            hermes_out = {}
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
        )
        return {
            "ok": True,
            "code": "offer_synthesize",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": False,
            "report": None,
            "intent": intent,
            "hermes_session_id": (hermes_out or {}).get("hermes_session_id"),
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }

    try:
        synth = synthesize_dept_weekly_from_members(
            tid, un, period=period, department_id=dept
        )
    except WorkReportError as e:
        if e.code == "forbidden":
            feishu_text = _dept_forbidden_reply()
            code = "dept_forbidden"
            ok = False
        else:
            feishu_text = format_hermes_fallback_reply(error=e.message)
            code = "hermes_fallback"
            ok = False
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
        )
        return {
            "ok": ok,
            "code": code,
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": False,
            "error": e.message[:200],
            "intent": intent,
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }

    row = synth.get("report") or {}
    seed_body = strip_hermes_meta_from_body(
        str(row.get("body_md") or synth.get("seed_body_md") or "")
    )
    ctx = build_work_report_hermes_context(
        report=None,
        report_kind="dept_weekly",
        period=period,
        seed_body_md=seed_body or str(synth.get("seed_body_md") or ""),
        mode="polish",
    )
    hermes_out: dict[str, Any] = {}
    try:
        hermes_out = run_scoped_work_report_hermes(
            tenant_id=tid,
            username=un,
            text=raw_text,
            extra_context=ctx,
            read_only=False,
        )
        polished = try_parse_hermes_confirm_body(
            str(hermes_out.get("reply") or "")
        )
        if polished:
            body = strip_hermes_meta_from_body(polished)
            try:
                row = save_draft(
                    tid,
                    un,
                    report_kind="dept_weekly",
                    period=period,
                    title=str(row.get("title") or f"部门周报 {period}"),
                    body_md=body,
                    department_id=dept,
                    report_id=str(row.get("report_id") or "") or None,
                )
                synth = {**synth, "report": row, "card": public_card(row)}
            except Exception:
                logger.exception("feishu bot dept_weekly polish save failed")
        else:
            body = strip_hermes_meta_from_body(str(row.get("body_md") or ""))
            if body and body != str(row.get("body_md") or "").strip():
                try:
                    row = save_draft(
                        tid,
                        un,
                        report_kind="dept_weekly",
                        period=period,
                        title=str(row.get("title") or f"部门周报 {period}"),
                        body_md=body,
                        department_id=dept,
                        report_id=str(row.get("report_id") or "") or None,
                    )
                    synth = {**synth, "report": row, "card": public_card(row)}
                except Exception:
                    logger.exception(
                        "feishu bot dept_weekly re-save after strip failed"
                    )
    except Exception:
        logger.exception(
            "feishu bot dept_weekly hermes polish failed; keep synthesize seed"
        )
        body = strip_hermes_meta_from_body(str(row.get("body_md") or ""))
        if body and body != str(row.get("body_md") or "").strip():
            try:
                row = save_draft(
                    tid,
                    un,
                    report_kind="dept_weekly",
                    period=period,
                    title=str(row.get("title") or f"部门周报 {period}"),
                    body_md=body,
                    department_id=dept,
                    report_id=str(row.get("report_id") or "") or None,
                )
                synth = {**synth, "report": row, "card": public_card(row)}
            except Exception:
                logger.exception("feishu bot dept_weekly re-save after strip failed")

    card = synth.get("card") or (public_card(row) if row else None)
    report_meta = {
        "report_id": row.get("report_id"),
        "status": row.get("status") or "draft",
        "report_kind": "dept_weekly",
        "period": period,
    }
    hermes_reply_for_fmt = str((hermes_out or {}).get("reply") or "") or str(
        row.get("body_md") or ""
    )
    feishu_text = _format_dept_weekly_complete_reply(
        synth={**synth, "report": {**row, "body_md": hermes_reply_for_fmt}},
        card=card,
        draft_saved=True,
    )
    # 确保种子要点进入摘要（去重）
    if "部门汇总" not in feishu_text and seed_body:
        feishu_text = _format_dept_weekly_complete_reply(
            synth=synth, card=card, draft_saved=True
        )
    feishu_reply = _maybe_send_feishu_reply(
        open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
    )
    logger.info(
        "feishu bot dept_weekly synthesized+hermes report_id=%s user=%s",
        row.get("report_id"),
        un,
    )
    return {
        "ok": True,
        "code": "draft_saved",
        "reply": feishu_text,
        "username": un,
        "finalize": False,
        "draft_saved": True,
        "report": report_meta,
        "card": card,
        "intent": intent,
        "hermes_session_id": (hermes_out or {}).get("hermes_session_id"),
        "feishu_reply": feishu_reply,
        "bot_id": BOT_ID,
        "source_count": synth.get("source_count"),
        "empty": synth.get("empty"),
    }


def process_bot_hermes_job(
    tenant_id: str,
    *,
    open_id: str,
    username: str,
    text: str,
    message_id: str | None = None,
    dry_run: bool = False,
    chat_id: str | None = None,
) -> dict[str, Any]:
    """
    异步任务（与汇报助理同源 scoped Hermes）：
    - 部门周报：薄守卫（非负责人拒绝）+ Hermes；已有稿只读；明确汇总才 synthesize。
    - 个人日/周/月：Hermes；读取意图注入已有稿且**禁止** save_draft；写报才落草稿。
    - C11：绑定私聊会话 history；可解析确认稿 → save_draft + confirm_pending（**仍不定稿**）。
    **无用户确认不 finalize**；失败只回退文案（不附助理深链）。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    un = (username or "").strip()
    oid = (open_id or "").strip()
    raw = (text or "").strip()
    cid = (chat_id or "").strip() or None
    sess = get_or_create_session(tid, open_id=oid, username=un, chat_id=cid)
    prior_history = list(sess.history)

    intent = detect_bot_report_intent(raw)
    report_kind = str(intent.get("report_kind") or sess.report_kind or "personal_daily")
    kind_note = intent.get("kind_note")
    period = _period_for_kind(report_kind)
    if sess.report_kind and not intent.get("dept_requested") and not _WRITE_INTENT.search(raw):
        # 多轮续写：沿用会话 kind/period（除非本轮显式换 kind）
        if sess.period and report_kind == (sess.report_kind or ""):
            period = sess.period
        elif sess.report_kind and report_kind == "personal_daily" and "日报" not in raw:
            report_kind = sess.report_kind
            period = sess.period or _period_for_kind(report_kind)

    if report_kind == "dept_weekly":
        return _process_dept_weekly_job(
            tid,
            open_id=oid,
            username=un,
            intent=intent,
            message_id=message_id,
            dry_run=dry_run,
            user_text=raw,
        )

    if report_kind == "dept_monthly":
        user = get_user(un) or {}
        dept = str(user.get("department") or "").strip()
        is_lead = bool(dept and _can_aggregate_dept(un, dept))
        feishu_text = _dept_monthly_unsupported_reply(is_lead=is_lead)
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid, reply=feishu_text, message_id=message_id, dry_run=dry_run
        )
        return {
            "ok": False if not is_lead else True,
            "code": "dept_forbidden" if not is_lead else "dept_monthly_unsupported",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": False,
            "intent": intent,
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }

    read_only = is_work_report_read_intent(raw)
    prefer_status = dept_weekly_status_preference(raw)
    # 多轮：优先会话 draft，再查同周期已有稿
    existing = None
    if sess.draft_report_id and not read_only:
        from backend.services.work_report_orchestrator import get_report

        existing = get_report(tid, sess.draft_report_id)
        if existing and str(existing.get("owner_username") or "") != un:
            existing = None
    if existing is None:
        existing = find_existing_work_report(
            tid,
            un,
            report_kind=report_kind,
            period=period,
            prefer_status=prefer_status,
        )
    extra_ctx = build_work_report_hermes_context(
        report=existing,
        report_kind=report_kind,
        period=period,
        mode="read" if read_only else "write",
    )

    try:
        hermes_out = run_scoped_work_report_hermes(
            tenant_id=tid,
            username=un,
            text=raw,
            extra_context=extra_ctx,
            read_only=read_only,
            history=prior_history,
            hermes_session_id=sess.hermes_session_id,
            chat_id=cid,
        )
        reply_text = str(hermes_out.get("reply") or "").strip()
        if hermes_out.get("hermes_session_id"):
            sess.hermes_session_id = str(hermes_out.get("hermes_session_id"))
        body = try_parse_hermes_confirm_body(reply_text)
        if body:
            body = strip_hermes_meta_from_body(body)
        card: dict[str, Any] | None = (
            public_card(existing) if existing else None
        )
        report_meta: dict[str, Any] | None = None
        draft_saved = False
        code = "hermes_read" if read_only else "hermes_done"
        interactive_sent: dict[str, Any] | None = None

        # 代码侧守卫：读取意图即使模型吐确认稿也禁止 save_draft
        if (
            body
            and not read_only
            and not dry_run
            and connection_mode() != "disabled"
        ):
            try:
                row = save_draft(
                    tid,
                    un,
                    report_kind=report_kind,
                    period=period,
                    title=f"飞书写报 {period}",
                    body_md=body,
                )
                card = public_card(row)
                rid = str(row.get("report_id") or "")
                report_meta = {
                    "report_id": rid,
                    "status": row.get("status"),
                    "report_kind": report_kind,
                    "period": period,
                }
                draft_saved = True
                code = "draft_saved"
                mark_confirm_pending(
                    sess,
                    draft_report_id=rid,
                    report_kind=report_kind,
                    period=period,
                )
                logger.info(
                    "feishu bot draft saved report_id=%s kind=%s user=%s",
                    rid,
                    report_kind,
                    un,
                )
            except WorkReportError as e:
                logger.warning("feishu bot hermes save_draft failed: %s", e)
            except Exception:
                logger.exception("feishu bot hermes save_draft unexpected")
        elif read_only and existing:
            report_meta = {
                "report_id": existing.get("report_id"),
                "status": existing.get("status") or "draft",
                "report_kind": report_kind,
                "period": period,
            }
        else:
            # 追问轮：保持 collecting（或已有 confirm_pending 继续改）
            if not read_only and sess.state == "finalized":
                mark_collecting(sess)
            sess.report_kind = report_kind
            sess.period = period
            save_session(sess)

        if read_only:
            feishu_text = format_hermes_read_reply(
                hermes_reply=strip_hermes_meta_from_body(reply_text),
                card=card,
                fallback_preview=(
                    _preview_from_body_md(str(existing.get("body_md") or ""))
                    if existing
                    else None
                ),
            )
        else:
            feishu_text = format_hermes_complete_reply(
                hermes_reply=strip_hermes_meta_from_body(reply_text),
                card=card,
                draft_saved=draft_saved,
                kind_note=str(kind_note) if kind_note else None,
            )
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid,
            reply=feishu_text,
            message_id=message_id,
            dry_run=dry_run,
        )

        if draft_saved and report_meta and report_meta.get("report_id"):
            preview = _preview_from_hermes(reply_text) or _preview_from_body_md(body or "")
            icard = build_confirm_interactive_card(
                preview=preview,
                report_id=str(report_meta["report_id"]),
                open_id=oid,
                chat_id=cid,
                report_kind=report_kind,
                period=period,
            )
            interactive_sent = _maybe_send_feishu_interactive(
                open_id=oid,
                card=icard,
                message_id=None,
                dry_run=dry_run,
            )

        sess.append_turn("user", raw)
        sess.append_turn("assistant", strip_hermes_meta_from_body(reply_text)[:2000])
        save_session(sess)

        return {
            "ok": True,
            "code": code,
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "draft_saved": draft_saved,
            "report": report_meta,
            "card": card,
            "intent": intent,
            "hermes_session_id": hermes_out.get("hermes_session_id"),
            "feishu_reply": feishu_reply,
            "feishu_interactive": interactive_sent,
            "session": sess.to_public(),
            "bot_id": BOT_ID,
        }
    except Exception as e:
        logger.exception("feishu bot hermes job failed username=%s", un)
        feishu_text = format_hermes_fallback_reply(error=str(e))
        feishu_reply = _maybe_send_feishu_reply(
            open_id=oid,
            reply=feishu_text,
            message_id=message_id,
            dry_run=dry_run,
        )
        return {
            "ok": False,
            "code": "hermes_fallback",
            "reply": feishu_text,
            "username": un,
            "finalize": False,
            "error": str(e)[:200],
            "feishu_reply": feishu_reply,
            "bot_id": BOT_ID,
        }


def handle_im_message(
    tenant_id: str,
    *,
    open_id: str,
    text: str,
    message_id: str | None = None,
    dry_run: bool = False,
    schedule_async: Callable[..., Any] | None = None,
    chat_id: str | None = None,
    chat_type: str | None = None,
    speaker_open_id: str | None = None,
) -> dict[str, Any]:
    """
    处理一条 IM 文本。
    - 未映射 / 无写报意图且无活跃会话：立即回文案。
    - 群聊（chat_type=group…）：回绝写权威；字段仅预留（C9/C10，预留≠可写）。
    - C11：confirm_pending + 显式「定稿」→ finalize；「继续修改」→ collecting。
    - 写报意图或活跃私聊会话：ACK → 异步 scoped Hermes（多轮 history）。
    - dry_run / connection disabled：不调度 Hermes、不落库。
    """
    tid = (tenant_id or "").strip() or "tenant1"
    oid = (open_id or "").strip()
    raw = (text or "").strip()
    cid = (chat_id or "").strip() or None
    ctype = (chat_type or "").strip().lower() or None
    speaker = (speaker_open_id or "").strip() or oid or None
    username = get_username_by_open_id(tid, oid) if oid else None

    ack = {
        "ack": _ack_text(),
        "message_id": message_id,
        "bot_id": BOT_ID,
        "chat_id": cid,
        "chat_type": ctype,
        "speaker_open_id": speaker,
    }

    if not username:
        out: dict[str, Any] = {
            **ack,
            "ok": False,
            "code": "unmapped",
            "reply": _unmapped_text(),
            "username": None,
            "finalize": False,
            "draft_saved": False,
        }
        out["feishu_reply"] = _maybe_send_feishu_reply(
            open_id=oid, reply=out["reply"], message_id=message_id, dry_run=dry_run
        )
        return out

    # C9：群默认可写权威本项不做（即使已映射、即使有写报措辞）
    if is_group_chat(ctype):
        out = {
            **ack,
            "ok": True,
            "code": "group_write_disabled",
            "reply": _group_write_disabled_text(),
            "username": username,
            "finalize": False,
            "draft_saved": False,
        }
        out["feishu_reply"] = _maybe_send_feishu_reply(
            open_id=oid, reply=out["reply"], message_id=message_id, dry_run=dry_run
        )
        return out

    sess = get_session(tid, oid, cid)
    active_session = bool(
        sess and sess.state in {"collecting", "confirm_pending"}
    )

    # —— C11 显式定稿（同步；不走 Hermes）——
    if is_explicit_finalize_confirm(raw):
        rid = (sess.draft_report_id if sess else None) or ""
        if sess and sess.state == "confirm_pending" and rid:
            out = finalize_bot_draft(
                tid,
                open_id=oid,
                username=username,
                report_id=rid,
                chat_id=cid,
                message_id=message_id,
                dry_run=dry_run,
            )
            return {**ack, **out}
        out = {
            **ack,
            "ok": False,
            "code": "no_pending_draft",
            "reply": (
                "当前没有待确认的草稿。请先发送写报内容；"
                "整理出草稿后再回复「定稿」或点卡片确认。"
            ),
            "username": username,
            "finalize": False,
            "draft_saved": False,
        }
        out["feishu_reply"] = _maybe_send_feishu_reply(
            open_id=oid, reply=out["reply"], message_id=message_id, dry_run=dry_run
        )
        return out

    # —— C11 继续修改 ——
    if is_continue_edit_intent(raw):
        sess2 = get_or_create_session(tid, open_id=oid, username=username, chat_id=cid)
        mark_collecting(sess2)
        reply = "好的，请继续补充或修改内容（仍不会自动定稿）。"
        out = {
            **ack,
            "ok": True,
            "code": "continue_edit",
            "reply": reply,
            "username": username,
            "finalize": False,
            "draft_saved": False,
            "session": sess2.to_public(),
        }
        out["feishu_reply"] = _maybe_send_feishu_reply(
            open_id=oid, reply=reply, message_id=message_id, dry_run=dry_run
        )
        return out

    has_write = bool(_WRITE_INTENT.search(raw))
    if not has_write and not active_session:
        out = {
            **ack,
            "ok": True,
            "code": "no_write_intent",
            "reply": (
                "我是财务汇报助手（第二入口）。发送含「日报/周报」等内容可开始写报；"
                "也可打开 Orient-G 汇报助理。"
            ),
            "username": username,
            "finalize": False,
            "draft_saved": False,
        }
        out["feishu_reply"] = _maybe_send_feishu_reply(
            open_id=oid, reply=out["reply"], message_id=message_id, dry_run=dry_run
        )
        return out

    # 确保会话存在（新写报或续写）
    get_or_create_session(tid, open_id=oid, username=username, chat_id=cid)

    if dry_run or connection_mode() == "disabled":
        out = {
            **ack,
            "ok": True,
            "code": "dry_run",
            "reply": _ack_text() + "\n（dry-run / 连接未启用，未调度 Hermes、未落库）",
            "username": username,
            "would_bind": BOT_CAPABILITY,
            "finalize": False,
            "draft_saved": False,
        }
        out["feishu_reply"] = _maybe_send_feishu_reply(
            open_id=oid, reply=out["reply"], message_id=message_id, dry_run=dry_run
        )
        return out

    # —— Bot×Hermes：即时 ACK，异步 Hermes（多轮 / 部门周报薄守卫） ——
    ack_reply = _ack_text()
    feishu_ack = _maybe_send_feishu_reply(
        open_id=oid, reply=ack_reply, message_id=message_id, dry_run=False
    )
    scheduler = schedule_async or _default_schedule_async
    try:
        scheduler(
            process_bot_hermes_job,
            tid,
            open_id=oid,
            username=username,
            text=raw,
            message_id=message_id,
            dry_run=False,
            chat_id=cid,
        )
    except Exception:
        logger.exception("feishu bot failed to schedule hermes job")
        fb = format_hermes_fallback_reply(error="schedule_failed")
        feishu_fb = _maybe_send_feishu_reply(
            open_id=oid, reply=fb, message_id=message_id, dry_run=False
        )
        return {
            **ack,
            "ok": False,
            "code": "hermes_fallback",
            "reply": fb,
            "username": username,
            "finalize": False,
            "draft_saved": False,
            "feishu_reply": feishu_fb,
            "feishu_ack": feishu_ack,
        }

    return {
        **ack,
        "ok": True,
        "code": "ack_queued",
        "reply": ack_reply,
        "username": username,
        "async": True,
        "finalize": False,
        "draft_saved": False,
        "feishu_reply": feishu_ack,
        "session_bound": True,
    }
