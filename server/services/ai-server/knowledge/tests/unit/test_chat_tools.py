"""验证知识库对话工具的注册契约、参数校验与范围隔离能力。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import pytest

from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.scope import (
    ALL_BASES,
    BaseOutOfScope,
    BaseScope,
    ScopeBase,
)
from knowledge_server.apps.chat.services.tools import ToolDeps, build_registry
from knowledge_server.apps.chat.services.tools.client import ASK_TOOL
from knowledge_server.apps.chat.services.tools.guides import describe_tool
from knowledge_server.apps.chat.services.tools.knowledge import (
    LIST_BASES,
    READ_CHUNK,
    SEARCH,
    KnowledgeTools,
    search_note,
)
from knowledge_server.apps.knowledge.services import (
    chunk_service,
    library_service,
)
from llmcore.tools.ports import RunsElsewhere, UnknownTool


@dataclass
class _Session:
    """禁止触达数据库的占位会话。"""

    async def execute(self, *_a: Any, **_k: Any) -> Any:
        """拒绝任何数据库执行请求。

        Args: *_a, **_k。
        """
        raise AssertionError("这条用例不该碰库")


@asynccontextmanager
async def _sessions() -> AsyncIterator[_Session]:
    """提供占位会话的异步上下文管理器。"""
    yield _Session()


def _tools(scope: BaseScope = ALL_BASES) -> KnowledgeTools:
    """构造指定知识库范围的工具集合。

    Args: scope。
    """
    return KnowledgeTools(
        sessions=_sessions, strategies=(), scope=scope, ledger=Ledger()
    )


def _scope(*base_ids: uuid.UUID) -> BaseScope:
    """按给定标识列表构造知识库访问范围。

    Args: *base_ids。
    """
    return BaseScope(
        bases=tuple(
            ScopeBase(base_id=one, name=f"库{index}", is_missing=False)
            for index, one in enumerate(base_ids)
        )
    )


def test_the_registry_offers_three_read_tools_and_one_ask() -> None:
    """验证工具注册表按约定顺序暴露全部工具。"""
    made = build_registry(
        ToolDeps(
            sessions=_sessions,
            strategies=(),
            scope=ALL_BASES,
            ledger=Ledger(),
        )
    )

    assert [one.name for one in made.specs] == [
        LIST_BASES,
        SEARCH,
        READ_CHUNK,
        "analysis.compute",
        ASK_TOOL,
        "collect.search_points",
        "collect.watch_point",
        "collect.query_history",
        "diagram.render",
        "chart.render",
    ]


def test_every_knowledge_tool_is_read_only_by_name() -> None:
    """验证知识库工具名称均为只读语义。"""
    names = [one.name for one in _tools().specs()]

    assert all(
        not any(verb in name for verb in ("write", "delete", "create", "sync"))
        for name in names
    )


async def test_the_ask_tool_never_runs_on_the_server() -> None:
    """验证追问工具拒绝在服务端执行。"""
    made = build_registry(
        ToolDeps(
            sessions=_sessions,
            strategies=(),
            scope=ALL_BASES,
            ledger=Ledger(),
        )
    )

    with pytest.raises(RunsElsewhere):
        await made.run(ASK_TOOL, {"question": "哪台", "options": []})


async def test_an_unknown_tool_name_is_refused() -> None:
    """验证未知工具名称会被拒绝。"""
    with pytest.raises(UnknownTool):
        await _tools().run("kb.delete_everything", {})


async def test_search_requires_a_real_uuid_for_the_base() -> None:
    """验证检索工具要求合法的知识库标识并指引先调用列库工具。"""
    with pytest.raises(UnknownTool, match=r"base_id.*kb\.list_bases"):
        await _tools().run(SEARCH, {"base_id": "all", "query": "锅炉"})


async def test_search_requires_a_query() -> None:
    """验证检索工具拒绝空白查询词。"""
    with pytest.raises(UnknownTool, match="query"):
        await _tools().run(
            SEARCH, {"base_id": str(uuid.uuid4()), "query": "   "}
        )


async def test_read_chunk_requires_a_real_uuid() -> None:
    """验证读取片段工具要求合法的片段标识并指引先调用检索工具。"""
    with pytest.raises(UnknownTool, match=r"chunk_id.*kb\.search"):
        await _tools().run(READ_CHUNK, {"chunk_id": "c1"})


async def test_search_outside_the_scope_is_refused_before_touching_the_db() -> (
    None
):
    """验证越界检索会在访问数据库前抛出范围错误。"""
    inside = uuid.uuid4()
    outside = uuid.uuid4()

    with pytest.raises(BaseOutOfScope, match="范围"):
        await _tools(_scope(inside)).run(
            SEARCH, {"base_id": str(outside), "query": "锅炉"}
        )


async def test_search_inside_the_scope_gets_through_to_the_db() -> None:
    """验证范围内的检索会正常进入数据库执行阶段。"""
    inside = uuid.uuid4()

    with pytest.raises(AssertionError, match="不该碰库"):
        await _tools(_scope(inside)).run(
            SEARCH, {"base_id": str(inside), "query": "锅炉"}
        )


async def test_the_default_scope_lets_every_base_through() -> None:
    """验证默认范围允许访问任意知识库。"""
    with pytest.raises(AssertionError, match="不该碰库"):
        await _tools().run(
            SEARCH, {"base_id": str(uuid.uuid4()), "query": "锅炉"}
        )


def test_a_missing_base_stays_in_the_scope() -> None:
    """验证缺失的知识库仍保留在访问范围内。"""
    gone = uuid.uuid4()
    scope = BaseScope(
        bases=(ScopeBase(base_id=gone, name="", is_missing=True),)
    )

    assert scope.allows(gone)
    assert scope.ids() == (gone,)


def test_empty_search_note_guides_retry_and_cross_source_fallback() -> None:
    """验证空检索提示会保留既有说明并引导跨源排查。"""
    assert search_note("已有说明", True, False) == "已有说明"
    degraded = search_note("本次仅作关键词检索", False, False)
    assert "本次仅作关键词检索；" in degraded
    assert "采集点位" in degraded
    complete = search_note("", False, True)
    assert "未命中片段" in complete
    assert "采集点位" not in complete


def test_describe_tool_exposes_failure_recovery_guidance() -> None:
    """验证工具描述接口暴露参数修复与知识库回退指引。"""
    described = describe_tool(_tools().specs(), SEARCH)
    failure = str(described["failure"])
    assert "kb.list_bases" in failure
    assert "kb.search" in failure


async def test_list_bases_note_warns_preview_is_not_exhaustive(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证列库回执提示文档预览非全集且禁止跳过检索。Args: monkeypatch。"""

    async def fake_brief(
        _session: Any, *, limit: int, only_ids: Any
    ) -> tuple[list[Any], int]:
        """返回空库列表以验证回执说明。Args: _session, limit, only_ids。"""
        del _session, limit, only_ids
        return [], 0

    monkeypatch.setattr(library_service, "brief_bases", fake_brief)
    result = await _tools().run(LIST_BASES, {})
    assert "documents_preview" in result["note"]
    assert "非全集" in result["note"]


async def test_read_chunk_missing_guides_retry_with_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证片段缺失报错提示调用方改用检索重新获取标识。Args: monkeypatch。"""

    async def fake_around(_session: Any, _chunk_id: uuid.UUID) -> None:
        """模拟未找到目标知识块。Args: _session, _chunk_id。"""
        del _session, _chunk_id

    monkeypatch.setattr(chunk_service, "read_around", fake_around)
    with pytest.raises(UnknownTool, match=r"kb\.search"):
        await _tools().run(READ_CHUNK, {"chunk_id": str(uuid.uuid4())})
