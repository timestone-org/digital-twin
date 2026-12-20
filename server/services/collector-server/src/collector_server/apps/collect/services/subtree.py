"""提供受时间与节点数量预算约束的子树分页遍历能力。"""

import asyncio
from collections import deque
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Protocol

from collector_server.apps.collect.drivers.base import BrowseItem, BrowsePage
from collector_server.clock import Clock, utc_now_ms
from collectwire import DEFAULT_BROWSE_LIMIT, MAX_SUBTREE_ITEMS
from lib.logging import get_logger

_logger = get_logger("collect.subtree")


class Browse(Protocol):
    """定义单层子节点分页浏览回调协议。"""

    async def __call__(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """分页浏览指定父节点下的直接子节点。

        Args: parent, limit, continuation_token。
        """
        ...


Release = Callable[[str], Awaitable[None]]

DEADLINE_RESERVE_MS = 500  # 截止时间预留毫秒数


@dataclass(frozen=True)
class SubtreeEntry:
    """表示子树遍历结果中的单个节点及其父节点引用。"""

    parent: str | None
    item: BrowseItem


@dataclass(frozen=True)
class SubtreeResult:
    """表示一次子树遍历的结果集合与截断状态。"""

    entries: tuple[SubtreeEntry, ...]
    is_truncated: bool


@dataclass
class _Walk:
    """记录单次子树遍历的进度、结果与时间预算。"""

    deadline_ms: int
    clock: Clock
    pending: deque[tuple[str | None, str | None]] = field(
        default_factory=deque[tuple[str | None, str | None]]
    )
    seen: set[str] = field(default_factory=set[str])
    entries: list[SubtreeEntry] = field(default_factory=list[SubtreeEntry])
    expansions: int = 0
    is_truncated: bool = False

    def remaining_s(self) -> float:
        """计算剩余可用遍历时间（秒）。"""
        return (self.deadline_ms - self.clock() - DEADLINE_RESERVE_MS) / 1000

    def absorb(
        self, parent: str | None, children: Sequence[BrowseItem]
    ) -> None:
        """收录当前层子节点并登记后续待展开节点。Args: parent, children。"""
        self.expansions += 1
        for child in children:
            if child.address in self.seen:
                continue
            if len(self.entries) >= MAX_SUBTREE_ITEMS:
                self.is_truncated = True
                break
            self.seen.add(child.address)
            self.entries.append(SubtreeEntry(parent=parent, item=child))
            if not child.is_variable and child.has_children:
                self.pending.append((child.address, None))


async def walk_subtree(
    browse: Browse,
    root: str | None,
    *,
    deadline_ms: int,
    clock: Clock = utc_now_ms,
    release: Release | None = None,
) -> SubtreeResult:
    """从指定根节点逐层遍历并平铺返回子树结果。

    Args: browse, root, deadline_ms, clock, release。
    """
    walk = _Walk(deadline_ms=deadline_ms, clock=clock)
    walk.pending.append((root, None))
    if root is not None:
        walk.seen.add(root)
    try:
        while walk.pending:
            remaining_s = walk.remaining_s()
            if remaining_s <= 0 and walk.expansions == 0:
                raise TimeoutError("子树首层浏览超时")
            if remaining_s <= 0 or len(walk.entries) >= MAX_SUBTREE_ITEMS:
                walk.is_truncated = True
                break
            budget = asyncio.timeout(remaining_s)
            try:
                async with budget:
                    await _advance(walk, browse, release)
            except TimeoutError:
                if not budget.expired() or walk.expansions == 0:
                    raise
                walk.is_truncated = True
                break
    finally:
        if release is not None:
            for _, token in walk.pending:
                if token is not None:
                    await release(token)
    return SubtreeResult(
        entries=tuple(walk.entries), is_truncated=walk.is_truncated
    )


async def _advance(
    walk: _Walk, browse: Browse, release: Release | None
) -> None:
    """拉取并处理单个待展开节点的分页结果。Args: walk, browse, release。"""
    parent, token = walk.pending.popleft()
    try:
        page = await browse(
            parent, limit=DEFAULT_BROWSE_LIMIT, continuation_token=token
        )
        walk.absorb(parent, page.items)
        if page.continuation_token is not None:
            walk.pending.appendleft((parent, page.continuation_token))
    except Exception as error:
        if walk.expansions == 0:
            raise
        _logger.warning(
            "subtree_branch_failed",
            "子树里有一枝没拉回来，按截断处理",
            error_type=type(error).__name__,
        )
        walk.is_truncated = True
    finally:
        if release is not None and token is not None:
            await release(token)
