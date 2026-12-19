"""台账子资源写接口的幂等作用域单测：endpoint 须携带目标 table_id。"""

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

TABLE_A = uuid.UUID("0192f0aa-0000-7000-8000-000000000201")
TABLE_B = uuid.UUID("0192f0aa-0000-7000-8000-000000000202")


class _RecordingGate:
    def __init__(self) -> None:
        self.endpoints: list[str] = []

    async def run_once(
        self, *, endpoint: str, model: type[Any], action: Any
    ) -> Any:
        self.endpoints.append(endpoint)
        assert model is not None
        return await action()


async def test_create_column_scopes_idempotency_by_table_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """不同台账共用同一 Idempotency-Key 新增列时端点名必须按 table_id 隔离。"""

    class _StubColumn:
        id = uuid.UUID("0192f0aa-0000-7000-8000-000000000299")

    async def fake_create(
        _session: object, *, table_id: uuid.UUID, payload: object
    ) -> _StubColumn:
        assert table_id in (TABLE_A, TABLE_B)
        assert payload is not None
        return _StubColumn()

    monkeypatch.setattr(column_service, "create_column", fake_create)
    gate = _RecordingGate()
    await dataset_columns.create_column(
        TABLE_A,
        cast(Any, object()),
        cast(Any, object()),
        Response(),
        cast(Any, gate),
    )
    await dataset_columns.create_column(
        TABLE_B,
        cast(Any, object()),
        cast(Any, object()),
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
    """不同台账共用 Idempotency-Key 发起回填时端点名必须按 table_id 隔离。"""

    class _StubJob:
        message = "started"

    async def fake_start(
        _session: object,
        _runner: object,
        *,
        table_id: uuid.UUID,
        payload: object,
    ) -> _StubJob:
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
    """不同台账共用 Idempotency-Key 发起重算时端点名必须按 table_id 隔离。"""

    class _StubJob:
        message = "started"

    async def fake_start(
        _session: object,
        _runner: object,
        *,
        table_id: uuid.UUID,
        payload: object,
    ) -> _StubJob:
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
