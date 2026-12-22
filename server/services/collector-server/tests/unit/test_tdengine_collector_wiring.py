"""验证 TDengine 模式下的毒行隔离、容器装配、就绪探针与启动自检契约。"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from pydantic import SecretStr

from collector_server.app import _probes, selfcheck
from collector_server.apps.collect.archive.writer import (
    ArchiveWriter,
    WriterOptions,
)
from collector_server.apps.collect.services import (
    PointHistoryService,
    TdenginePointHistoryStore,
)
from collector_server.container import _build_history_store, build_container
from collector_server.settings import Settings
from collector_server.stream import stream_key
from lib.db import AsyncTdengineClient, TdengineError, TdengineErrorKind

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源 ID
BASE_TS = datetime(2026, 6, 15, 8, 0, 0, tzinfo=UTC)  # 测试基准时刻


async def test_archive_writer_isolates_tdengine_data_error_only(
    archive_stream: Any,
) -> None:
    """验证归档写入器仅对 TDengine 数据错误执行毒行隔离而保留瞬时故障条目。

    Args: archive_stream。
    """

    class _FaultyTdengineStore:
        """对指定毒行抛 TDengine 数据错误，其余正常计数。"""

        def __init__(self, error: Exception) -> None:
            """保存待抛出的目标异常。Args: error。"""
            self.error = error
            self.stored: list[str] = []

        async def store(self, rows: Sequence[dict[str, Any]]) -> int:
            """遇毒丸点位抛预设异常，否则记录点位编码。Args: rows。"""
            if any(row["point_code"] == "poison" for row in rows):
                raise self.error
            self.stored.extend(str(row["point_code"]) for row in rows)
            return len(rows)

    ts_ms = int(BASE_TS.timestamp() * 1000)
    entry_id = archive_stream.load(
        SOURCE_ID,
        [
            {
                "point_code": "good_1",
                "value": 1.0,
                "ts_ms": ts_ms,
                "quality": "good",
            },
            {
                "point_code": "poison",
                "value": 2.0,
                "ts_ms": ts_ms + 1,
                "quality": "good",
            },
            {
                "point_code": "good_2",
                "value": 3.0,
                "ts_ms": ts_ms + 2,
                "quality": "good",
            },
        ],
    )
    data_store = _FaultyTdengineStore(
        TdengineError(
            "超长文本",
            kind=TdengineErrorKind.DATA_ERROR,
            vendor_code=0x2653,
        )
    )
    writer = ArchiveWriter(
        stream=archive_stream,
        store=data_store,
        options=WriterOptions(flush_interval_ms=60_000),
    )
    assert await writer.flush_once() == 2
    assert (writer.written, writer.dropped) == (2, 1)
    assert data_store.stored == ["good_1", "good_2"]
    assert archive_stream.deleted == [(stream_key(SOURCE_ID), (entry_id,))]


@pytest.mark.parametrize(
    "kind",
    [TdengineErrorKind.CONNECTION, TdengineErrorKind.TIMEOUT],
    ids=["connection", "timeout"],
)
async def test_archive_writer_keeps_stream_entries_on_tdengine_transient_error(
    archive_stream: Any,
    history_store: Any,
    kind: TdengineErrorKind,
) -> None:
    """验证 TDengine 连接或超时异常不触发毒行丢弃且条目留在流中待重试。

    Args: archive_stream, history_store, kind。
    """
    ts_ms = int(BASE_TS.timestamp() * 1000)
    archive_stream.load(
        SOURCE_ID,
        [
            {
                "point_code": "outlet_temp",
                "value": 21.5,
                "ts_ms": ts_ms,
                "quality": "good",
            }
        ],
    )
    history_store.error = TdengineError("下游不可达", kind=kind)
    writer = ArchiveWriter(
        stream=archive_stream,
        store=history_store,
        options=WriterOptions(flush_interval_ms=60_000),
    )
    assert await writer.flush_once() == 0
    assert (writer.written, writer.dropped) == (0, 0)
    assert archive_stream.deleted == []


def _tdengine_settings(settings: Settings) -> Settings:
    """构造启用 TDengine 引擎的测试配置。Args: settings。"""
    return settings.model_copy(
        update={
            "timeseries_engine": "tdengine",
            "timeseries_host": "127.0.0.1",
            "timeseries_port": 16041,
            "timeseries_user": "root",
            "timeseries_password": SecretStr("taosdata"),
            "timeseries_db": "dt_ts",
        }
    )


def _dedicated_timescaledb_settings(settings: Settings) -> Settings:
    """构造独立 TimescaleDB 引擎的测试配置。Args: settings。"""
    return settings.model_copy(
        update={
            "timeseries_engine": "timescaledb",
            "timeseries_host": "127.0.0.1",
            "timeseries_port": 5433,
            "timeseries_user": "ts_user",
            "timeseries_password": SecretStr("ts_pass"),
            "timeseries_db": "dt_ts",
        }
    )


async def test_container_and_app_wire_tdengine_store_probes_and_selfcheck(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证 TDengine 模式装配客户端、存储、就绪探针与启动自检。

    Args: settings, monkeypatch。
    """
    container = build_container(_tdengine_settings(settings))
    try:
        assert container.timeseries_database is None
        assert isinstance(container.timeseries_client, AsyncTdengineClient)
        assert isinstance(container.writer._store, TdenginePointHistoryStore)

        probes = _probes(container)
        assert [probe.name for probe in probes] == [
            "postgres",
            "timeseries",
            "redis",
        ]
        assert probes[1].check == container.timeseries_client.ping

        pg_ping = AsyncMock(return_value=True)
        ts_ping = AsyncMock(return_value=True)
        redis_ping = AsyncMock(return_value=True)
        plan_refresh = AsyncMock(return_value=None)
        monkeypatch.setattr(container.database, "ping", pg_ping)
        monkeypatch.setattr(container.timeseries_client, "ping", ts_ping)
        monkeypatch.setattr(container.redis.lease, "ping", redis_ping)
        monkeypatch.setattr(container.plan, "refresh", plan_refresh)

        await selfcheck(container)

        pg_ping.assert_awaited_once()
        ts_ping.assert_awaited_once()
        redis_ping.assert_awaited_once()
        plan_refresh.assert_awaited_once()
    finally:
        assert container.timeseries_client is not None
        await container.timeseries_client.dispose()


async def test_container_and_app_preserve_timescaledb_paths(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单库与独立 TimescaleDB 模式装配、探针与自检行为保持一致。

    Args: settings, monkeypatch。
    """
    single = build_container(settings)
    assert single.timeseries_client is None
    assert single.resolved_timeseries_database is single.database
    assert isinstance(single.writer._store, PointHistoryService)
    assert [probe.name for probe in _probes(single)] == ["postgres", "redis"]

    single_pg = AsyncMock(return_value=True)
    single_redis = AsyncMock(return_value=True)
    monkeypatch.setattr(single.database, "ping", single_pg)
    monkeypatch.setattr(single.redis.lease, "ping", single_redis)
    monkeypatch.setattr(single.plan, "refresh", AsyncMock(return_value=None))
    await selfcheck(single)
    single_pg.assert_awaited_once()

    dedicated = build_container(_dedicated_timescaledb_settings(settings))
    try:
        assert dedicated.timeseries_client is None
        assert dedicated.timeseries_database is not None
        assert dedicated.timeseries_database is not dedicated.database
        assert isinstance(dedicated.writer._store, PointHistoryService)
        assert [probe.name for probe in _probes(dedicated)] == [
            "postgres",
            "timeseries",
            "redis",
        ]

        ded_pg = AsyncMock(return_value=True)
        ded_ts = AsyncMock(return_value=True)
        monkeypatch.setattr(dedicated.database, "ping", ded_pg)
        monkeypatch.setattr(dedicated.timeseries_database, "ping", ded_ts)
        monkeypatch.setattr(
            dedicated.redis.lease, "ping", AsyncMock(return_value=True)
        )
        monkeypatch.setattr(
            dedicated.plan, "refresh", AsyncMock(return_value=None)
        )
        await selfcheck(dedicated)
        ded_pg.assert_awaited_once()
        ded_ts.assert_awaited_once()
    finally:
        assert dedicated.timeseries_database is not None
        await dedicated.timeseries_database.dispose()


def test_build_history_store_raises_when_no_backend_available(
    settings: Settings,
) -> None:
    """验证缺少任何可用时序后端时历史存储构造器显式报错。

    Args: settings。
    """
    with pytest.raises(RuntimeError, match="不支持的时序数据库引擎"):
        _build_history_store(settings, None, None)
