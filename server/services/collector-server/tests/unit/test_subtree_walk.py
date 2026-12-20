"""守子树遍历的层级、分页、时间及节点预算。"""

import asyncio

import pytest

from collector_server.apps.collect.drivers.base import BrowseItem, BrowsePage
from collector_server.apps.collect.services.subtree import (
    DEADLINE_RESERVE_MS,
    walk_subtree,
)
from collector_server.clock import Clock

NOW_MS = 1_767_323_045_000  # 测试基准时间戳
FAR_DEADLINE_MS = NOW_MS + 60_000  # 远期超时截止时间戳


def folder(address: str, *, has_children: bool = True) -> BrowseItem:
    """构造对象节点。

    Args: address, has_children。
    """
    return BrowseItem(
        address=address,
        name=address,
        has_children=has_children,
        is_variable=False,
    )


def tag(address: str) -> BrowseItem:
    """构造变量节点。

    Args: address。
    """
    return BrowseItem(
        address=address, name=address, has_children=False, is_variable=True
    )


class FakeSpace:
    """记录浏览轨迹的固定地址空间替身。"""

    def __init__(self, layers: dict[str | None, list[BrowseItem]]) -> None:
        """初始化地址空间层级数据。

        Args: layers。
        """
        self.layers = layers
        self.asked: list[str | None] = []
        self.failing: set[str | None] = set()

    async def browse(
        self,
        parent: str | None,
        *,
        limit: int = 200,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """分页返回指定父节点下的子节点列表。

        Args: parent, limit, continuation_token。
        """
        self.asked.append(parent)
        if parent in self.failing:
            raise RuntimeError("这一层拉不动")
        items = self.layers.get(parent, [])
        offset = int(continuation_token or 0)
        token = str(offset + limit) if offset + limit < len(items) else None
        return BrowsePage(tuple(items[offset : offset + limit]), token)


def clock_at(*values: int) -> Clock:
    """构造按序列递增返回时间戳的假时钟。

    Args: values。
    """
    remaining = list(values)

    def now() -> int:
        """返回下一个预设时间戳并保留末值。"""
        return remaining.pop(0) if len(remaining) > 1 else remaining[0]

    return now


async def test_a_flat_result_still_says_who_each_item_hangs_under() -> None:
    """验证扁平化遍历结果保留每个节点的父级引用。"""
    space = FakeSpace(
        {
            "ch": [folder("dev"), tag("ch.a")],
            "dev": [tag("dev.x"), tag("dev.y")],
        }
    )

    result = await walk_subtree(
        space.browse,
        "ch",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    assert [(one.parent, one.item.address) for one in result.entries] == [
        ("ch", "dev"),
        ("ch", "ch.a"),
        ("dev", "dev.x"),
        ("dev", "dev.y"),
    ]
    assert result.is_truncated is False


async def test_variables_are_leaves_even_if_they_claim_children() -> None:
    """验证变量节点作为叶子处理且不继续向下展开。"""
    space = FakeSpace({"ch": [tag("ch.a")], "ch.a": [tag("ch.a.EU")]})

    result = await walk_subtree(
        space.browse,
        "ch",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    assert space.asked == ["ch"]
    assert len(result.entries) == 1


async def test_an_empty_folder_yields_nothing_and_is_not_truncated() -> None:
    """验证空目录返回空结果且不标记截断。"""
    space = FakeSpace({"ch": []})

    result = await walk_subtree(
        space.browse,
        "ch",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    assert result.entries == ()
    assert result.is_truncated is False


async def test_a_cycle_does_not_walk_forever() -> None:
    """验证存在环引用的节点图不会重复遍历。"""
    space = FakeSpace({"a": [folder("b")], "b": [folder("a"), tag("b.x")]})

    result = await walk_subtree(
        space.browse,
        "a",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    assert space.asked == ["a", "b"]
    assert [one.item.address for one in result.entries] == ["b", "b.x"]


async def test_a_big_subtree_stops_at_the_node_budget() -> None:
    """验证大型子树在触达节点预算上限后停止并标记截断。"""
    layers = {"ch": [folder(f"dev{index}") for index in range(40)]}
    for index in range(40):
        layers[f"dev{index}"] = [tag(f"dev{index}.t{one}") for one in range(50)]
    space = FakeSpace(layers)

    result = await walk_subtree(
        space.browse,
        "ch",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    variables = [one for one in result.entries if one.item.is_variable]
    assert len(variables) == 1960
    assert len(space.asked) == 41
    assert result.is_truncated is True


async def test_the_callers_deadline_stops_the_walk_before_it_expires() -> None:
    """验证接近调用方截止时间时提前停止遍历并标记截断。"""
    space = FakeSpace({"a": [folder("b")], "b": [tag("b.x")]})
    deadline_ms = NOW_MS + 10_000
    late_ms = deadline_ms - DEADLINE_RESERVE_MS

    result = await walk_subtree(
        space.browse,
        "a",
        deadline_ms=deadline_ms,
        clock=clock_at(NOW_MS, late_ms),
    )

    assert space.asked == ["a"]
    assert result.is_truncated is True


@pytest.mark.parametrize(
    "available_ms", [0, 10], ids=["before-read", "during-read"]
)
async def test_a_deadline_before_any_page_is_a_browse_failure(
    available_ms: int,
) -> None:
    """验证首层读取前或读取中超时会抛出超时异常。

    Args: available_ms。
    """

    async def browse(
        _parent: str | None,
        *,
        limit: int = 200,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """模拟持续阻塞的浏览回调。

        Args: _parent, limit, continuation_token。
        """
        del limit, continuation_token
        await asyncio.Event().wait()
        raise AssertionError("超时后不能继续读取")

    with pytest.raises(TimeoutError):
        await walk_subtree(
            browse,
            "ch",
            deadline_ms=NOW_MS + DEADLINE_RESERVE_MS + available_ms,
            clock=lambda: NOW_MS,
        )


async def test_a_slow_continuation_returns_the_pages_already_read() -> None:
    """验证后续分页超时时返回已读结果并释放续传令牌。"""
    released: list[str] = []

    async def browse(
        parent: str | None,
        *,
        limit: int = 200,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """首层返回分页令牌并在后续调用中阻塞。

        Args: parent, limit, continuation_token。
        """
        del parent, limit
        if continuation_token is None:
            return BrowsePage((tag("first"),), "next")
        await asyncio.Event().wait()
        raise AssertionError("超时后不能继续读取")

    async def release(token: str) -> None:
        """记录被释放的续传令牌。

        Args: token。
        """
        released.append(token)

    async with asyncio.timeout(0.2):
        result = await walk_subtree(
            browse,
            "ch",
            deadline_ms=NOW_MS + DEADLINE_RESERVE_MS + 10,
            clock=lambda: NOW_MS,
            release=release,
        )

    assert [one.item.address for one in result.entries] == ["first"]
    assert result.is_truncated is True
    assert released == ["next"]


async def test_a_dead_first_layer_is_raised_not_swallowed() -> None:
    """验证首层浏览失败会向上抛出异常。"""
    space = FakeSpace({"a": [tag("a.1")]})
    space.failing = {"a"}

    with pytest.raises(RuntimeError):
        await walk_subtree(
            space.browse,
            "a",
            deadline_ms=FAR_DEADLINE_MS,
            clock=lambda: NOW_MS,
        )


async def test_a_dead_branch_only_truncates_the_rest_keeps_walking() -> None:
    """验证单个分支浏览失败仅标记截断而不中断其余分支遍历。"""
    space = FakeSpace(
        {
            "a": [folder("bad"), folder("good")],
            "good": [tag("good.x")],
        }
    )
    space.failing = {"bad"}

    result = await walk_subtree(
        space.browse,
        "a",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    assert [one.item.address for one in result.entries] == [
        "bad",
        "good",
        "good.x",
    ]
    assert result.is_truncated is True


async def test_walking_from_the_root_marks_the_first_layer_as_parentless() -> (
    None
):
    """验证从根节点遍历时首层条目的父级标记为空。"""
    space = FakeSpace({None: [folder("ch")], "ch": [tag("ch.a")]})

    result = await walk_subtree(
        space.browse,
        None,
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
    )

    assert result.entries[0].parent is None
    assert result.entries[1].parent == "ch"


async def test_a_single_large_folder_cannot_bypass_the_node_budget() -> None:
    """验证单个超大目录同样受节点预算上限约束。"""
    space = FakeSpace({"ch": [tag(f"T{index}") for index in range(10_000)]})
    result = await walk_subtree(
        space.browse, "ch", deadline_ms=FAR_DEADLINE_MS, clock=lambda: NOW_MS
    )
    assert len(result.entries) == 2000
    assert result.is_truncated is True


async def test_hitting_the_node_budget_releases_the_unread_page() -> None:
    """验证触达节点预算上限时释放未读分页的续传令牌。"""
    space = FakeSpace({"ch": [tag(f"T{index}") for index in range(10_000)]})
    released: list[str] = []

    async def release(token: str) -> None:
        """记录被释放的续传令牌。

        Args: token。
        """
        released.append(token)

    result = await walk_subtree(
        space.browse,
        "ch",
        deadline_ms=FAR_DEADLINE_MS,
        clock=lambda: NOW_MS,
        release=release,
    )
    assert result.is_truncated is True
    assert "2000" in released
    assert len(space.asked) == 10
