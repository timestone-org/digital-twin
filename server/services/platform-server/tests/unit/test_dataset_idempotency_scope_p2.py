"""验证台账子资源写接口的幂等作用域按目标表标识隔离。"""

import uuid
from typing import Any, cast

import pytest
from fastapi import Response

from platform_server.apps.dataset.api import (
    dataset_backfill,
    dataset_columns,
    dataset_recompute,
)
from platform_server.apps.dataset.services import (
    backfill_service,
    column_service,
    recompute_service,
)

TABLE_A = uuid.UUID("0192f0aa-0000-7000-8000-000000000201")  # 测试台账 A 标识
TABLE_B = uuid.UUID("0192f0aa-0000-7000-8000-000000000202")  # 测试台账 B 标识


class _RecordingGate:
    """记录调用端点名的测试幂等门控桩。"""

    def __init__(self) -> None:
        """初始化记录列表。"""
        self.endpoints: list[str] = []

    async def run_once(
        self, *, endpoint: str, model: type[Any], action: Any
    ) -> Any:
        """记录端点名并执行被包装动作。

        Args: endpoint, model, action。
        """
        self.endpoints.append(endpoint)
        assert model is not None
        return await action()


async def test_create_column_scopes_idempotency_by_table_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新增列接口的幂等端点名按台账标识隔离。

    Args: monkeypatch。
    """

    class _StubColumn:
        """模拟新增列返回的最小对象。"""

        id = uuid.UUID("0192f0aa-0000-7000-8000-000000000299")

    class _StubDatasetParts:
        """模拟容器中的台账子部件集合。"""

        latest_cache = None

    class _StubContainer:
        """模拟包含台账缓存的最小容器。"""

        dataset = _StubDatasetParts()

    async def fake_create(
        _session: object,
        *,
        table_id: uuid.UUID,
        payload: object,
        latest_cache: object = None,
    ) -> _StubColumn:
        """模拟创建列服务并返回桩对象。

        Args: _session, table_id, payload, latest_cache。
        """
        assert table_id in (TABLE_A, TABLE_B)
        assert payload is not None
        assert latest_cache is None
        return _StubColumn()

    monkeypatch.setattr(column_service, "create_column", fake_create)
    gate = _RecordingGate()
    await dataset_columns.create_column(
        TABLE_A,
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, _StubContainer()),
        Response(),
        cast(Any, gate),
    )
    await dataset_columns.create_column(
        TABLE_B,
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, _StubContainer()),
        Response(),
        cast(Any, gate),
    )
    assert gate.endpoints == [
        f"create_dataset_column:{TABLE_A}",
        f"create_dataset_column:{TABLE_B}",
    ]


async def test_start_backfill_scopes_idempotency_by_table_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发起回填接口的幂等端点名按台账标识隔离。

    Args: monkeypatch。
    """

    class _StubJob:
        """模拟回填任务返回的最小对象。"""

        message = "started"

    async def fake_start(
        _session: object,
        _runner: object,
        *,
        table_id: uuid.UUID,
        payload: object,
    ) -> _StubJob:
        """模拟发起回填服务并返回桩对象。

        Args: _session, _runner, table_id, payload。
        """
        assert table_id in (TABLE_A, TABLE_B)
        assert payload is not None
        return _StubJob()

    monkeypatch.setattr(backfill_service, "start_backfill", fake_start)
    gate = _RecordingGate()
    await dataset_backfill.start_backfill(
        TABLE_A,
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, gate),
    )
    await dataset_backfill.start_backfill(
        TABLE_B,
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, gate),
    )
    assert gate.endpoints == [
        f"dataset_backfill_start:{TABLE_A}",
        f"dataset_backfill_start:{TABLE_B}",
    ]


async def test_start_recompute_scopes_idempotency_by_table_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发起重算接口的幂等端点名按台账标识隔离。

    Args: monkeypatch。
    """

    class _StubJob:
        """模拟重算任务返回的最小对象。"""

        message = "started"

    async def fake_start(
        _session: object,
        _runner: object,
        *,
        table_id: uuid.UUID,
        payload: object,
    ) -> _StubJob:
        """模拟发起重算服务并返回桩对象。

        Args: _session, _runner, table_id, payload。
        """
        assert table_id in (TABLE_A, TABLE_B)
        assert payload is not None
        return _StubJob()

    monkeypatch.setattr(recompute_service, "start_recompute", fake_start)
    gate = _RecordingGate()
    await dataset_recompute.start_recompute(
        TABLE_A,
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, gate),
    )
    await dataset_recompute.start_recompute(
        TABLE_B,
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, object()),
        cast(Any, gate),
    )
    assert gate.endpoints == [
        f"dataset_recompute_start:{TABLE_A}",
        f"dataset_recompute_start:{TABLE_B}",
    ]
