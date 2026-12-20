"""助手工具独占、Codex 推理档、截图校验交接、表格截断、摘要重折与联动事件。"""

import base64
import io
import uuid
import zipfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest
from langchain_core.messages import ToolMessage
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.api.advance import _checked_tool_results
from ai_assistant.apps.chat.api.capabilities import capability_of
from ai_assistant.apps.chat.schemas.advance import (
    AdvanceIn,
    ToolResultIn,
)
from ai_assistant.apps.chat.services import context_summary, model_profiles
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceDeps,
    AdvanceInput,
    ClientToolResult,
    LoadedContext,
    assemble,
)
from ai_assistant.apps.chat.services.perception import vision
from ai_assistant.apps.chat.services.perception.tables import (
    MAX_CELL,
    MAX_TEXT_CHARS,
    UnsupportedTable,
    parse_table,
    to_text,
)
from ai_assistant.apps.chat.services.tools.providers.client_specs import (
    core as core_specs,
)
from ai_assistant.apps.chat.services.tools.providers.client_specs import (
    interaction as interaction_specs,
)
from ai_assistant.llm.ports import ModelChoice
from ai_assistant.llm.registry import ModelRegistry
from lib.errors import ValidationFailed
from llmcore import (
    CodexOAuthAdapter,
    ModelCatalog,
    ProviderSpec,
    TokenSource,
)
from llmcore.memory import HistoryRow, Summary

# 合法 1x1 PNG 像素用于测试数据 URI 规范化
_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def test_user_ask_is_exclusive_and_write_interaction_allows_roam() -> None:
    """验证 user.ask 独占标记与交互写入事件枚举包含 roamComplete。"""
    ask_spec = next(
        spec for spec in core_specs.CLIENT_SPECS if spec.name == "user.ask"
    )
    assert ask_spec.is_exclusive is True

    write_spec = next(
        spec
        for spec in interaction_specs.INTERACTION_SPECS
        if spec.name == "dashboard.write_interaction"
    )
    event_schema = cast(
        dict[str, Any],
        cast(dict[str, Any], write_spec.parameters["properties"])["event"],
    )
    assert "roamComplete" in event_schema["enum"]


async def test_codex_default_effort_propagates_to_defaults_and_caps() -> None:
    """验证 Codex 供应商默认推理强度透传到默认配置与能力输出。"""
    adapter = CodexOAuthAdapter(
        id="codex-pro",
        label="Codex Pro",
        models=("gpt-5.4",),
        default_effort="high",
        timeout_s=30.0,
        tokens=cast(TokenSource, object()),
        originator="test",
        efforts=("low", "medium", "high"),
    )

    class _StubRegistry(ModelRegistry):
        """提供固定 Codex 供应商与目录的桩注册表。"""

        def __init__(self) -> None:
            """初始化桩注册表。"""

        async def refresh(self) -> None:
            """执行空刷新。"""
            return None  # noqa: RET501

        def adapters(self) -> tuple[CodexOAuthAdapter, ...]:
            """返回预设的适配器元组。"""
            return (adapter,)

        def _catalog(self) -> ModelCatalog:
            """返回含单一 Codex 供应商的模拟目录。"""
            return ModelCatalog(
                providers=(
                    ProviderSpec(
                        id="codex-pro",
                        name="Codex Pro",
                        kind="codex_oauth",
                        is_enabled=True,
                        base_url="",
                        api_key="",
                        models=(),
                        options={"default_effort": "high"},
                    ),
                ),
                assignments=(),
            )

        def _assigned_chat_id(self) -> str | None:
            """返回预设的聊天模型供应商标识。"""
            return "codex-pro"

    class _ConnectedProbe:
        """始终报告已连接状态的探测桩。"""

        async def status(self, provider: str) -> object:
            """返回已连接状态对象。

            Args: provider。
            """
            del provider

            class _State:
                """表示已连接的状态桩对象。"""

                is_connected = True

            return _State()

    registry = _StubRegistry()
    defaults = await model_profiles.defaults_of(
        registry, _ConnectedProbe(), effort="medium"
    )
    assert defaults.profile == "codex-pro"
    assert defaults.effort == "high"

    listed = await model_profiles.profiles_of(registry, _ConnectedProbe())
    caps = capability_of(registry, listed, "medium")
    assert caps.default_model_id == "codex-pro"
    assert caps.default_effort == "high"


def test_advance_validates_tool_images_and_keeps_handoff_text() -> None:
    """验证推进校验工具回执截图类型并保留交接提示文本。"""
    svg_uri = (
        "data:image/svg+xml;base64,"
        + base64.b64encode(b"<svg><script>alert(1)</script></svg>").decode()
    )
    bad_payload = AdvanceIn(
        surface_kind="dashboard-editor",
        tool_results=[ToolResultIn(call_id="c1", output=svg_uri)],
    )
    with pytest.raises(ValidationFailed):
        _checked_tool_results(bad_payload)

    mislabeled_uri = (
        "data:image/jpeg;base64," + base64.b64encode(_TINY_PNG).decode()
    )
    ok_payload = AdvanceIn(
        surface_kind="dashboard-editor",
        tool_results=[ToolResultIn(call_id="c1", output=mislabeled_uri)],
    )
    checked = _checked_tool_results(ok_payload)
    assert str(checked[0].output).startswith("data:image/png;base64,")

    rows = [
        HistoryRow(seq=1, role="user", content_json={"text": "看看画布"}),
        HistoryRow(
            seq=2,
            role="assistant",
            content_json={
                "text": "",
                "tool_calls": [
                    {"id": "c1", "name": "dashboard.screenshot", "args": {}}
                ],
            },
        ),
        HistoryRow(
            seq=3,
            role="tool",
            content_json={"tool_call_id": "c1", "text": vision.PLACEHOLDER},
        ),
    ]
    turn_input = AdvanceInput(
        surface_kind="dashboard-editor",
        tool_results=[ClientToolResult(call_id="c1", output=checked[0].output)],
    )
    assembled = assemble(payload=turn_input, rows=rows, plan=None)
    tool_messages = [m for m in assembled if isinstance(m, ToolMessage)]
    assert len(tool_messages) == 1
    assert tool_messages[0].content == vision.HANDOFF


def test_corrupt_xlsx_and_csv_cells_and_output_are_bounded() -> None:
    """验证损坏表格报错及 CSV 单元格与文本输出长度上限。"""
    with pytest.raises(UnsupportedTable):
        parse_table("broken.xlsx", b"not-a-zip-file")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("dummy.txt", "hello")
    with pytest.raises(UnsupportedTable):
        parse_table("missing_workbook.xlsx", buf.getvalue())

    big_cell = "A" * 5_000
    csv_lines = ["col1,col2"] + [f"{big_cell},{big_cell}" for _ in range(150)]
    parsed = parse_table("huge.csv", "\n".join(csv_lines).encode("utf-8"))
    assert all(len(cell) <= MAX_CELL for cell in parsed.columns)
    assert all(len(cell) <= MAX_CELL for row in parsed.rows for cell in row)
    rendered = to_text(parsed)
    assert len(rendered) <= MAX_TEXT_CHARS + 100


async def test_summary_refolds_after_switching_model_profile() -> None:
    """验证切换模型档位后不复用旧摘要并重新折叠历史。"""
    rows = [
        HistoryRow(
            seq=seq,
            role="user" if seq % 2 == 1 else "assistant",
            content_json={"text": f"历史消息 {seq} " + "内容" * 20},
        )
        for seq in range(1, 65)
    ]
    old_summary = Summary(
        text="旧模型摘要",
        through_seq=45,
        model="old-profile/old-model",
    )
    seen_calls: list[tuple[int, Summary | None]] = []

    class _StubSummarizer:
        """记录调用参数并返回新模型摘要的桩摘要器。"""

        async def fold(
            self,
            fold_rows: list[HistoryRow],
            through: int,
            previous: Summary | None,
        ) -> Summary:
            """记录本次折叠输入并返回新摘要。

            Args: fold_rows, through, previous。
            """
            seen_calls.append((len(fold_rows), previous))
            return Summary(
                text="新模型摘要",
                through_seq=through,
                model="new-profile/new-model",
            )

    @asynccontextmanager
    async def _noop_sessions() -> AsyncIterator[AsyncSession]:
        """产出空操作模拟数据库会话。"""

        class _FakeSession:
            """忽略执行调用的模拟会话。"""

            async def execute(
                self, *_args: object, **_kwargs: object
            ) -> object:
                """忽略 SQL 执行并返回占位对象。

                Args: _args, _kwargs。
                """
                return object()

        yield cast(AsyncSession, _FakeSession())

    deps = AdvanceDeps(
        sessions=_noop_sessions,
        model=cast(Any, object()),
        server_tools=cast(Any, object()),
        summarizer=lambda _profile: cast(Any, _StubSummarizer()),
        context_tokens=10_000,
    )
    loaded = LoadedContext(
        rows=rows,
        plan=None,
        summary=old_summary,
        choice=ModelChoice(kind="chat", profile="new-profile"),
    )
    result = await context_summary.summary_of(deps, uuid.uuid4(), loaded)
    assert result is not None
    assert result.text == "新模型摘要"
    assert len(seen_calls) == 1
    row_count, passed_previous = seen_calls[0]
    assert row_count > 0
    assert passed_previous is None
