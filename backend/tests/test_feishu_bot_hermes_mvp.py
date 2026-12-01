"""1.2.4.c Bot×Hermes MVP：即时 ACK、异步 Hermes（mock）、失败回退。不依赖真实 Hermes。"""

from __future__ import annotations

import uuid

from backend.services.dev_users import ensure_department_test_user
from backend.services.feishu_identity_map import upsert_mapping
from backend.services.feishu_work_report_bot import (
    dedupe_feishu_summary_lines,
    detect_bot_report_intent,
    format_hermes_complete_reply,
    format_hermes_fallback_reply,
    format_report_assistant_cta,
    handle_im_message,
    is_dept_weekly_synthesize_intent,
    is_work_report_read_intent,
    process_bot_hermes_job,
    report_assistant_deep_link,
    split_feishu_text_bubbles,
    strip_hermes_meta_from_body,
    try_parse_hermes_confirm_body,
)
from backend.services.work_report_orchestrator import save_draft
from backend.tests.work_report_ephemeral_cleanup import (
    cleanup_ephemeral_bot_identity,
    tenant_id,
)

_DEPT = "财务部"
_PWD = "BotHermes!2026"


def _tid() -> str:
    return tenant_id()


def _live_bot_env(monkeypatch):
    from backend.config import settings

    monkeypatch.setattr(settings, "feishu_connection_mode", "websocket", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_id", "cli_test_bot", raising=False)
    monkeypatch.setattr(settings, "feishu_bot_app_secret", "sec_test", raising=False)
    monkeypatch.setattr(
        settings,
        "feishu_report_assistant_url",
        "https://orient-g.test/ai-interaction?view=report",
        raising=False,
    )


def test_report_assistant_deep_link_requires_absolute_url(monkeypatch):
    from backend.config import settings

    monkeypatch.setattr(
        settings,
        "feishu_report_assistant_url",
        "https://orient-g.test/ai-interaction?view=report",
        raising=False,
    )
    link = report_assistant_deep_link()
    assert link.startswith("https://")
    assert "view=report" in link

    monkeypatch.setattr(
        settings, "feishu_report_assistant_url", "/ai-interaction?view=report", raising=False
    )
    assert report_assistant_deep_link() == ""
    cta = format_report_assistant_cta()
    assert "AI内网" in cta and "汇报助理" in cta
    assert "/ai-interaction" not in cta

    monkeypatch.setattr(settings, "feishu_report_assistant_url", None, raising=False)
    assert report_assistant_deep_link() == ""
    assert "AI内网" in format_report_assistant_cta()


def test_detect_bot_report_intent_dept_weekly_is_explicit():
    intent = detect_bot_report_intent("请整理完整的部门周报")
    assert intent["report_kind"] == "dept_weekly"
    assert intent["dept_requested"] is True


def test_detect_bot_report_intent_完整的部门周报():
    intent = detect_bot_report_intent("我需要完整的部门周报")
    assert intent["report_kind"] == "dept_weekly"
    assert intent["dept_requested"] is True


def test_dept_weekly_synthesize_intent_only_when_generate_phrasing():
    """获取/需要/给我…草稿 = 先取现有；生成/汇总/初稿 = 才走 synthesize。"""
    assert is_dept_weekly_synthesize_intent("我需要完整的部门周报草稿") is False
    assert is_dept_weekly_synthesize_intent("请给我一份完整的部门周报") is False
    assert is_dept_weekly_synthesize_intent("获取本期部门周报定稿") is False
    assert is_dept_weekly_synthesize_intent("请根据成员已定稿汇总生成部门周报") is True
    assert is_dept_weekly_synthesize_intent("生成部门周报初稿") is True
    assert is_dept_weekly_synthesize_intent("请汇总本周部门周报") is True


def test_is_work_report_read_intent_distinguishes_fetch_vs_generate():
    """读取/需要/查看…草稿≠生成；写日报/汇总生成不算只读。"""
    assert is_work_report_read_intent("我需要完整的部门周报草稿") is True
    assert is_work_report_read_intent("请给我一份完整的部门周报") is True
    assert is_work_report_read_intent("读取本期周报草稿") is True
    assert is_work_report_read_intent("查看本周个人周报定稿") is True
    assert is_work_report_read_intent("给我看看今天的日报") is True
    assert is_work_report_read_intent("写日报：完成竞品半年报口径核对") is False
    assert is_work_report_read_intent("写周报：推进口径") is False
    assert is_work_report_read_intent("请根据成员已定稿汇总生成部门周报") is False
    assert is_work_report_read_intent("生成部门周报初稿") is False
    assert is_work_report_read_intent("请汇总本周部门周报") is False


def test_dedupe_feishu_summary_lines_removes_duplicate_bullets():
    raw = (
        "- 完成竞品半年报口径核对\n"
        "- 完成竞品半年报口径核对\n"
        "-  完成竞品半年报口径核对  \n"
        "- 推进税务回函\n"
        "风险：无\n"
        "风险：无\n"
    )
    out = dedupe_feishu_summary_lines(raw)
    assert out.count("完成竞品半年报口径核对") == 1
    assert out.count("推进税务回函") == 1
    assert out.count("风险：无") == 1


def test_detect_bot_report_intent_personal_kinds():
    assert detect_bot_report_intent("写周报：推进口径")["report_kind"] == "personal_weekly"
    assert detect_bot_report_intent("写月报")["report_kind"] == "personal_monthly"
    assert detect_bot_report_intent("写日报：核对口径")["report_kind"] == "personal_daily"


def test_strip_hermes_meta_from_body_removes_user_footers():
    """落库前剥离 Hermes 自检/说明/定稿 coaching，只留 canonical 分节。"""
    md = (
        "## 本期进展\n"
        "- 完成竞品半年报口径核对\n\n"
        "## 问题与风险\n"
        "无\n\n"
        "## 跨期/待办\n"
        "- 下期重点：签署\n\n"
        "自检：四节齐备、条目均为结果导向表述，无缺项；素材来自已定稿日报/周报，"
        "重复条目已去重，未新增事实。\n"
        "说明：该草稿已存在于汇报系统（report_id: wr_f70d2846abc，状态 draft）。"
        "我不会自动定稿——如需定稿请在页面「汇报助理」点击定稿；"
        "若其他成员也有贡献，口述给我即可补充合并。\n"
    )
    out = strip_hermes_meta_from_body(md)
    assert "完成竞品半年报口径核对" in out
    assert "## 本期进展" in out
    assert "自检：" not in out
    assert "说明：该草稿已存在" not in out
    assert "report_id" not in out
    assert "wr_f70d2846" not in out
    assert "我不会自动定稿" not in out
    assert "页面「汇报助理」" not in out
    assert "口述给我即可补充" not in out


def test_strip_hermes_meta_from_body_coaching_line_only():
    md = (
        "## 本期进展\n- A\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：B\n\n"
        "自检：四节齐备、条目均为结果导向表述，无缺项。"
        "如需补充其他成员贡献或调整内容，直接告诉我；"
        "定稿请在页面「汇报助理」中点击定稿（我不会自动定稿）。\n"
    )
    out = strip_hermes_meta_from_body(md)
    assert "- A" in out
    assert "自检：" not in out
    assert "我不会自动定稿" not in out
    assert "汇报助理" not in out


def test_split_feishu_text_bubbles_segments_long_text():
    long = "进展甲\n" + ("很长摘要内容。" * 200)
    parts = split_feishu_text_bubbles(long, limit=400)
    assert len(parts) >= 2
    assert all("摘要过长已分段" in p for p in parts)
    assert "1/" in parts[0]
    short = split_feishu_text_bubbles("短摘要", limit=400)
    assert short == ["短摘要"]


def test_format_complete_reply_no_draft_id_and_ai_tone(monkeypatch):
    _live_bot_env(monkeypatch)
    long_progress = "- " + ("完成竞品半年报口径核对并同步汇报" * 20)
    hermes = (
        "<!-- orientg:work_report_confirm -->\n"
        f"## 本期进展\n{long_progress}\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署\n"
    )
    card = {
        "report_id": "wr_deadbeefcafebabe",
        "feishu_url": "",
    }
    done = format_hermes_complete_reply(
        hermes_reply=hermes,
        card=card,
        draft_saved=True,
        kind_note="已按部门周报初稿汇总（未定稿）。",
    )
    assert "AI 草稿" in done or "非正式定稿" in done
    assert "草稿 id" not in done
    assert "wr_deadbeefcafebabe" not in done
    assert "按个人周报草稿处理" not in done
    assert "已保存草稿" in done
    # 不再硬切 280：完整进展应进摘要（再由发送层按软上限分段）
    assert "完成竞品半年报口径核对并同步汇报" in done
    assert report_assistant_deep_link() not in done
    assert "/ai-interaction" not in done
    assert "请打开 Orient-G 汇报助理" not in done


def test_try_parse_hermes_confirm_body_extracts_sections():
    reply = (
        "<!-- orientg:work_report_confirm -->\n"
        "## 本期进展\n- 完成竞品半年报口径核对\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署协议\n\n"
        "## 备注\n来源：飞书\n"
    )
    body = try_parse_hermes_confirm_body(reply)
    assert body is not None
    assert "完成竞品半年报口径核对" in body
    assert "## 本期进展" in body
    assert "## 跨期/待办" in body


def test_try_parse_hermes_confirm_body_rejects_plain_chat():
    assert try_parse_hermes_confirm_body("请补充一下本期进展？") is None


def test_immediate_ack_then_schedules_hermes(monkeypatch):
    """写报意图：立刻发「已收到，正在整理…」，并把 Hermes 任务丢进调度器（不阻塞）。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_hm_{uuid.uuid4().hex[:6]}"
    oid = f"ou_hm_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    sent: list[str] = []
    scheduled: list[tuple] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False, "message_id": "om_ack"}

    def _fake_schedule(fn, *args, **kwargs):
        scheduled.append((fn, args, kwargs))

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = handle_im_message(
            tid,
            open_id=oid,
            text="写日报：推进竞品半年报口径核对",
            message_id="om_in_hm",
            dry_run=False,
            schedule_async=_fake_schedule,
        )
        assert out["ok"] is True
        assert out["code"] == "ack_queued"
        assert out["username"] == un
        assert len(sent) == 1
        assert "已收到" in sent[0] and "整理" in sent[0]
        assert len(scheduled) == 1
        assert scheduled[0][0] is process_bot_hermes_job
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_sends_summary_and_may_save_draft(monkeypatch):
    """异步任务：mock Hermes 确认稿 → 可选 save_draft → 飞书摘要；不定稿、不附深链。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_hj_{uuid.uuid4().hex[:6]}"
    oid = f"ou_hj_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    hermes_reply = (
        "<!-- orientg:work_report_confirm -->\n"
        "## 本期进展\n- 完成竞品半年报口径核对\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署\n"
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: {"ok": True, "reply": hermes_reply, "hermes_session_id": "sess1"},
    )

    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="写日报：完成竞品半年报口径核对",
            message_id="om_in_2",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out["code"] in {"hermes_done", "draft_saved"}
        assert out.get("finalize") is not True
        assert len(sent) >= 1
        body = "\n".join(sent)
        assert "整理完成" in body or "摘要" in body or "竞品" in body
        assert "/ai-interaction" not in body
        assert "view=report" not in body
        assert report_assistant_deep_link() not in body
        assert "草稿 id" not in body
        assert "草稿 id：" not in body
        if out["code"] == "draft_saved":
            assert out.get("report", {}).get("report_id")
            assert out.get("report", {}).get("status") == "draft"
            assert out.get("report", {}).get("report_kind") == "personal_daily"
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_lead_dept_weekly_fetches_existing_draft(monkeypatch):
    """负责人「需要…草稿」+ 已有 dept_weekly → scoped Hermes 只读摘要；不 synthesize、不 save_draft。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_owner_{uuid.uuid4().hex[:8]}"
    oid = f"ou_hd_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=True
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    from backend.services.feishu_work_report_bot import _period_for_kind

    period = _period_for_kind("dept_weekly")
    existing = save_draft(
        tid,
        un,
        report_kind="dept_weekly",
        period=period,
        title=f"部门周报 {period}",
        body_md=(
            "## 本期进展\n"
            "- 既有部门周报进展：竞品口径\n"
            "- 既有部门周报进展：竞品口径\n\n"
            "## 问题与风险\n无\n\n"
            "## 跨期/待办\n- 下期重点：签署\n"
        ),
        department_id=_DEPT,
    )

    synth_calls: list[dict] = []
    hermes_kwargs: list[dict] = []
    save_calls: list[dict] = []

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.synthesize_dept_weekly_from_members",
        lambda *a, **k: synth_calls.append({"a": a, "k": k}) or {},
    )

    def _fake_hermes(**kwargs):
        hermes_kwargs.append(kwargs)
        return {
            "ok": True,
            "reply": (
                "本期已有部门周报草稿摘要：\n"
                "- 既有部门周报进展：竞品口径\n"
                "风险：无\n跨期：下期重点：签署"
            ),
            "hermes_session_id": "sess_read",
        }

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        _fake_hermes,
    )
    real_save = save_draft

    def _track_save(*a, **k):
        save_calls.append(k)
        return real_save(*a, **k)

    monkeypatch.setattr("backend.services.feishu_work_report_bot.save_draft", _track_save)
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="我需要完整的部门周报草稿",
            message_id="om_dept_fetch",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out.get("finalize") is not True
        assert out.get("draft_saved") is not True
        assert synth_calls == []
        assert len(hermes_kwargs) == 1
        assert hermes_kwargs[0].get("read_only") is True
        ctx = str(hermes_kwargs[0].get("extra_context") or "")
        assert "既有部门周报进展：竞品口径" in ctx
        assert save_calls == []
        assert out.get("code") in {"existing_fetched", "hermes_read"}
        assert out["report"]["report_id"] == existing["report_id"]
        assert out["report"]["report_kind"] == "dept_weekly"
        body = "\n".join(sent)
        assert "既有部门周报进展：竞品口径" in body
        assert body.count("既有部门周报进展：竞品口径") == 1  # 摘要去重
        assert "已保存草稿" not in body
        assert "按个人周报草稿处理" not in body
        assert existing["report_id"] not in body
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_lead_dept_weekly_fetch_none_offers_synthesize(
    monkeypatch,
):
    """无现有稿 +「需要草稿」→ Hermes 只读追问是否汇总；不自动 synthesize、不 save_draft。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_owner_{uuid.uuid4().hex[:8]}"
    oid = f"ou_hd_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=True
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    synth_calls: list[int] = []
    hermes_kwargs: list[dict] = []
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.synthesize_dept_weekly_from_members",
        lambda *a, **k: synth_calls.append(1) or {},
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: hermes_kwargs.append(kwargs)
        or {
            "ok": True,
            "reply": "本期尚无部门周报草稿，是否根据成员已定稿汇总生成？回复「汇总生成部门周报」即可。",
            "hermes_session_id": "sess_offer",
        },
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="请给我一份完整的部门周报草稿",
            message_id="om_dept_offer",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out.get("code") in {"offer_synthesize", "hermes_read"}
        assert out.get("draft_saved") is not True
        assert synth_calls == []
        assert len(hermes_kwargs) == 1
        assert hermes_kwargs[0].get("read_only") is True
        body = "\n".join(sent)
        assert "尚无" in body
        assert "汇总" in body or "生成" in body
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_lead_dept_weekly_synthesizes_not_personal(monkeypatch):
    """无现有稿 + 明确「汇总生成」→ synthesize 种子后 Hermes 润色；落 dept_weekly，禁个人周报。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_owner_{uuid.uuid4().hex[:8]}"
    oid = f"ou_hd_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=True
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    synth_calls: list[dict] = []
    hermes_kwargs: list[dict] = []

    def _fake_synth(tenant_id, username, **kwargs):
        synth_calls.append({"tenant_id": tenant_id, "username": username, **kwargs})
        return {
            "report": {
                "report_id": "wr_dept_synth_1",
                "status": "draft",
                "report_kind": "dept_weekly",
                "body_md": (
                    "## 本期进展\n"
                    "- 部门汇总进展\n"
                    "- 部门汇总进展\n\n"
                    "## 问题与风险\n无\n\n"
                    "## 跨期/待办\n- 下期重点：汇总统稿\n"
                ),
            },
            "card": {"report_id": "wr_dept_synth_1", "feishu_url": ""},
            "message": "已基于 1 份已定稿生成部门周报初稿",
            "empty": False,
            "source_count": 1,
            "seed_body_md": "## 本期进展\n- seed\n",
        }

    def _hermes_polish(**kwargs):
        hermes_kwargs.append(kwargs)
        return {
            "ok": True,
            "reply": (
                "<!-- orientg:work_report_confirm -->\n"
                "## 本期进展\n"
                "- 部门汇总进展\n\n"
                "## 问题与风险\n无\n\n"
                "## 跨期/待办\n- 下期重点：汇总统稿\n"
            ),
            "hermes_session_id": "sess_polish",
        }

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.synthesize_dept_weekly_from_members",
        _fake_synth,
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        _hermes_polish,
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="请根据成员已定稿汇总生成部门周报",
            message_id="om_dept",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out.get("finalize") is not True
        assert out.get("intent", {}).get("dept_requested") is True
        assert out.get("intent", {}).get("report_kind") == "dept_weekly"
        assert len(synth_calls) == 1
        assert len(hermes_kwargs) == 1
        assert hermes_kwargs[0].get("read_only") is not True
        assert "seed" in str(hermes_kwargs[0].get("extra_context") or "").lower() or (
            "部门汇总" in str(hermes_kwargs[0].get("extra_context") or "")
        )
        assert out.get("draft_saved") is True
        assert out["report"]["report_kind"] == "dept_weekly"
        body = "\n".join(sent)
        assert "按个人周报草稿处理" not in body
        assert "草稿 id" not in body
        assert "wr_dept_synth_1" not in body
        assert "部门周报" in body or "已保存" in body or "汇总" in body
        assert body.count("部门汇总进展") == 1  # synthesize 路径摘要也去重
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_lead_dept_weekly_existing_blocks_synthesize(
    monkeypatch,
):
    """即便措辞含「生成」，本期已有稿也优先 Hermes 只读回现有，禁止再 synthesize。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_owner_{uuid.uuid4().hex[:8]}"
    oid = f"ou_hd_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=True
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    from backend.services.feishu_work_report_bot import _period_for_kind

    period = _period_for_kind("dept_weekly")
    existing = save_draft(
        tid,
        un,
        report_kind="dept_weekly",
        period=period,
        title=f"部门周报 {period}",
        body_md="## 本期进展\n- 已有草稿主线\n\n## 问题与风险\n无\n\n## 跨期/待办\n- 下期重点：x\n",
        department_id=_DEPT,
    )
    synth_calls: list[int] = []
    hermes_kwargs: list[dict] = []
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.synthesize_dept_weekly_from_members",
        lambda *a, **k: synth_calls.append(1) or {},
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: hermes_kwargs.append(kwargs)
        or {
            "ok": True,
            "reply": "已找到本期部门周报草稿：\n- 已有草稿主线",
            "hermes_session_id": "sess_block",
        },
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="请汇总生成完整的部门周报",
            message_id="om_block_synth",
            dry_run=False,
        )
        assert out.get("code") in {"existing_fetched", "hermes_read"}
        assert synth_calls == []
        assert len(hermes_kwargs) == 1
        assert hermes_kwargs[0].get("read_only") is True
        assert out["report"]["report_id"] == existing["report_id"]
        assert "已有草稿主线" in "\n".join(sent)
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_non_lead_dept_weekly_refuses(monkeypatch):
    """非负责人要部门周报 → 明确拒绝，不落个人/部门草稿。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_other_{uuid.uuid4().hex[:8]}"
    oid = f"ou_mem_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=False
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    synth_calls: list[int] = []
    hermes_calls: list[int] = []

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.synthesize_dept_weekly_from_members",
        lambda *a, **k: synth_calls.append(1) or {},
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: hermes_calls.append(1)
        or {"ok": True, "reply": "should not run", "hermes_session_id": "x"},
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="我需要完整的部门周报",
            message_id="om_mem",
            dry_run=False,
        )
        assert out.get("finalize") is not True
        assert out.get("draft_saved") is not True
        assert synth_calls == []
        assert hermes_calls == []
        body = "\n".join(sent)
        assert "负责人" in body
        assert "按个人周报草稿处理" not in body
        assert out["ok"] is False or out.get("code") in {
            "dept_forbidden",
            "forbidden",
            "dept_weekly_forbidden",
        }
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_c9_write_draft_never_calls_finalize_or_submit(monkeypatch):
    """C9：写草稿可 save_draft，但严禁 finalize / submit（不定稿、不自动提交）。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_c9w_{uuid.uuid4().hex[:6]}"
    oid = f"ou_c9w_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    hermes_reply = (
        "<!-- orientg:work_report_confirm -->\n"
        "## 本期进展\n- 完成竞品半年报口径核对\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署\n"
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: {"ok": True, "reply": hermes_reply, "hermes_session_id": "sess_c9"},
    )

    finalize_calls: list[dict] = []
    submit_calls: list[dict] = []

    def _boom_finalize(*a, **k):
        finalize_calls.append({"a": a, "k": k})
        raise AssertionError("bot must not finalize")

    def _boom_submit(*a, **k):
        submit_calls.append({"a": a, "k": k})
        raise AssertionError("bot must not submit")

    monkeypatch.setattr(
        "backend.services.work_report_orchestrator.finalize", _boom_finalize
    )
    monkeypatch.setattr(
        "backend.services.work_report_orchestrator.submit", _boom_submit
    )
    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", lambda *a, **k: {"ok": True})

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="写日报：完成竞品半年报口径核对",
            message_id="om_c9_write",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out.get("finalize") is False
        assert out.get("draft_saved") is True
        assert out.get("report", {}).get("status") == "draft"
        assert finalize_calls == []
        assert submit_calls == []
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_read_intent_skips_save_draft_even_if_confirm(monkeypatch):
    """个人「读取/需要…周报草稿」：走 Hermes，即使模型误吐确认稿也不 save_draft。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_rd_{uuid.uuid4().hex[:8]}"
    oid = f"ou_rd_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=False
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    from backend.services.feishu_work_report_bot import _period_for_kind

    period = _period_for_kind("personal_weekly")
    existing = save_draft(
        tid,
        un,
        report_kind="personal_weekly",
        period=period,
        title=f"个人周报 {period}",
        body_md=(
            "## 本期进展\n- 既有个人周报：口径核对\n\n"
            "## 问题与风险\n无\n\n"
            "## 跨期/待办\n- 下期重点：签署\n"
        ),
    )
    hermes_kwargs: list[dict] = []
    save_calls: list[dict] = []

    def _fake_hermes(**kwargs):
        hermes_kwargs.append(kwargs)
        return {
            "ok": True,
            "reply": (
                "<!-- orientg:work_report_confirm -->\n"
                "## 本期进展\n- 模型误生成的新进展\n\n"
                "## 问题与风险\n无\n\n"
                "## 跨期/待办\n- 下期重点：x\n"
            ),
            "hermes_session_id": "sess_read_personal",
        }

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        _fake_hermes,
    )

    def _fake_save(*a, **k):
        save_calls.append(k)
        raise AssertionError("read intent must not save_draft")

    monkeypatch.setattr("backend.services.feishu_work_report_bot.save_draft", _fake_save)
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="请给我看看本周周报草稿",
            message_id="om_read_personal",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out.get("draft_saved") is not True
        assert out.get("finalize") is not True
        assert save_calls == []
        assert len(hermes_kwargs) == 1
        assert hermes_kwargs[0].get("read_only") is True
        assert "既有个人周报：口径核对" in str(hermes_kwargs[0].get("extra_context") or "")
        assert existing["report_id"] not in "\n".join(sent)
        assert "已保存草稿" not in "\n".join(sent)
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_strips_meta_before_save_draft(monkeypatch):
    """个人日报确认稿若夹带 Hermes meta footer，save_draft 前必须剥掉。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_owner_{uuid.uuid4().hex[:8]}"
    oid = f"ou_st_{uuid.uuid4().hex[:8]}"
    ensure_department_test_user(
        un, password=_PWD, department=_DEPT, roles=[], is_department_lead=False
    )
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    hermes_reply = (
        "<!-- orientg:work_report_confirm -->\n"
        "## 本期进展\n- 完成竞品半年报口径核对\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署\n\n"
        "自检：四节齐备、条目均为结果导向表述，无缺项。\n"
        "说明：该草稿已存在于汇报系统（report_id: wr_deadbeef，状态 draft）。"
        "我不会自动定稿——如需定稿请在页面「汇报助理」点击定稿。\n"
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: {"ok": True, "reply": hermes_reply, "hermes_session_id": "sess_m"},
    )
    saved_bodies: list[str] = []

    def _fake_save(tenant_id, username, **kwargs):
        body = str(kwargs.get("body_md") or "")
        saved_bodies.append(body)
        return {
            "report_id": "wr_saved_meta_strip",
            "status": "draft",
            "report_kind": kwargs.get("report_kind"),
            "body_md": body,
        }

    monkeypatch.setattr("backend.services.feishu_work_report_bot.save_draft", _fake_save)
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.public_card",
        lambda row: {"report_id": row.get("report_id"), "feishu_url": ""},
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="写日报：完成竞品半年报口径核对",
            message_id="om_meta",
            dry_run=False,
        )
        assert out["ok"] is True
        assert out.get("draft_saved") is True
        assert len(saved_bodies) == 1
        body = saved_bodies[0]
        assert "完成竞品半年报口径核对" in body
        assert "自检：" not in body
        assert "说明：该草稿已存在" not in body
        assert "wr_deadbeef" not in body
        assert "我不会自动定稿" not in body
        assert all("wr_saved_meta_strip" not in s for s in sent)
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_process_bot_hermes_job_fallback_on_failure(monkeypatch):
    """Hermes 超时/失败：回退文案、不附深链，不落半成品定稿。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_hf_{uuid.uuid4().hex[:6]}"
    oid = f"ou_hf_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    def _boom(**kwargs):
        raise TimeoutError("hermes timeout")

    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        _boom,
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="写日报：x",
            message_id="om_fail",
            dry_run=False,
        )
        assert out["ok"] is False
        assert out["code"] == "hermes_fallback"
        assert out.get("finalize") is not True
        assert len(sent) == 1
        assert "失败" in sent[0] or "稍后" in sent[0] or "整理" in sent[0]
        assert "/ai-interaction" not in sent[0]
        assert "view=report" not in sent[0]
        assert report_assistant_deep_link() not in sent[0]
        assert "请打开 Orient-G 汇报助理" not in sent[0]
        assert "定稿" not in (out.get("report") or {})
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)


def test_format_replies_omit_deep_link(monkeypatch):
    """Bot 对话回复不再附 FEISHU_REPORT_ASSISTANT_URL /ai-interaction 深链。"""
    _live_bot_env(monkeypatch)
    link = report_assistant_deep_link()
    assert link.startswith("https://")
    done = format_hermes_complete_reply(
        hermes_reply="## 本期进展\n- A\n",
        card=None,
        draft_saved=False,
    )
    assert link not in done
    assert "/ai-interaction" not in done
    assert "请打开 Orient-G 汇报助理" not in done
    fb = format_hermes_fallback_reply()
    assert link not in fb
    assert "/ai-interaction" not in fb
    assert "请打开 Orient-G 汇报助理" not in fb
    # 轻推 CTA 助手仍可用（非对话 Bot 回复）
    cta = format_report_assistant_cta()
    assert link in cta


def test_long_summary_triggers_multi_bubble_send(monkeypatch):
    """超长摘要发送层按软上限拆多泡。"""
    _live_bot_env(monkeypatch)
    tid = _tid()
    un = f"wr_hl_{uuid.uuid4().hex[:6]}"
    oid = f"ou_hl_{uuid.uuid4().hex[:8]}"
    upsert_mapping(tid, username=un, feishu_open_id=oid)

    long_bullet = "- " + ("口径核对并写入汇报" * 80)
    hermes_reply = (
        "<!-- orientg:work_report_confirm -->\n"
        f"## 本期进展\n{long_bullet}\n\n"
        "## 问题与风险\n无\n\n"
        "## 跨期/待办\n- 下期重点：签署\n"
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.run_scoped_work_report_hermes",
        lambda **kwargs: {"ok": True, "reply": hermes_reply, "hermes_session_id": "sess_l"},
    )
    monkeypatch.setattr(
        "backend.services.feishu_work_report_bot.split_feishu_text_bubbles",
        lambda text, *, limit=3500: (
            [text]
            if len(text or "") <= 500
            else [
                text[:400] + "\n（摘要过长已分段 1/2）",
                text[400:] + "\n（摘要过长已分段 2/2）",
            ]
        ),
    )
    sent: list[str] = []

    def _fake_send(open_id, text_body, *, dry_run=False, reply_to_message_id=None):
        sent.append(text_body)
        return {"ok": True, "dry_run": False}

    monkeypatch.setattr("backend.services.feishu_due_push.send_feishu_text", _fake_send)

    try:
        out = process_bot_hermes_job(
            tid,
            open_id=oid,
            username=un,
            text="写日报：口径核对",
            message_id="om_long",
            dry_run=False,
        )
        assert out["ok"] is True
        assert len(sent) >= 2
        assert any("摘要过长已分段" in s for s in sent)
    finally:
        cleanup_ephemeral_bot_identity(un, tid=tid)
