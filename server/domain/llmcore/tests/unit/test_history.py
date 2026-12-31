"""验证对话历史消息的存储转换、窗口切分与预算裁剪契约。"""

from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from llmcore.memory import HistoryRow, history

MAX_HISTORY_MESSAGES = 40  # 历史窗口消息上限
HISTORY_DROP_STEP = 10  # 窗口裁剪步长


def _row(role: str, body: dict[str, Any], seq: int = 1) -> HistoryRow:
    """构造测试用历史消息行。

    Args: role, body, seq。
    """
    return HistoryRow(role=role, seq=seq, content_json=body)


def _seq_rows(count: int) -> list[HistoryRow]:
    """构造按序号递增的测试历史消息列表。

    Args: count。
    """
    return [
        _row(
            "user" if index % 2 else "assistant",
            {"text": f"第 {index} 句"},
            seq=index,
        )
        for index in range(1, count + 1)
    ]


def test_the_two_halves_cover_every_row_exactly_once() -> None:
    """验证折叠区与窗口区拼接后完整覆盖原消息且无重复遗漏。"""
    rows = _seq_rows(MAX_HISTORY_MESSAGES + 15)
    dropped, kept = history.split(rows, MAX_HISTORY_MESSAGES)

    assert [one.seq for one in [*dropped, *kept]] == [one.seq for one in rows]


def test_nothing_drops_while_the_session_is_short() -> None:
    """验证消息数未超上限时不产生折叠数据。"""
    rows = _seq_rows(4)
    dropped, kept = history.split(rows, MAX_HISTORY_MESSAGES)

    assert dropped == []
    assert len(kept) == 4


def test_active_request_is_retained_once_without_images() -> None:
    """验证有效用户请求仅保留一次且过滤图片占位内容。"""
    rows = [
        _row("user", {"text": "只查设备 A17，禁止保存"}, seq=1),
        _row("user", {"text": history.IMAGE_PLACEHOLDER}, seq=2),
        _row("assistant", {"text": "正在查询"}, seq=3),
    ]
    recent = history.replay(rows[1:])
    retained = history.with_user_requests(rows, recent)
    assert retained[0].content == "只查设备 A17，禁止保存"
    assert retained[1:] == recent
    assert history.with_user_requests(rows, retained) == retained
    assert len(recent) == 2


def test_user_requests_are_retained_in_order_without_tool_history() -> None:
    """验证在无工具历史时按序号顺序保留用户请求。"""
    rows = [
        _row("user", {"text": "旧要求"}, seq=1),
        _row("user", {"text": "改查设备 B18"}, seq=2),
    ]
    retained = history.with_user_requests(rows[::-1], [])
    assert [one.content for one in retained] == ["旧要求", "改查设备 B18"]
    assert history.with_user_requests([], retained) == retained
    assert (
        history.with_user_requests(
            [_row("user", {"text": history.IMAGE_PLACEHOLDER})], []
        )
        == []
    )


def test_retained_requests_respect_count_and_character_budgets() -> None:
    """验证保留的用户请求受条数与字符预算上限约束。"""
    rows = [_row("user", {"text": str(n)}, seq=n) for n in range(60)]
    kept = history.with_user_requests(rows, [])
    assert [one.content for one in kept] == [str(n) for n in range(20, 60)]
    large = "用户要求" * 1600
    rows = [
        _row("user", {"text": large}, seq=1),
        _row("user", {"text": large + "新的"}, seq=2),
    ]
    assert [one.content for one in history.with_user_requests(rows, [])] == [
        large + "新的"
    ]


def test_latest_request_is_never_silently_truncated() -> None:
    """验证最新一条超长用户请求不会被静默截断。"""
    request = "用户要求" * 4000
    rows = [_row("user", {"text": request}, seq=1)]
    assert [one.content for one in history.with_user_requests(rows, [])] == [
        request
    ]


def test_the_orphan_tool_replies_go_to_the_folded_half() -> None:
    """验证切点处的孤儿工具回执归入折叠区而非丢弃。"""
    rows = [
        _row("user", {"text": "问"}, seq=1),
        _row("assistant", {"text": "调工具"}, seq=2),
        _row("tool", {"text": "回执"}, seq=3),
        _row("user", {"text": "继续"}, seq=4),
        _row("assistant", {"text": "好"}, seq=5),
    ]
    dropped, kept = history.split(rows, 3, step=1)

    assert [one.seq for one in dropped] == [1, 2, 3]
    assert [one.seq for one in kept] == [4, 5]


def test_the_fold_boundary_holds_still_inside_one_step() -> None:
    """验证同一裁剪步长内折叠边界保持稳定。"""
    over = MAX_HISTORY_MESSAGES + 1
    edges = {
        history.split(_seq_rows(count), MAX_HISTORY_MESSAGES)[1][0].seq
        for count in range(over, over + HISTORY_DROP_STEP)
    }

    assert len(edges) == 1


def test_a_user_message_round_trips() -> None:
    """验证用户消息经存储编解码后内容一致。"""
    role, body = history.to_content(HumanMessage(content="你好"))
    assert role == "user"
    back = history.to_message(_row(role, body))
    assert back.content == "你好"


def test_an_assistant_message_keeps_its_tool_calls() -> None:
    """验证助手消息经存储编解码后保留工具调用标识。"""
    reply = AIMessage(
        content="",
        tool_calls=[{"name": "points.search", "args": {}, "id": "c1"}],
    )
    role, body = history.to_content(reply)
    back = history.to_message(_row(role, body))
    assert isinstance(back, AIMessage)
    assert [call["id"] for call in back.tool_calls] == ["c1"]


def test_a_tool_message_keeps_the_call_it_answers() -> None:
    """验证工具消息经存储编解码后保留对应的调用标识。"""
    role, body = history.to_content(
        ToolMessage(content="结果", tool_call_id="c1")
    )
    back = history.to_message(_row(role, body))
    assert isinstance(back, ToolMessage)
    assert back.tool_call_id == "c1"


def test_replay_orders_by_sequence_not_by_insertion() -> None:
    """验证消息重放按序号而非输入顺序排列。"""
    rows = [
        _row("user", {"text": "第二句"}, seq=2),
        _row("user", {"text": "第一句"}, seq=1),
    ]
    assert [m.content for m in history.replay(rows)] == ["第一句", "第二句"]


def test_a_row_with_nothing_in_it_still_replays() -> None:
    """验证内容为空的历史行仍可安全重放。"""
    back = history.to_message(_row("assistant", {}))
    assert back.content == ""


def test_window_takes_the_most_recent_slice() -> None:
    """验证窗口截取返回最近的指定条数消息。"""
    rows = [_row("user", {"text": f"m{i}"}, seq=i) for i in range(1, 11)]
    kept = history.window(rows, 3, step=1)
    assert [one.seq for one in kept] == [8, 9, 10]


def test_window_drops_a_whole_step_at_a_time() -> None:
    """验证历史窗口按完整步长成批推进起始位置。"""
    rows = [_row("user", {"text": f"m{i}"}, seq=i) for i in range(1, 21)]
    starts = {
        history.window(rows[:count], 10, step=5)[0].seq
        for count in range(11, 16)
    }
    assert starts == {6}
    assert history.window(rows[:16], 10, step=5)[0].seq == 11


def test_window_never_empties_when_the_step_overshoots_the_limit() -> None:
    """验证步长大于上限时窗口不会为空。"""
    rows = [_row("user", {"text": f"m{i}"}, seq=i) for i in range(1, 6)]
    assert history.window(rows, 3, step=10) != []


def test_window_never_starts_with_an_orphan_tool_message() -> None:
    """验证历史窗口起始位置不包含孤儿工具回执消息。"""
    rows = [
        _row("user", {"text": "绑点"}, seq=1),
        _row("assistant", {"text": "", "tool_calls": []}, seq=2),
        _row("tool", {"tool_call_id": "c1", "text": "结果一"}, seq=3),
        _row("tool", {"tool_call_id": "c2", "text": "结果二"}, seq=4),
        _row("assistant", {"text": "好了"}, seq=5),
    ]
    kept = history.window(rows, 3, step=1)
    assert [one.seq for one in kept] == [5]


def test_window_keeps_a_complete_pair_intact() -> None:
    """验证完整的工具调用与回执消息对会被一同保留。"""
    rows = [
        _row("assistant", {"text": "", "tool_calls": []}, seq=1),
        _row("tool", {"tool_call_id": "c1", "text": "结果"}, seq=2),
        _row("user", {"text": "继续"}, seq=3),
    ]
    kept = history.window(rows, 3, step=1)
    assert [one.seq for one in kept] == [1, 2, 3]


def _asks(call_ids: list[str]) -> AIMessage:
    """构造包含多个工具调用的助手消息。

    Args: call_ids。
    """
    return AIMessage(
        content="",
        tool_calls=[
            {"name": "dashboard.set_geometry", "args": {}, "id": one}
            for one in call_ids
        ],
    )


def test_a_call_that_never_got_an_answer_is_spotted() -> None:
    """验证能够识别尚未收到回执的工具调用标识。"""
    said = [
        HumanMessage(content="排一下版"),
        _asks(["c1", "c2", "c3"]),
        ToolMessage(content="好", tool_call_id="c2"),
    ]

    assert history.unanswered(said) == ("c1", "c3")


def test_a_fully_answered_stretch_has_no_orphans() -> None:
    """验证所有调用均已收到回执时不存在未应答调用。"""
    said = [
        _asks(["c1"]),
        ToolMessage(content="好", tool_call_id="c1"),
        HumanMessage(content="继续"),
    ]

    assert history.unanswered(said) == ()


def test_an_answer_to_a_call_nobody_made_is_ignored() -> None:
    """验证无对应发起记录的孤立工具回执不被计为未应答调用。"""
    said = [ToolMessage(content="好", tool_call_id="c9")]

    assert history.unanswered(said) == ()


def test_the_filler_says_there_was_no_answer() -> None:
    """验证补齐的占位消息明确标示未收到工具回执。"""
    made = history.fillers(("c1",))

    assert len(made) == 1
    one = made[0]
    assert isinstance(one, ToolMessage)
    assert one.tool_call_id == "c1"
    assert "没有回执" in str(one.content)


def test_a_multipart_message_flattens_to_its_text_parts() -> None:
    """验证多段消息转换为存储内容时保留文本片段。"""
    made = history.to_content(
        HumanMessage(
            content=[
                {"type": "text", "text": "看这张"},
                {"type": "image_url", "image_url": {"url": "data:..."}},
            ]
        )
    )

    assert "看这张" in made[1]["text"]


def test_an_image_part_becomes_a_placeholder_not_the_bytes() -> None:
    """验证图片内容转换为存储文本时使用占位符替代原始字节。"""
    made = history.to_content(
        HumanMessage(
            content=[{"type": "image_url", "image_url": {"url": "data:..."}}]
        )
    )

    assert history.IMAGE_PLACEHOLDER in made[1]["text"]


def test_a_reasoning_block_is_dropped_not_mistaken_for_an_image() -> None:
    """验证推理摘要块会被丢弃而不会被误判为图片占位符。"""
    made = history.to_content(
        AIMessage(
            content=[
                {
                    "type": "reasoning",
                    "id": "rs_1",
                    "summary": [{"type": "summary_text", "text": "先查库"}],
                },
                {"type": "text", "text": "上限是 65 ℃。①"},
            ]
        )
    )

    assert made[1]["text"] == "上限是 65 ℃。①"


def test_a_message_that_only_thought_lands_as_empty_text() -> None:
    """验证仅含推理块的工具调用消息存储为空文本并保留调用列表。"""
    made = history.to_content(
        AIMessage(
            content=[
                {"type": "reasoning", "id": "rs_1", "summary": []},
                {"type": "reasoning", "id": "rs_2", "summary": []},
            ],
            tool_calls=[
                {"id": "c1", "name": "kb.search", "args": {"query": "冷却水"}}
            ],
        )
    )

    assert made[1]["text"] == ""
    assert [one["id"] for one in made[1]["tool_calls"]] == ["c1"]


def test_a_budget_of_zero_keeps_the_whole_window() -> None:
    """验证预算为零时不裁剪现有消息窗口。"""
    said = [HumanMessage(content="甲" * 100), AIMessage(content="乙" * 100)]

    assert history.fitted(said, 0) == said


def test_the_oldest_messages_go_first_when_the_budget_is_tight() -> None:
    """验证预算不足时优先移除最早的历史消息。"""
    said = [
        HumanMessage(content="最旧" * 50),
        AIMessage(content="中间" * 50),
        HumanMessage(content="最新" * 10),
    ]

    made = history.fitted(said, 60)

    assert [str(one.content) for one in made] == ["最新" * 10]


def test_a_window_never_starts_with_an_orphan_tool_reply() -> None:
    """验证按预算裁剪后的消息窗口不以孤儿工具回执开头。"""
    said = [
        AIMessage(content="", tool_calls=[_call("kb.search", "c1")]),
        ToolMessage(content="回执" * 40, tool_call_id="c1"),
        HumanMessage(content="接着问"),
    ]

    made = history.fitted(said, 100)

    assert not isinstance(made[0], ToolMessage)


def test_a_call_with_big_arguments_counts_as_big() -> None:
    """验证工具调用参数体积会计入消息预算估算。"""
    small = AIMessage(content="", tool_calls=[_call("kb.search", "c1")])
    big = AIMessage(
        content="",
        tool_calls=[_call("kb.search", "c2", {"query": "甲" * 500})],
    )

    assert history.fitted([big, small], 200) == [small]


def _call(name: str, call_id: str, args: dict[str, Any] | None = None) -> Any:
    """构造测试用工具调用字典。

    Args: name, call_id, args。
    """
    return {
        "name": name,
        "args": args or {},
        "id": call_id,
        "type": "tool_call",
    }
