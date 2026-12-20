"""验证台账脏信号登记的去重、异常吞没与固定键契约。"""

import pytest

from lib.errors.base import DependencyUnavailable
from platform_server.apps.dataset.services import DIRTY_TABLES_KEY
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from unit.dataset_fakes import FakeSetSink


class BrokenSink:
    """始终抛出不可用异常的测试集合写入桩。"""

    def __init__(self) -> None:
        """初始化调用计数。"""
        self.attempts = 0

    async def add_to_set(self, key: str, *members: str) -> None:
        """记录调用并抛出依赖不可用异常。Args: key, members。"""
        self.attempts += 1
        raise DependencyUnavailable(f"缓存服务暂时不可用：{key} {members}")


async def test_marking_a_table_puts_its_code_in_the_shared_set() -> None:
    """验证报脏会将台账编码写入共享脏集合。"""
    sink = FakeSetSink()

    await DatasetDirtyLog(sink=sink).mark("shift_output")

    assert sink.members(DIRTY_TABLES_KEY) == {"shift_output"}


async def test_marking_the_same_table_twice_leaves_one_member() -> None:
    """验证重复报脏同一台账仅保留一个集合成员。"""
    sink = FakeSetSink()
    log = DatasetDirtyLog(sink=sink)

    await log.mark("shift_output")
    await log.mark("shift_output")

    assert sink.members(DIRTY_TABLES_KEY) == {"shift_output"}


async def test_a_failed_mark_never_escapes() -> None:
    """验证报脏失败不会向调用方抛出异常。"""
    sink = BrokenSink()
    log = DatasetDirtyLog(sink=sink)

    await log.mark("shift_output")

    assert sink.attempts == 1


def test_the_key_is_the_cross_process_contract() -> None:
    """验证跨进程脏集合键名保持固定值。"""
    assert DIRTY_TABLES_KEY == "platform:dataset:dirty"


@pytest.mark.parametrize("code", ["", " "])
async def test_a_blank_code_still_reaches_the_sink(code: str) -> None:
    """验证空白台账编码不会在报脏层被过滤。Args: code。"""
    sink = FakeSetSink()

    await DatasetDirtyLog(sink=sink).mark(code)

    assert sink.members(DIRTY_TABLES_KEY) == {code}
