"""本地 HTTP 端点与真实 Redis、Timescale 采集管道夹具。"""

import asyncio
import json
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from uuid import UUID, uuid4

from redis.asyncio import Redis
from sqlalchemy import text

from collector_server.apps.collect.archive.buffer import (
    ArchiveBuffer,
    ArchiveOptions,
)
from collector_server.apps.collect.archive.writer import (
    ArchiveWriter,
    WriterOptions,
)
from collector_server.apps.collect.drivers.base import ValueSink
from collector_server.apps.collect.runtime.session import SourceStatus
from collector_server.apps.collect.runtime.sink import SnapshotSink, fan_out
from collector_server.apps.collect.services import PointHistoryService
from collector_server.clock import Clock
from collector_server.lease import RedisLease
from collector_server.snapshot import RedisSnapshotStore
from collector_server.stream import RedisArchiveStream, stream_key
from collectwire import CollectPlan, PlanPoint, PlanSource, snapshot_key
from lib.db import Database
from timeseries import Quality, read_value

TOKEN = "http-test-token"  # 测试用鉴权令牌
BASE_MS = 1_787_544_300_000  # 测试基准时间戳（毫秒）


@dataclass
class ManualClock:
    """提供可手动推进时间戳的测试时钟。"""

    now_ms: int = BASE_MS

    def __call__(self) -> int:
        """返回当前时钟毫秒时间戳。"""
        return self.now_ms


@dataclass(frozen=True)
class Request:
    """记录本地测试端点收到的请求摘要。"""

    method: str
    target: str
    headers: dict[str, str]


@dataclass
class HttpEndpoint:
    """提供校验令牌并返回预置响应的本地 HTTP 测试端点。"""

    payloads: Sequence[object]
    url: str = ""
    requests: list[Request] = field(default_factory=list[Request])

    async def handle(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        """处理单次 HTTP 请求并按鉴权结果返回响应。

        Args: reader, writer。
        """
        try:
            raw = await reader.readuntil(b"\r\n\r\n")
            lines = raw.decode("ascii").split("\r\n")
            method, target, _ = lines[0].split(" ")
            headers = {
                name.lower(): value.strip()
                for line in lines[1:]
                if ":" in line
                for name, value in [line.split(":", maxsplit=1)]
            }
            request = Request(method=method, target=target, headers=headers)
            self.requests.append(request)
            is_authorized = headers.get("authorization") == f"Bearer {TOKEN}"
            payload = self.payloads[
                min(len(self.requests) - 1, len(self.payloads) - 1)
            ]
            body = json.dumps(payload).encode("utf-8")
            status = "200 OK" if is_authorized else "401 Unauthorized"
            response = (
                f"HTTP/1.1 {status}\r\nContent-Type: application/json\r\n"
                f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n"
            ).encode("ascii")
            writer.write(response + body)
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()


@asynccontextmanager
async def local_http(payloads: Sequence[object]) -> AsyncIterator[HttpEndpoint]:
    """启动本地 HTTP 测试端点并在退出时释放监听。

    Args: payloads。
    """
    endpoint = HttpEndpoint(payloads=payloads)
    server = await asyncio.start_server(endpoint.handle, "127.0.0.1", 0)
    endpoint.url = (
        f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/measurements"
    )
    async with server:
        yield endpoint


@dataclass(frozen=True)
class StaticPlan:
    """提供固定采集计划的只读视图。"""

    current: CollectPlan


@dataclass
class ReadyReporter:
    """记录采集源进入在线状态事件的报告器替身。"""

    ready: asyncio.Event = field(default_factory=asyncio.Event)

    async def report(self, status: SourceStatus) -> None:
        """在采集源状态转为在线时触发就绪事件。

        Args: status。
        """
        if status.state == "online":
            self.ready.set()


@dataclass
class ObservedSink:
    """在转发采样值的同时记录已采样事件的接收器包装。"""

    sink: ValueSink
    sampled: asyncio.Event = field(default_factory=asyncio.Event)

    def __call__(
        self, code: str, value: object, ts_ms: int, quality: Quality
    ) -> None:
        """转发单个采样值并标记采样完成事件。

        Args: code, value, ts_ms, quality。
        """
        self.sink(code, value, ts_ms, quality)
        self.sampled.set()


def http_plan(
    source_id: UUID, url: str, points: tuple[PlanPoint, ...]
) -> CollectPlan:
    """构造用于 HTTP 集成测试的采集计划。

    Args: source_id, url, points。
    """
    return CollectPlan(
        version="http-loopback",
        sources=(
            PlanSource(
                source_id=source_id,
                code="http-loopback",
                protocol="http",
                endpoint=url,
                options={"auth_type": "bearer"},
                password=TOKEN,
                read_mode="poll",
                points=points,
            ),
        ),
    )


@dataclass(frozen=True)
class HttpPipeline:
    """封装 HTTP 采集集成测试所需的管道组件与清理操作。"""

    source_id: UUID
    database: Database
    raw: Redis
    snapshots: SnapshotSink
    archives: ArchiveBuffer
    writer: ArchiveWriter
    snapshot_store: RedisSnapshotStore
    archive_stream: RedisArchiveStream

    @property
    def sink(self) -> ValueSink:
        """返回同时写入快照与归档通道的采样接收器。"""
        return fan_out(
            self.snapshots.sink_for(self.source_id),
            self.archives.sink_for(self.source_id),
        )

    async def flush(self) -> None:
        """依次刷新快照、归档缓冲与归档落库任务。"""
        await self.snapshots.flush_once()
        await self.archives.flush_once()
        await self.writer.flush_once()

    async def stored(self) -> list[tuple[str, object, str]]:
        """查询当前数据源已落库的全部历史记录。"""
        async with self.database.session() as session:
            result = await session.execute(
                text(
                    "SELECT point_code, value_num, value_text, quality "
                    "FROM collect.point_history WHERE source_id = :source_id "
                    "ORDER BY ts, point_code"
                ),
                {"source_id": self.source_id},
            )
            return [
                (str(row[0]), read_value(row[1], row[2]), str(row[3]))
                for row in result.all()
            ]

    async def close(self) -> None:
        """清理本轮测试写入的数据并关闭管道连接。"""
        await self.raw.delete(
            snapshot_key(self.source_id), stream_key(self.source_id)
        )
        await self.raw.aclose()
        await self.snapshot_store.close()
        await self.archive_stream.close()
        async with self.database.session() as session:
            await session.execute(
                text(
                    "DELETE FROM collect.point_history "
                    "WHERE source_id = :source_id"
                ),
                {"source_id": self.source_id},
            )


@asynccontextmanager
async def http_pipeline(
    redis_url: str,
    database: Database,
    plan: CollectPlan,
    clock: Clock,
) -> AsyncIterator[HttpPipeline]:
    """创建并托管 HTTP 集成测试所需的完整采集管道。

    Args: redis_url, database, plan, clock。
    """
    lease = RedisLease(
        url=redis_url,
        key=f"collect:test:leader:{uuid4()}",
        token="http-pipeline",
        ttl_s=120,
    )
    snapshot_store = RedisSnapshotStore(url=redis_url, lease=lease)
    stream = RedisArchiveStream(url=redis_url)
    view = StaticPlan(current=plan)
    archives = ArchiveBuffer(
        stream=stream,
        plan=view,
        clock=clock,
        options=ArchiveOptions(
            flush_interval_ms=60_000,
            max_rows=100,
            batch_rows=10,
            stream_maxlen=1000,
        ),
    )
    pipeline = HttpPipeline(
        source_id=plan.sources[0].source_id,
        database=database,
        raw=Redis.from_url(redis_url, decode_responses=True),
        snapshots=SnapshotSink(
            store=snapshot_store, interval_ms=300, ttl_s=60, plan=view
        ),
        archives=archives,
        writer=ArchiveWriter(
            stream=stream,
            store=PointHistoryService(database=database, batch_rows=10),
            options=WriterOptions(flush_interval_ms=60_000),
        ),
        snapshot_store=snapshot_store,
        archive_stream=stream,
    )
    try:
        assert await lease.acquire()
        await archives.flush_once()
        yield pipeline
    finally:
        await pipeline.close()
        await lease.release()
        await lease.close()
