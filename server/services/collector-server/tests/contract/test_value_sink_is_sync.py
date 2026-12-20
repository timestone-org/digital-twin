"""验证 ValueSink 相关回调入口均为同步且无 await 调用的契约。

设计依据见 COLLECT_DESIGN.md §4.1。
"""

import ast
import inspect
from pathlib import Path
from uuid import UUID, uuid4

from collector_server.apps.collect.archive.buffer import ArchiveBuffer
from collector_server.apps.collect.drivers.opcua.notifier import (
    DataChangeNotifier,
)
from collector_server.apps.collect.runtime.sink import (
    SnapshotSink,
    ValueBuffer,
    fan_out,
)

SINKS = (  # 待校验的同步值回调入口
    ValueBuffer.record,
    ArchiveBuffer.record,
    DataChangeNotifier.datachange_notification,
)


def test_every_sink_entry_point_is_a_plain_function() -> None:
    """验证各回调入口均为普通同步函数。"""
    assert not any(inspect.iscoroutinefunction(sink) for sink in SINKS)


def test_no_sink_entry_point_awaits_anything() -> None:
    """验证各回调入口函数体中不包含 await 表达式。"""
    awaited: list[str] = []
    for sink in SINKS:
        tree = ast.parse(inspect.getsource(sink).lstrip())
        awaited.extend(
            sink.__qualname__
            for node in ast.walk(tree)
            if isinstance(node, ast.Await)
        )
    assert awaited == []


def test_the_sink_handed_to_a_driver_is_the_plain_recorder() -> None:
    """验证交付给驱动的快照回调为普通同步函数。"""

    class Store:
        """提供空操作的快照存储假件。"""

        async def write_many(self, *_args: object, **_kwargs: object) -> None:
            """忽略批量写入请求。

            Args: *_args, **_kwargs。
            """
            return None  # noqa: RET501

        lease_token: str | None = None

        async def drop(self, *_args: object, **_kwargs: object) -> None:
            """忽略删除请求。

            Args: *_args, **_kwargs。
            """
            return None  # noqa: RET501

        async def touch(self, *_args: object, **_kwargs: object) -> None:
            """忽略续期请求。

            Args: *_args, **_kwargs。
            """
            return None  # noqa: RET501

        async def retain_fields(
            self,
            _source_id: UUID,
            _point_codes: frozenset[str],
            **_kwargs: object,
        ) -> None:
            """忽略保留字段收敛请求。

            Args: _source_id, _point_codes, **_kwargs。
            """
            return None  # noqa: RET501

        async def ping(self) -> bool:
            """返回存储连通健康结果。"""
            return True

        async def close(self) -> None:
            """关闭空操作存储假件。"""
            return None  # noqa: RET501

    sink = SnapshotSink(store=Store(), interval_ms=300, ttl_s=60).sink_for(
        uuid4()
    )
    assert not inspect.iscoroutinefunction(sink)


def test_the_two_branches_are_fed_from_one_plain_callback() -> None:
    """验证扇出回调可将单次采集值同时分发到两个分支。"""
    seen: list[str] = []
    combined = fan_out(
        lambda code, _value, _ts_ms, _quality: seen.append(f"snapshot:{code}"),
        lambda code, _value, _ts_ms, _quality: seen.append(f"archive:{code}"),
    )
    combined("outlet_temp", 21.5, 1, "good")
    assert seen == ["snapshot:outlet_temp", "archive:outlet_temp"]


def test_the_combined_sink_is_still_a_plain_function() -> None:
    """验证扇出组合后的回调仍为普通同步函数。"""
    combined = fan_out(
        lambda _code, _value, _ts_ms, _quality: None,
        lambda _code, _value, _ts_ms, _quality: None,
    )
    assert not inspect.iscoroutinefunction(combined)


def test_the_contract_is_written_down_where_it_is_declared() -> None:
    """验证驱动基础接口声明中显式记载了零 await 契约。"""
    base = (
        Path(__file__).resolve().parents[2]
        / "src/collector_server/apps/collect/drivers/base.py"
    )
    assert "零 await" in base.read_text(encoding="utf-8")
