"""验证长期记忆工具的归属者隔离、检索能力提示与异常边界契约。"""

from dataclasses import dataclass, field

import pytest

from ai_assistant.apps.chat.services.memory.ports import (
    Hit,
    Knowledge,
    Remembered,
    Scope,
    SearchReport,
)
from ai_assistant.apps.chat.services.tools.providers.memory import (
    MAX_LIMIT,
    MemoryTools,
)
from lib.auth.edge_headers import HEADER_USER_ID
from llmcore.tools.ports import UnknownTool

OWNER = "11111111-1111-4111-8111-111111111111"  # 测试归属者标识


@dataclass
class FakeStore:
    """用于单元测试的长期记忆仓储替身。"""

    can_rank: bool = True
    written: list[Knowledge] = field(default_factory=list[Knowledge])
    asked: list[tuple[str, str, str, int]] = field(
        default_factory=list[tuple[str, str, str, int]]
    )

    async def remember(self, item: Knowledge) -> Remembered:
        """记录写入的知识条目并返回模拟写入结果。

        Args: item。
        """
        self.written.append(item)
        return Remembered(f"id-{len(self.written)}", self.can_rank)

    async def search(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> list[Hit]:
        """记录检索请求并返回模拟命中结果。

        Args: query, scope, owner_id, limit。
        """
        self.asked.append((query, scope, owner_id, limit))
        if not self.can_rank:
            return []
        return [
            Hit(
                id="k1",
                title="口径",
                body="1 号机组",
                score=0.9,
                has_vector=True,
            )
        ]

    async def search_report(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> SearchReport:
        """返回包含命中列表与检索可用状态的报告。

        Args: query, scope, owner_id, limit。
        """
        return SearchReport(
            await self.search(query, scope, owner_id, limit), self.can_rank, ""
        )


def _tools(
    store: FakeStore | None, *, owner: str | None = OWNER
) -> MemoryTools:
    """构造带指定仓储和身份头的记忆工具实例。

    Args: store, owner。
    """
    headers = {} if owner is None else {HEADER_USER_ID: owner}
    return MemoryTools(store=store, headers=headers)


async def test_the_owner_comes_from_the_signed_header_not_the_arguments() -> (
    None
):
    """验证写入归属者仅取自签名身份头而忽略入参值。"""
    store = FakeStore()
    await _tools(store).run(
        "memory.remember",
        {"title": "口径", "body": "正文", "owner_id": "someone-else"},
    )
    assert store.written[0].owner_id == OWNER


async def test_a_request_without_an_identity_header_is_refused() -> None:
    """验证缺少身份头的记忆请求会被拒绝。"""
    with pytest.raises(UnknownTool, match="身份头"):
        await _tools(FakeStore(), owner=None).run(
            "memory.remember", {"title": "口径", "body": "正文"}
        )


async def test_searching_filters_by_the_callers_own_owner_id() -> None:
    """验证检索请求按签名身份头对应的归属者过滤。"""
    store = FakeStore()
    await _tools(store).run("memory.search", {"query": "机组"})
    assert store.asked[0][2] == OWNER


async def test_remembering_without_an_embedder_says_it_is_not_searchable() -> (
    None
):
    """验证未接入嵌入能力时写入结果明确标示暂不可检索。"""
    got = await _tools(FakeStore(can_rank=False)).run(
        "memory.remember", {"title": "口径", "body": "正文"}
    )
    assert isinstance(got, dict)
    assert got["is_searchable"] is False
    assert "检索不到" in str(got["note"])


async def test_remembering_with_an_embedder_says_it_is_searchable() -> None:
    """验证接入嵌入能力时写入结果明确标示可检索。"""
    got = await _tools(FakeStore(can_rank=True)).run(
        "memory.remember", {"title": "口径", "body": "正文"}
    )
    assert isinstance(got, dict)
    assert got["is_searchable"] is True


async def test_an_empty_search_says_why_instead_of_looking_like_nothing() -> (
    None
):
    """验证无嵌入能力导致空结果时附带明确原因说明。"""
    got = await _tools(FakeStore(can_rank=False)).run(
        "memory.search", {"query": "机组"}
    )
    assert isinstance(got, dict)
    assert got["hits"] == []
    assert "没接嵌入档" in str(got["note"])


async def test_the_limit_is_clamped_instead_of_trusted() -> None:
    """验证过大的检索条数上限会被截断到允许最大值。"""
    store = FakeStore()
    await _tools(store).run("memory.search", {"query": "机组", "limit": 999})
    assert store.asked[0][3] == MAX_LIMIT


async def test_a_missing_store_names_itself_instead_of_failing_vaguely() -> (
    None
):
    """验证未接入仓储时抛出明确指明缺失仓储的异常。"""
    with pytest.raises(UnknownTool, match="仓储"):
        await _tools(None).run("memory.search", {"query": "机组"})


async def test_an_unknown_name_is_refused() -> None:
    """验证未知记忆工具名称会被拒绝。"""
    with pytest.raises(UnknownTool):
        await _tools(FakeStore()).run("memory.forget", {})
