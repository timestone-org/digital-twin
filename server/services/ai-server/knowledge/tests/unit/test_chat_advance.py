"""验证对话回合推进的上下文组装、提示词约束、工具下发与回执裁剪契约。"""

import json
import uuid

from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)

from knowledge_server.apps.chat.services import advance_service as svc
from knowledge_server.apps.chat.services.prompt import (
    SYSTEM_PROMPT,
    build_system_prompt,
    render_scope,
)
from knowledge_server.apps.chat.services.scope import (
    ALL_BASES,
    BaseScope,
    ScopeBase,
)
from knowledge_server.apps.chat.services.tools.client import ASK_TOOL
from knowledge_server.apps.chat.skills import default_catalog
from llmcore.memory import HistoryRow, Summary
from llmcore.tools.shapes import ToolSpec, object_schema


def _row(role: str, text: str, seq: int) -> HistoryRow:
    """构造测试用历史消息记录。

    Args: role, text, seq。
    """
    return HistoryRow(role=role, seq=seq, content_json={"text": text})


def _scoped(*names: str) -> BaseScope:
    """按知识库名称构造限定范围对象。

    Args: names。
    """
    return BaseScope(
        bases=tuple(
            ScopeBase(base_id=uuid.uuid4(), name=one, is_missing=False)
            for one in names
        )
    )


def _spec(name: str, runs_on: str) -> ToolSpec:
    """构造最小测试工具规格。

    Args: name, runs_on。
    """
    return ToolSpec(
        name=name,
        description="x",
        parameters=object_schema({}, []),
        runs_on=runs_on,  # type: ignore[arg-type]  # 理由：用例造两档
    )


def test_the_prompt_is_the_first_message_and_never_varies() -> None:
    """验证常驻系统提示词位于首条且不随会话范围变化。"""
    made = svc.assemble(
        payload=svc.AdvanceInput(user_text="锅炉压力"),
        rows=[],
        summary=None,
        scope=_scoped("手册库"),
    )

    assert isinstance(made[0], SystemMessage)
    assert made[0].content == build_system_prompt(default_catalog().select())


def test_the_prompt_demands_all_three_citation_parts() -> None:
    """验证系统提示词要求引用包含库、文档与位置三要素。"""
    assert "哪个库 / 哪份文档 / 哪一页" in SYSTEM_PROMPT


def test_the_prompt_makes_the_model_use_the_marker_it_was_given() -> None:
    """验证系统提示词禁止模型自行编造引用角标编号。"""
    assert "不要自己编号" in SYSTEM_PROMPT


def test_the_prompt_forbids_a_hand_written_reference_list() -> None:
    """验证系统提示词禁止模型在末尾重复抄写参考清单。"""
    assert "不要在末尾自己抄一份" in SYSTEM_PROMPT


def test_the_prompt_forbids_free_text_questions() -> None:
    """验证系统提示词禁止模型使用自由文本反问用户。"""
    assert "不要在正文里问一句等他打字" in SYSTEM_PROMPT


def test_history_replays_after_the_summary_and_before_the_new_input() -> None:
    """验证上下文依次排列系统提示、范围、摘要、历史与新输入。"""
    made = svc.assemble(
        payload=svc.AdvanceInput(user_text="那润滑呢"),
        rows=[_row("user", "锅炉压力", 1), _row("assistant", "9.8 MPa", 2)],
        summary=Summary(through_seq=1, text="早先聊过", model="m"),
        scope=ALL_BASES,
    )

    kinds = [type(one).__name__ for one in made]
    assert kinds == [
        "SystemMessage",
        "HumanMessage",
        "HumanMessage",
        "HumanMessage",
        "AIMessage",
        "HumanMessage",
    ]
    assert "检索范围" in str(made[1].content)
    assert "早先聊过" in str(made[2].content)
    assert made[-1].content == "那润滑呢"


def test_an_unanswered_ask_in_history_gets_a_filler_reply() -> None:
    """验证历史中未应答的工具调用会自动补齐占位回执。"""
    rows = [
        _row("user", "哪台", 1),
        HistoryRow(
            role="assistant",
            seq=2,
            content_json={
                "text": "",
                "tool_calls": [{"id": "a1", "name": ASK_TOOL, "args": {}}],
            },
        ),
    ]

    made = svc.assemble(
        payload=svc.AdvanceInput(user_text="算了"),
        rows=rows,
        summary=None,
        scope=ALL_BASES,
    )

    fillers = [one for one in made if isinstance(one, ToolMessage)]
    assert [one.tool_call_id for one in fillers] == ["a1"]


def test_a_tool_result_answers_the_call_instead_of_a_filler() -> None:
    """验证传入客户端工具回执时使用真实回执应答对应调用。"""
    rows = [
        HistoryRow(
            role="assistant",
            seq=1,
            content_json={
                "text": "",
                "tool_calls": [{"id": "a1", "name": ASK_TOOL, "args": {}}],
            },
        ),
    ]

    made = svc.assemble(
        payload=svc.AdvanceInput(
            tool_results=[
                svc.ClientToolResult(call_id="a1", output={"picked": ["k1"]})
            ]
        ),
        rows=rows,
        summary=None,
        scope=ALL_BASES,
    )

    replies = [one for one in made if isinstance(one, ToolMessage)]
    assert len(replies) == 1
    assert replies[0].tool_call_id == "a1"
    assert "k1" in str(replies[0].content)


def test_a_failed_client_tool_is_reported_as_such() -> None:
    """验证客户端工具失败回执会被格式化为失败提示消息。"""
    made = svc.incoming_messages(
        svc.AdvanceInput(
            tool_results=[svc.ClientToolResult(call_id="a1", error="关掉了")]
        )
    )

    assert str(made[0].content).startswith("失败：")


def test_ask_is_offered_only_when_the_page_reports_it() -> None:
    """验证仅下发服务端工具及客户端已声明支持的客户端工具。"""
    specs = (
        _spec("kb.search", "server"),
        _spec(ASK_TOOL, "client"),
        _spec("collect.watch_point", "client"),
    )

    without = svc._offered(specs, ())  # pyright: ignore[reportPrivateUsage]
    with_ask = svc._offered(
        specs, (ASK_TOOL, "collect.watch_point", "unknown.tool")
    )  # pyright: ignore[reportPrivateUsage]

    assert [one.name for one in without] == ["kb.search"]
    assert {one.name for one in with_ask} == {
        "kb.search",
        ASK_TOOL,
        "collect.watch_point",
    }


def test_a_plain_user_text_becomes_one_human_message() -> None:
    """验证纯文本用户输入转换为单条用户消息。"""
    made = svc.incoming_messages(svc.AdvanceInput(user_text="锅炉"))

    assert isinstance(made[0], HumanMessage)
    assert made[0].content == "锅炉"


def test_an_ai_reply_in_history_keeps_its_text() -> None:
    """验证回放历史时保留助手消息正文内容。"""
    made = svc.assemble(
        payload=svc.AdvanceInput(user_text="继续"),
        rows=[_row("assistant", "上限 9.8 MPa [1]", 1)],
        summary=None,
        scope=ALL_BASES,
    )

    assert isinstance(made[2], AIMessage)
    assert "9.8" in str(made[2].content)


def test_the_scope_is_injected_right_after_the_resident_prompt() -> None:
    """验证检索范围说明紧跟常驻系统提示词之后注入。"""
    made = svc.assemble(
        payload=svc.AdvanceInput(user_text="上限"),
        rows=[],
        summary=None,
        scope=_scoped("手册库", "规程库"),
    )

    assert made[0].content == build_system_prompt(default_catalog().select())
    assert "手册库" in str(made[1].content)
    assert "规程库" in str(made[1].content)


def test_the_scope_note_says_so_even_when_nothing_is_narrowed() -> None:
    """验证未限定知识库时范围说明仍明确表达无限制。"""
    assert "没有限定" in render_scope(ALL_BASES)


def test_a_deleted_base_is_not_dropped_from_the_note() -> None:
    """验证已删除的知识库在范围说明中保留提示。"""
    scope = BaseScope(
        bases=(ScopeBase(base_id=uuid.uuid4(), name="", is_missing=True),)
    )

    assert "已删掉" in render_scope(scope)


def test_the_prompt_warns_that_out_of_scope_bases_are_refused() -> None:
    """验证系统提示词明确说明范围外知识库会被拒绝。"""
    assert "范围外的库" in SYSTEM_PROMPT


def test_point_search_receipts_leave_room_for_the_followup_tools() -> None:
    """验证点位搜索回执在长度上限内保留关键标识与名称。"""
    source = "10000000-0000-4000-8000-000000000001"
    names = [
        "循环供水系统:水箱4水温(℃)（生产区循环水箱）",
        "循环供水系统:水箱2水温(℃)（设备间循环水箱）",
        "循环供水系统:水箱3水温(℃)（办公区补水箱）",
        "循环供水系统:水箱1温度（设备间备用水箱）",
    ]
    codes = [
        "demo.line.DB20.REAL100",
        "demo.line.DB20.REAL104",
        "demo.line.DB20.REAL108",
        "demo.line.DB20.REAL112",
    ]
    raw = json.dumps(
        {
            "items": [
                {
                    "id": str(uuid.uuid4()),
                    "source_id": source,
                    "source_name": "示例数据源",
                    "node_key": f"{source}:{code}",
                    "code": code,
                    "name": name,
                    "description": None,
                    "unit": None,
                    "is_enabled": True,
                    "is_exact": False,
                    "score": 0.016,
                }
                for name, code in zip(names, codes, strict=True)
            ],
            "mode": "hybrid",
            "pending_count": 0,
            "note": None,
        },
        ensure_ascii=False,
    )
    messages = svc.incoming_messages(
        svc.AdvanceInput(
            tool_results=[svc.ClientToolResult(call_id="search", output=raw)]
        )
    )
    content = str(messages[0].content)
    assert len(content) <= 700
    for name, code in zip(names, codes, strict=True):
        assert name in content
        assert f"{source}:{code}" in content


def test_a_client_receipt_is_capped_by_the_window_budget() -> None:
    """验证客户端工具回执受上下文窗口字符上限裁剪。"""
    made = svc.incoming_messages(
        svc.AdvanceInput(
            tool_results=[svc.ClientToolResult(call_id="c1", output="x" * 6000)]
        ),
        max_chars=4387,
    )
    assert len(str(made[0].content)) <= 4387


def test_prompt_forbids_thinking_meta_labels_and_guides_retries() -> None:
    """验证系统提示词包含禁止输出元标签与引导补查的约束。"""
    assert "思考摘要" in SYSTEM_PROMPT
    assert "内部工具名" in SYSTEM_PROMPT
    assert "不要查一次就放弃" in SYSTEM_PROMPT
    assert "改查采集点位" in SYSTEM_PROMPT
    assert "勿用①②作序号" in SYSTEM_PROMPT


def test_prompt_and_client_error_route_reports_manuals_alarms_to_kb() -> None:
    """验证提示词与客户端失败回执明确区分报告/手册/报警方案与实时点位。"""
    assert "日/周/月/年报与统计" in SYSTEM_PROMPT
    assert "设备说明/选型/操作手册" in SYSTEM_PROMPT
    assert "报警记录与方案" in SYSTEM_PROMPT
    assert "严禁凭常识直答" in SYSTEM_PROMPT
    assert "实时点位仅查现场仪表" in SYSTEM_PROMPT
    assert "点位无果改查库" in SYSTEM_PROMPT

    failed = svc.ClientToolResult(
        call_id="c1", error="点位身份格式不正确"
    ).as_text()
    assert "kb.list_bases" in failed
    assert "kb.search" in failed
    assert "严禁直接结束或返回空答复" in failed


def test_search_receipt_budget_scales_with_context_window() -> None:
    """验证点位检索回执预算随上下文窗口大小按档调整。"""
    small = svc.AdvanceDeps(
        sessions=lambda: None,  # type: ignore[arg-type,return-value]  # 理由：仅验预算纯函数
        model=None,  # type: ignore[arg-type]  # 理由：仅验预算纯函数
        tools=lambda _s, _l: None,  # type: ignore[arg-type,return-value]  # 理由：仅验预算纯函数
        summarizer=None,  # type: ignore[arg-type]  # 理由：仅验预算纯函数
        context_chars=7027,
    )
    wide = svc.AdvanceDeps(
        sessions=small.sessions,
        model=small.model,
        tools=small.tools,
        summarizer=small.summarizer,
        context_chars=77682,
    )
    unknown = svc.AdvanceDeps(
        sessions=small.sessions,
        model=small.model,
        tools=small.tools,
        summarizer=small.summarizer,
        context_chars=0,
    )
    assert svc.search_receipt_chars(small) == 700
    assert svc.search_receipt_chars(wide) == 2400
    assert svc.search_receipt_chars(unknown) == 2400


def test_assemble_skips_restored_when_disabled() -> None:
    """验证 should_include_restored 为假时跳过技能恢复消息并复用传入消息。"""
    fresh: list[BaseMessage] = [HumanMessage(content="沿用已构造输入")]
    replayed_all: list[BaseMessage] = []
    made = svc.assemble(
        payload=svc.AdvanceInput(user_text="被覆盖输入"),
        rows=[_row("user", "先前问题", 1), _row("assistant", "先前答复", 2)],
        summary=None,
        scope=ALL_BASES,
        options=svc.ContextOptions(should_include_restored=False),
        fresh=fresh,
        replayed_all=replayed_all,
    )
    assert made[-1] is fresh[0]
    assert not any(
        one.additional_kwargs.get("knowledge_context_slot") == "restored"
        for one in made
    )
