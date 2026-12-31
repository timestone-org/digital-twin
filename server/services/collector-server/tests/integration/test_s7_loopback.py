"""本机纯 Python S7 模拟 PLC 回环测试：验证真实 RFC1006 协议读写隔离。"""

import asyncio
import json
import socket
import struct
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from redis.asyncio import Redis
from snap7 import Server
from snap7.type import SrvArea
from sqlalchemy import text

from collector_server.apps.collect.archive.buffer import (
    ArchiveBuffer,
    ArchiveOptions,
)
from collector_server.apps.collect.archive.writer import (
    ArchiveWriter,
    WriterOptions,
)
from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    PointSpec,
    WriteNotSupported,
)
from collector_server.apps.collect.drivers.s7.driver import S7Driver
from collector_server.apps.collect.runtime.sink import SnapshotSink, fan_out
from collector_server.apps.collect.services import PointHistoryService
from collector_server.lease import RedisLease
from collector_server.snapshot import RedisSnapshotStore
from collector_server.stream import RedisArchiveStream, stream_key
from collectwire import CollectPlan, PlanPoint, PlanSource, snapshot_key
from lib.db import Database


def _loopback_port() -> int:
    """分配一个可用的本机回环端口号。"""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def _start_mock_s7_plc(port: int) -> Server:
    """在指定端口启动模拟 S7 PLC 服务。

    Args: port。
    """
    srv = Server()
    db10 = bytearray(64)
    struct.pack_into(">f", db10, 0, 182.5)
    db10[4] = 0b0000_1000
    struct.pack_into(">h", db10, 6, -42)
    db10[8] = 20
    db10[9] = 6
    db10[10:16] = b"BATCH1"

    db1 = bytearray(32)
    struct.pack_into(">H", db1, 10, 502)

    mk = bytearray(16)
    mk[0] = 0b0000_0001

    srv.register_area(SrvArea.DB, 10, db10)
    srv.register_area(SrvArea.DB, 1, db1)
    srv.register_area(SrvArea.MK, 0, mk)
    srv.start_to("127.0.0.1", port)
    return srv


async def test_s7_loopback_reads_db_v_mk_and_refuses_write() -> None:
    """验证 S7 回环读取各存储区、隔离缺失点位并拒绝写入。"""
    port = _loopback_port()
    srv = _start_mock_s7_plc(port)
    endpoint = f"s7://127.0.0.1:{port}"
    driver = S7Driver(
        connection=DriverConnection(
            endpoint=endpoint,
            options={
                "plc_model": "s7_1500",
                "rack": "0",
                "slot": "1",
                "max_requests_per_cycle": "8",
            },
            is_network_access_enabled=True,
            allowed_endpoints=frozenset({f"127.0.0.1:{port}"}),
        )
    )
    driver.load_points(
        [
            PointSpec("temp", "DB10:0:float32", 1000, "float"),
            PointSpec("running", "DB10:4.3:bool", 1000, "bool"),
            PointSpec("offset_val", "DB10:6:int16", 1000, "int"),
            PointSpec("batch_no", "DB10:8:string[20]", 1000, "string"),
            PointSpec("v_speed", "V:10:uint16", 1000, "int"),
            PointSpec("m_alarm", "M:0.0:bool", 1000, "bool"),
            PointSpec("missing_db", "DB99:0:int16", 1000, "int"),
        ]
    )
    try:
        await asyncio.sleep(0.05)
        await driver.connect()
        await driver.healthcheck()
        samples = await driver.read_many(
            [
                "temp",
                "running",
                "offset_val",
                "batch_no",
                "v_speed",
                "m_alarm",
                "missing_db",
            ]
        )
        assert samples[0] is not None
        assert samples[0][0] == 182.5
        assert samples[1] is not None
        assert samples[1][0] is True
        assert samples[2] is not None
        assert samples[2][0] == -42
        assert samples[3] is not None
        assert samples[3][0] == "BATCH1"
        assert samples[4] is not None
        assert samples[4][0] == 502
        assert samples[5] is not None
        assert samples[5][0] is True
        if samples[6] is None:
            again = await driver.read_many(["missing_db"])
            assert again[0] is not None
            assert again[0][2] == "bad"
        else:
            assert samples[6][2] == "bad"
        await driver.healthcheck()
        with pytest.raises(WriteNotSupported):
            await driver.write("temp", 99.0)
    finally:
        await driver.disconnect()
        srv.stop()
        srv.destroy()


async def test_s7_loopback_tsap_mode_connects_and_reads_v_area() -> None:
    """验证 TSAP 连接模式可正常建连并读取 V 存储区点位。"""
    port = _loopback_port()
    srv = _start_mock_s7_plc(port)
    endpoint = f"s7://127.0.0.1:{port}"
    driver = S7Driver(
        connection=DriverConnection(
            endpoint=endpoint,
            options={
                "plc_model": "s7_200_smart",
                "connection_mode": "tsap",
                "local_tsap": "0100",
                "remote_tsap": "0200",
            },
            is_network_access_enabled=True,
            allowed_endpoints=frozenset({f"127.0.0.1:{port}"}),
        )
    )
    driver.load_points([PointSpec("v_speed", "V:10:uint16", 1000, "int")])
    try:
        await asyncio.sleep(0.05)
        await driver.connect()
        samples = await driver.read_many(["v_speed"])
        assert samples[0] is not None
        assert samples[0][0] == 502
        assert samples[0][2] == "good"
    finally:
        await driver.disconnect()
        srv.stop()
        srv.destroy()


def _plan(source_id: UUID, endpoint: str) -> CollectPlan:
    """构造 S7 回环测试采集计划。

    Args: source_id, endpoint。
    """
    return CollectPlan(
        version="s7-loopback",
        sources=(
            PlanSource(
                source_id=source_id,
                code="s7-loopback",
                protocol="s7",
                endpoint=endpoint,
                read_mode="poll",
                poll_interval_ms=1000,
                options={
                    "plc_model": "s7_1500",
                    "rack": "0",
                    "slot": "1",
                    "max_requests_per_cycle": "8",
                },
                points=(
                    PlanPoint(
                        point_code="temp",
                        address="DB10:0:float32",
                        data_type="float",
                        sampling_interval_ms=1000,
                    ),
                ),
            ),
        ),
    )


@dataclass
class _Pipeline:
    """聚合快照、归档缓冲、落库器及底层存储客户端的测试管线。"""

    snapshots: SnapshotSink
    archives: ArchiveBuffer
    writer: ArchiveWriter
    snapshot_store: RedisSnapshotStore
    archive_stream: RedisArchiveStream
    raw_redis: Redis


def _pipeline(
    redis_url: str,
    database: Database,
    view: Any,
    snapshot_lease: RedisLease,
) -> _Pipeline:
    """组装连接 Redis 与 TimescaleDB 的 S7 采集测试管线。

    Args: redis_url, database, view, snapshot_lease。
    """
    snapshot_store = RedisSnapshotStore(url=redis_url, lease=snapshot_lease)
    archive_stream = RedisArchiveStream(url=redis_url)
    raw_redis = Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
        redis_url, decode_responses=True
    )
    return _Pipeline(
        snapshots=SnapshotSink(
            store=snapshot_store, interval_ms=300, ttl_s=60, plan=view
        ),
        archives=ArchiveBuffer(
            stream=archive_stream,
            plan=view,
            options=ArchiveOptions(
                flush_interval_ms=5000,
                max_rows=100,
                batch_rows=10,
                stream_maxlen=1000,
            ),
        ),
        writer=ArchiveWriter(
            stream=archive_stream,
            store=PointHistoryService(database=database, batch_rows=10),
            options=WriterOptions(flush_interval_ms=5000),
        ),
        snapshot_store=snapshot_store,
        archive_stream=archive_stream,
        raw_redis=raw_redis,
    )


@pytest.mark.requires_postgres
@pytest.mark.requires_redis
async def test_s7_loopback_value_reaches_redis_and_timescale(
    redis_url: str,
    database: Database,
    build_plan_view: Any,
    snapshot_lease: RedisLease,
) -> None:
    """验证 S7 采集值可进入快照与历史表。

    Args: redis_url, database, build_plan_view, snapshot_lease。
    """
    port = _loopback_port()
    source_id = uuid4()
    endpoint = f"s7://127.0.0.1:{port}"
    srv = _start_mock_s7_plc(port)
    driver = S7Driver(
        connection=DriverConnection(
            endpoint=endpoint,
            is_network_access_enabled=True,
            allowed_endpoints=frozenset({f"127.0.0.1:{port}"}),
        )
    )
    driver.load_points([PointSpec("temp", "DB10:0:float32", 1000, "float")])
    pipeline = _pipeline(
        redis_url,
        database,
        build_plan_view(_plan(source_id, endpoint)),
        snapshot_lease,
    )
    sink = fan_out(
        pipeline.snapshots.sink_for(source_id),
        pipeline.archives.sink_for(source_id),
    )
    try:
        await asyncio.sleep(0.05)
        await driver.connect()
        sample = (await driver.read_many(["temp"]))[0]
        assert sample is not None
        value, ts_ms, quality = sample
        assert (value, quality) == (182.5, "good")
        sink("temp", value, ts_ms, quality)
        await pipeline.snapshots.flush_once()
        await pipeline.archives.flush_once()
        await pipeline.writer.flush_once()
        raw = await pipeline.raw_redis.hget(snapshot_key(source_id), "temp")
        assert raw is not None
        assert json.loads(raw) == {
            "value": 182.5,
            "ts_ms": ts_ms,
            "quality": "good",
        }
        async with database.session() as session:
            result = await session.execute(
                text(
                    "SELECT value_num, quality FROM collect.point_history "
                    "WHERE source_id = :source_id AND point_code = 'temp'"
                ),
                {"source_id": str(source_id)},
            )
            assert result.one() == (182.5, "good")
    finally:
        await driver.disconnect()
        srv.stop()
        srv.destroy()
        await pipeline.raw_redis.delete(
            snapshot_key(source_id), stream_key(source_id)
        )
        await pipeline.raw_redis.aclose()
        await pipeline.snapshot_store.close()
        await pipeline.archive_stream.close()
        async with database.session() as session:
            await session.execute(
                text(
                    "DELETE FROM collect.point_history "
                    "WHERE source_id = :source_id"
                ),
                {"source_id": str(source_id)},
            )
