"""负责按发布拍次原子排空台账脏集合并向多个发布链路扇出。"""

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Protocol

from lib.logging import get_logger
from platform_server.apps.dataset.services.dirty import DIRTY_TABLES_KEY

_logger = get_logger("platform.dataset.dirty_feed")

DEFAULT_POP_BATCH = 500  # 单拍原子弹出脏台账编码上限


class SetPopper(Protocol):
    """定义从集合原子弹出成员的最小协议。"""

    async def pop_set(self, key: str, *, count: int = 100) -> list[str]:
        """从指定集合弹出至多指定数量的成员。Args: key, count。"""
        ...


class DirtyConsumer(Protocol):
    """定义发布链路消费待处理脏台账编码的最小协议。"""

    def take(self, consumer: str) -> frozenset[str]:
        """取出指定消费方尚未处理的脏台账编码集合。Args: consumer。"""
        ...


@dataclass
class DatasetDirtyFeed:
    """每拍原子拉取脏台账编码并缓存给各消费链路独立取用。"""

    popper: SetPopper
    consumers: tuple[str, ...] = ("dashboard", "dataset")
    key: str = DIRTY_TABLES_KEY
    batch_size: int = DEFAULT_POP_BATCH
    _pending: dict[str, set[str]] = field(
        default_factory=dict[str, set[str]], init=False
    )

    def __post_init__(self) -> None:
        """初始化各注册消费方的待取队列。"""
        for name in self.consumers:
            self._pending[name] = set()

    async def drain(self) -> frozenset[str]:
        """原子弹出当前脏台账集合并扇出到各消费链路缓冲区。"""
        try:
            popped = await self.popper.pop_set(self.key, count=self.batch_size)
        except Exception as error:
            _logger.warning(
                "dataset_dirty_drain_failed",
                "拉取台账脏信号失败，本拍仅靠兜底轮次收敛",
                error_type=type(error).__name__,
            )
            return frozenset()
        codes = frozenset(code for code in popped if code)
        if codes:
            self.enqueue(codes)
        return codes

    def enqueue(self, codes: Iterable[str]) -> None:
        """将一组台账编码注入全部消费方缓冲区。Args: codes。"""
        for bucket in self._pending.values():
            bucket.update(codes)

    def take(self, consumer: str) -> frozenset[str]:
        """取出并清空指定消费方累积的脏台账编码集合。Args: consumer。"""
        bucket = self._pending.get(consumer)
        if not bucket:
            return frozenset()
        taken = frozenset(bucket)
        bucket.clear()
        return taken

    def clear(self) -> None:
        """清空全部消费方的本地脏信号缓存。"""
        for bucket in self._pending.values():
            bucket.clear()
