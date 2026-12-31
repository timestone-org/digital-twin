"""验证会话历史摘要的复用、重折、输入裁剪与失败降级契约。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from openai import APIConnectionError

from ai_assistant.apps.chat.models import ChatMessage
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceDeps,
    AdvanceInput,
    ClientToolResult,
    LoadedContext,
    _summary_of,
    assemble,
)
from ai_assistant.llm import GuardedModel, ModelChoice
from ai_assistant.settings import MAX_HISTORY_MESSAGES
from lib.resilience import CircuitBreaker
from llmcore.memory import HistoryRow, Summary, history, summarize
from llmcore.testing import NullSummarizer, ScriptedChat
from unit.summarize_fakes import RecordingSession, RecordingSummarizer

STAMP = "default:summary"  # 测试用摘要模型标识


def _row(role: str, text: str, seq: int) -> ChatMessage:
    """构造单条聊天历史消息样本。

    Args: role, text, seq。
    """
    return ChatMessage(
        session_id=uuid.uuid4(), seq=seq, role=role, content_json={"text": text}
    )


def _talk(count: int, *, start: int = 1) -> list[ChatMessage]:
    """构造交替角色的多条聊天历史消息样本。

    Args: count, start。
    """
    return [
        _row("user" if index % 2 else "assistant", f"第 {index} 句", index)
        for index in range(start, start + count)
    ]


def _model(reply: str = "折好的那一段", error: Exception | None = None):
    """构造返回固定文本或抛出指定异常的受保护模拟模型。

    Args: reply, error。
    """
    chat = ScriptedChat(reply=AIMessage(content=reply), error=error)

    async def source(_choice: ModelChoice):
        """返回预设的模拟对话模型实例。

        Args: _choice。
        """
        return chat

    return GuardedModel(source=source, breaker=CircuitBreaker(name="test"))


class TestReuse:
    """验证摘要按边界与模型标识决定复用或重折。"""

    def test_the_same_step_keeps_the_stored_summary_verbatim(self) -> None:
        """验证边界与模型标识未变时直接复用既有摘要。"""
        stored = Summary(through_seq=20, text="旧的那段", model=STAMP)
        assert summarize.reuse(stored, 20, STAMP) is stored

    def test_crossing_a_step_asks_for_a_refold(self) -> None:
        """验证边界推进到新台阶时要求重新折叠摘要。"""
        stored = Summary(through_seq=20, text="旧的那段", model=STAMP)
        assert summarize.reuse(stored, 30, STAMP) is None

    def test_a_different_model_asks_for_a_refold(self) -> None:
        """验证摘要模型标识变化时要求重新折叠摘要。"""
        stored = Summary(through_seq=20, text="旧的那段", model="codex:summary")
        assert summarize.reuse(stored, 20, STAMP) is None

    def test_nothing_stored_asks_for_a_fold(self) -> None:
        """验证无既有摘要时返回空以触发首次折叠。"""
        assert summarize.reuse(None, 20, STAMP) is None


class TestStoredShape:
    """验证持久化摘要记录的反序列化容错行为。"""

    def test_a_well_formed_row_comes_back(self) -> None:
        """验证结构完整的摘要记录可正确解析还原。"""
        got = summarize.stored_of(
            {"through_seq": 12, "text": "一段", "model": STAMP}
        )
        assert got == Summary(through_seq=12, text="一段", model=STAMP)

    @pytest.mark.parametrize(
        "body",
        [
            None,
            "不是对象",
            {"through_seq": "12", "text": "一段"},
            {"through_seq": 12, "text": ""},
            {"text": "少了边界"},
        ],
    )
    def test_a_broken_row_reads_as_nothing(self, body: object) -> None:
        """验证缺字段或类型非法的摘要记录会被解析为空值。

        Args: body。
        """
        assert summarize.stored_of(body) is None


class TestPlacement:
    """验证摘要消息的生成与非用户输入标识。"""

    def test_no_summary_hangs_nothing(self) -> None:
        """验证无摘要时不生成任何注入消息。"""
        assert summarize.messages_of(None) == []

    def test_the_block_says_it_is_not_the_user_speaking(self) -> None:
        """验证摘要消息正文声明其内容并非用户输入并保留原文。"""
        said = summarize.messages_of(
            Summary(through_seq=1, text="一段", model=STAMP)
        )
        assert len(said) == 1
        body = str(said[0].content)
        assert "不是用户说的话" in body
        assert "一段" in body


class TestFoldInput:
    """验证摘要折叠输入的增量范围、角色过滤与长度裁剪。"""

    def test_only_rows_after_the_previous_boundary_go_in(self) -> None:
        """验证增量折叠仅包含既有摘要及其边界之后的新消息。"""
        previous = Summary(through_seq=5, text="更早的结论", model=STAMP)
        body = summarize._fold_input(_talk(10), previous)
        assert "更早的结论" in body
        assert "第 1 句" not in body
        assert "第 6 句" in body

    def test_the_first_fold_takes_everything_dropped(self) -> None:
        """验证无既有摘要时输入包含全部待折叠消息且不含已有摘要标题。"""
        body = summarize._fold_input(_talk(4), None)
        assert "第 1 句" in body
        assert "已有摘要" not in body

    def test_tool_messages_do_not_go_in(self) -> None:
        """验证工具回执消息不会进入摘要折叠输入。"""
        rows = [*_talk(2), _row("tool", "工具回执", 3)]
        assert "工具回执" not in summarize._fold_input(rows, None)

    def test_an_empty_stretch_folds_to_nothing(self) -> None:
        """验证无待折叠消息且无既有摘要时折叠输入为空字符串。"""
        assert summarize._fold_input([], None) == ""

    def test_overflow_trims_the_new_rows_not_the_previous_summary(self) -> None:
        """验证总长超限时优先保留既有摘要并裁剪新增消息。"""
        previous = Summary(through_seq=1, text="更早的结论", model=STAMP)
        rows = [
            _row("user", "开头" * summarize.MAX_FOLD_CHARS, 1),
            _row("user", "最新一句", 2),
        ]
        body = summarize._fold_input(rows, previous)
        assert body.startswith("【已有摘要】\n更早的结论\n\n【新的这一截】\n")
        assert body.endswith("最新一句")
        assert len(body) == summarize.MAX_FOLD_CHARS

    def test_overflow_without_a_previous_summary_keeps_the_tail(self) -> None:
        """验证无既有摘要且超限时保留消息尾部内容并满足上限。"""
        rows = [
            _row("user", "开头" * summarize.MAX_FOLD_CHARS, 1),
            _row("user", "最新一句", 2),
        ]
        body = summarize._fold_input(rows, None)
        assert body.endswith("最新一句")
        assert len(body) == summarize.MAX_FOLD_CHARS

    def test_an_oversized_previous_summary_still_respects_the_cap(self) -> None:
        """验证既有摘要本身超长时最终输入仍严格不超过上限。"""
        previous = Summary(
            through_seq=1, text="结论" * summarize.MAX_FOLD_CHARS, model=STAMP
        )
        body = summarize._fold_input(_talk(3), previous)
        assert body.startswith("【已有摘要】\n结论")
        assert len(body) == summarize.MAX_FOLD_CHARS


class TestModelSummarizer:
    """验证模型摘要器与空摘要器的输出及异常降级契约。"""

    async def test_a_fold_carries_the_boundary_and_the_model_stamp(
        self,
    ) -> None:
        """验证成功折叠的摘要携带正文、边界序号与模型标识。"""
        folded = await summarize.ModelSummarizer(
            model=_model("结论一二三"), profile="default"
        ).fold(_talk(12), through_seq=13, previous=None)
        assert folded is not None
        assert folded.text == "结论一二三"
        assert folded.through_seq == 13
        assert folded.model == STAMP

    async def test_it_folds_on_the_summary_kind_not_the_chat_one(self) -> None:
        """验证模型摘要器使用独立的摘要用途档位。"""
        assert (
            summarize.ModelSummarizer(
                model=_model(), profile="codex"
            ).choice.kind
            == "summary"
        )

    async def test_a_dead_endpoint_folds_to_nothing_instead_of_raising(
        self,
    ) -> None:
        """验证模型端点连接失败时摘要器降级返回空值而非抛异常。"""
        broken = _model(error=APIConnectionError(request=None))  # type: ignore[arg-type]  # 理由：假件只用它的类型分档
        folded = await summarize.ModelSummarizer(
            model=broken, profile="default"
        ).fold(_talk(12), through_seq=13, previous=None)
        assert folded is None

    async def test_an_empty_answer_folds_to_nothing(self) -> None:
        """验证模型返回空白文本时摘要器返回空值。"""
        folded = await summarize.ModelSummarizer(
            model=_model("   "), profile="default"
        ).fold(_talk(12), through_seq=13, previous=None)
        assert folded is None

    async def test_the_null_one_never_folds(self) -> None:
        """验证空摘要器始终返回空值而不触发折叠。"""
        got = await NullSummarizer().fold(
            _talk(12), through_seq=13, previous=None
        )
        assert got is None


def _deps(
    folder: RecordingSummarizer, session: RecordingSession
) -> AdvanceDeps:
    """构造绑定模拟摘要器与会话对象的推进依赖集合。

    Args: folder, session。
    """

    @asynccontextmanager
    async def sessions() -> AsyncIterator[Any]:
        """提供预置的模拟数据库会话上下文。"""
        yield session

    return AdvanceDeps(
        sessions=cast("Any", sessions),
        model=_model(),
        server_tools=cast("Any", None),
        summarizer=lambda _profile: cast("Any", folder),
    )


def _loaded(rows: list[ChatMessage], stored: Summary | None) -> LoadedContext:
    """构造包含历史消息与既有摘要的已加载上下文样本。

    Args: rows, stored。
    """
    return LoadedContext(
        rows=rows, plan=None, summary=stored, choice=ModelChoice()
    )


class TestSummaryOrchestration:
    """验证摘要编排的触发条件、持久化与失败回退行为。"""

    async def test_a_short_session_gets_no_summary_at_all(self) -> None:
        """验证未超出窗口的短会话不会触发摘要生成。"""
        folder, session = RecordingSummarizer(None), RecordingSession()
        got = await _summary_of(
            _deps(folder, session), uuid.uuid4(), _loaded(_talk(4), None)
        )
        assert got is None
        assert folder.calls == 0

    async def test_the_same_step_never_calls_the_model(self) -> None:
        """验证处于同一台阶时直接复用摘要而不调用模型或写库。"""
        rows = _talk(MAX_HISTORY_MESSAGES + 12)
        _, kept = history.split(rows, MAX_HISTORY_MESSAGES)
        stored = Summary(through_seq=kept[0].seq, text="旧的", model=STAMP)
        folder, session = RecordingSummarizer(None), RecordingSession()

        got = await _summary_of(
            _deps(folder, session), uuid.uuid4(), _loaded(rows, stored)
        )
        assert got is stored
        assert folder.calls == 0
        assert session.written == []

    async def test_crossing_a_step_refolds_and_persists(self) -> None:
        """验证跨越台阶时携带旧摘要触发增量重折并持久化新结果。"""
        rows = _talk(MAX_HISTORY_MESSAGES + 12)
        _, kept = history.split(rows, MAX_HISTORY_MESSAGES)
        stale = Summary(through_seq=1, text="很旧的", model=STAMP)
        fresh = Summary(through_seq=kept[0].seq, text="新的", model=STAMP)
        folder, session = RecordingSummarizer(fresh), RecordingSession()

        got = await _summary_of(
            _deps(folder, session), uuid.uuid4(), _loaded(rows, stale)
        )
        assert got is fresh
        assert folder.calls == 1
        assert folder.previous is stale
        assert len(session.written) == 1

    async def test_a_failed_fold_falls_back_and_writes_nothing(self) -> None:
        """验证重折失败时回退保留既有摘要且不写入新记录。"""
        rows = _talk(MAX_HISTORY_MESSAGES + 12)
        stale = Summary(through_seq=1, text="很旧的", model=STAMP)
        folder, session = RecordingSummarizer(None), RecordingSession()

        got = await _summary_of(
            _deps(folder, session), uuid.uuid4(), _loaded(rows, stale)
        )
        assert got is stale
        assert session.written == []

    async def test_a_failed_first_fold_leaves_the_turn_without_a_summary(
        self,
    ) -> None:
        """验证首次折叠失败时返回空摘要且回合可继续。"""
        folder, session = RecordingSummarizer(None), RecordingSession()
        got = await _summary_of(
            _deps(folder, session),
            uuid.uuid4(),
            _loaded(_talk(MAX_HISTORY_MESSAGES + 12), None),
        )
        assert got is None

    async def test_summary_of_and_assemble_keep_active_tool_call_and_receipt(
        self,
    ) -> None:
        """验证大工具回执触发摘要后组装上下文仍保留当前工具调用与回执。"""
        big_text = "中" * 18_500
        rows = [
            HistoryRow(
                seq=1, role="user", content_json={"text": "帮我检查大屏"}
            ),
            HistoryRow(
                seq=2,
                role="assistant",
                content_json={
                    "text": "",
                    "tool_calls": [
                        {
                            "id": "c1",
                            "name": "dashboard.read_canvas",
                            "args": {},
                        }
                    ],
                },
            ),
            HistoryRow(
                seq=3,
                role="tool",
                content_json={"tool_call_id": "c1", "text": big_text},
            ),
        ]

        class _DynamicSummarizer:
            """按调用传入边界返回固定摘要文本的桩摘要器。"""

            async def fold(
                self,
                _rows: list[HistoryRow],
                through_seq: int,
                _previous: Summary | None,
            ) -> Summary:
                """返回带实际边界序号的测试摘要。

                Args: _rows, through_seq, _previous。
                """
                return Summary(
                    through_seq=through_seq, text="摘要", model=STAMP
                )

        session = RecordingSession()

        @asynccontextmanager
        async def sessions() -> AsyncIterator[Any]:
            """提供记录写操作的模拟数据库会话。"""
            yield session

        deps = AdvanceDeps(
            sessions=cast("Any", sessions),
            model=_model(),
            server_tools=cast("Any", None),
            summarizer=lambda _profile: cast("Any", _DynamicSummarizer()),
            context_tokens=32_768,
        )
        loaded = LoadedContext(
            rows=rows, plan=None, summary=None, choice=ModelChoice()
        )
        summary = await _summary_of(deps, uuid.uuid4(), loaded)
        assert summary is not None
        assert summary.through_seq == 2

        assembled = assemble(
            payload=AdvanceInput(
                surface_kind="dashboard-editor",
                tool_results=[ClientToolResult(call_id="c1", output=big_text)],
            ),
            rows=rows,
            plan=None,
            summary=summary,
        )
        ai_messages = [
            message
            for message in assembled
            if isinstance(message, AIMessage) and message.tool_calls
        ]
        tool_messages = [
            message for message in assembled if isinstance(message, ToolMessage)
        ]
        assert len(ai_messages) == 1
        assert ai_messages[0].tool_calls[0]["id"] == "c1"
        assert len(tool_messages) == 1
        assert tool_messages[0].tool_call_id == "c1"
        assert tool_messages[0].content == big_text
