"""验证来源与存储故障经摄取管线后的终态分类与消息确认契约。"""

import uuid
from collections.abc import AsyncGenerator, Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass
from io import BytesIO
from typing import TYPE_CHECKING, Any, cast

import httpx
import pytest
from botocore.exceptions import BotoCoreError, ClientError, ReadTimeoutError
from botocore.response import StreamingBody
from sqlalchemy import Update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.base import Executable
from urllib3 import HTTPConnectionPool
from urllib3.exceptions import ProtocolError as StreamProtocolError
from urllib3.exceptions import ReadTimeoutError as StreamReadTimeout

from knowledge_server.apps.knowledge.models import (
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeSource as SourceRow,
)
from knowledge_server.apps.knowledge.services import ingest_queue
from knowledge_server.apps.knowledge.services.embedding import NullEmbedder
from knowledge_server.apps.knowledge.services.indexing import build_indexes
from knowledge_server.apps.knowledge.services.ingest_pipeline import IngestDeps
from knowledge_server.apps.knowledge.services.ingest_worker import (
    DEFERRED_REASON,
    ConsumerOptions,
    IngestConsumer,
)
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.sources import (
    PLATFORM_KIND,
    UPLOAD_KIND,
    DiscoveredPage,
    KnowledgeSource,
    PlatformSource,
    UploadSource,
)
from lib.db import Database
from lib.errors import AppError
from lib.objectstore import (
    ObjectStat,
    ObjectStore,
    ObjectStoreUnavailable,
    S3ObjectStore,
)
from lib.stream import StreamEntry, StreamGroup, StreamLike

if TYPE_CHECKING:
    from mypy_boto3_s3.client import S3Client

# 测试消费组
TARGET = StreamGroup(stream="test-ingest", group="test", consumer="one")


class _Result:
    """模拟数据库查询单行结果的替身。"""

    rowcount = 1

    def __init__(self, row: KnowledgeDocument | SourceRow | None) -> None:
        """初始化返回行。

        Args: row。
        """
        self.row = row

    def scalar_one_or_none(self) -> KnowledgeDocument | SourceRow | None:
        """返回存储的单行结果或空值。"""
        return self.row


class _Session:
    """模拟来源查询与文档状态更新的数据库会话替身。"""

    def __init__(self, database: "_Database") -> None:
        """绑定所属测试数据库。

        Args: database。
        """
        self.database = database

    async def execute(self, statement: Executable) -> _Result:
        """按语句类型更新文档状态或返回来源行。

        Args: statement。
        """
        if isinstance(statement, Update):
            values = statement.compile().params
            self.database.document.status = str(values["status"])
            self.database.document.failure_reason = str(
                values["failure_reason"]
            )
            return _Result(self.database.document)
        return _Result(self.database.source)


class _Database:
    """维护测试来源与文档终态的数据库替身。"""

    def __init__(self, kind: str = "fixture") -> None:
        """初始化测试来源与待处理文档。

        Args: kind。
        """
        self.source = SourceRow(
            id=uuid.uuid4(), kind=kind, config_json={}, name="来源"
        )
        self.document = KnowledgeDocument(
            id=uuid.uuid4(),
            base_id=uuid.uuid4(),
            source_id=self.source.id,
            external_ref="private-item-ref",
            object_key="private-object-key",
            status="pending",
            failure_reason="",
        )

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """提供绑定内存数据库的会话上下文。"""
        yield cast("AsyncSession", _Session(self))


@dataclass(frozen=True)
class _Source:
    """按配置抛出指定应用异常的来源替身。"""

    error: AppError
    kind: str = "fixture"

    def config_schema(self) -> Mapping[str, Any]:
        """返回空配置结构。"""
        return {}

    async def discover(
        self, config: Mapping[str, Any], cursor: str | None
    ) -> DiscoveredPage:
        """模拟发现阶段抛出预设异常。

        Args: config, cursor。
        """
        del config, cursor
        raise self.error

    async def fetch(self, config: Mapping[str, Any], ref: str) -> RawItem:
        """模拟拉取阶段抛出预设异常。

        Args: config, ref。
        """
        del config, ref
        raise self.error


class _Stream:
    """记录已确认消息并支持单条停止的消息流替身。"""

    def __init__(self, entry: StreamEntry) -> None:
        """初始化待投递消息条目。

        Args: entry。
        """
        self.acked: list[str] = []
        self.entry = entry
        self.stop: Callable[[], None] | None = None

    async def ensure_group(self, target: StreamGroup) -> None:
        """占位初始化消费组。

        Args: target。
        """
        del target

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """占位认领过期消息。

        Args: target, min_idle_ms, count。
        """
        del target, min_idle_ms, count
        return []

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """返回测试消息并触发停止信号。

        Args: target, count, block_ms。
        """
        del target, count, block_ms
        if self.stop is None:
            raise AssertionError("用例必须在运行前接好停止信号")
        self.stop()
        return [self.entry]

    async def touch(self, target: StreamGroup, entry_id: str) -> bool:
        """占位续期消息租约。

        Args: target, entry_id。
        """
        del target, entry_id
        return True

    async def ack_if_owned(self, target: StreamGroup, entry_id: str) -> bool:
        """记录已确认的消息标识。

        Args: target, entry_id。
        """
        del target
        self.acked.append(entry_id)
        return True


class _Store:
    """在读取元信息时模拟临时不可用的对象存储替身。"""

    async def stat(self, key: str) -> ObjectStat | None:
        """模拟对象元信息查询临时失败。

        Args: key。
        """
        del key
        raise ObjectStoreUnavailable("private-store-details")


async def _error(mode: str) -> AppError:
    """触发指定失败模式并返回来源产生的异常。

    Args: mode。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """按故障模式构造响应或抛出超时异常。

        Args: request。
        """
        if mode == "timeout":
            raise httpx.ReadTimeout("private-timeout-details", request=request)
        return httpx.Response(int(mode), text="private-upstream-body")

    async with httpx.AsyncClient(
        base_url="http://platform", transport=httpx.MockTransport(handler)
    ) as client:
        source = PlatformSource(client=client, headers={})
        try:
            await _read_failing_source(source, mode)
        except AppError as error:
            return error
    raise AssertionError("来源应拒绝这次读取")


async def _read_failing_source(source: PlatformSource, mode: str) -> None:
    """按指定模式调用来源读取接口。

    Args: source, mode。
    """
    if mode == "configuration":
        await source.discover({"path": "private-invalid-path"}, None)
        return
    if mode == "fetch":
        await source.fetch({}, "private-item-ref")
        return
    if mode == "store":
        await UploadSource(store=cast("ObjectStore", _Store())).fetch(
            {}, "private-object-key"
        )
        return
    await source.discover({"path": "/private-platform-path"}, None)


@pytest.mark.parametrize(
    ("mode", "reason"),
    [
        ("configuration", "这一路来源的路径没配，或者不是一条平台路径"),
        ("fetch", "这一路来源不支持单独读取原件，请重新同步来源"),
        ("404", "无法读取来源，请检查来源配置后重新同步"),
        ("403", "没有读取平台来源的权限，请联系管理员授权"),
        ("401", "来源读取身份已失效，请重新登录后同步"),
    ],
)
async def test_a_permanent_source_failure_keeps_its_reason_and_is_acked(
    mode: str,
    reason: str,
) -> None:
    """验证永久来源失败记录脱敏原因并确认消息。

    Args: mode, reason。
    """
    database, stream = await _run(mode)
    assert database.document.status == "failed"
    assert database.document.failure_reason == reason
    assert "private-" not in database.document.failure_reason
    assert stream.acked == ["1-0"]


@pytest.mark.parametrize("mode", ["timeout", "503", "store"])
async def test_a_temporary_source_failure_is_left_unacked(mode: str) -> None:
    """验证临时来源失败回退待处理且不确认消息。

    Args: mode。
    """
    database, stream = await _run(mode)
    assert database.document.status == "pending"
    assert database.document.failure_reason == DEFERRED_REASON
    assert stream.acked == []


async def _run(mode: str) -> tuple[_Database, _Stream]:
    """按故障模式执行一次来源摄取流程。

    Args: mode。
    """
    return await _run_source(_Source(error=await _error(mode)), "fixture")


async def _run_source(
    source: KnowledgeSource, kind: str
) -> tuple[_Database, _Stream]:
    """使用指定来源与类型执行一次摄取消费。

    Args: source, kind。
    """
    database = _Database(kind)
    message = ingest_queue.new_message(database.document.id, uuid.uuid4(), None)
    stream = _Stream(StreamEntry(entry_id="1-0", fields=message.to_fields()))
    with ThreadPoolExecutor(max_workers=1) as pool:
        consumer = IngestConsumer(
            database=cast("Database", database),
            stream=cast("StreamLike", stream),
            deps=IngestDeps(
                sources=(source,),
                embedder=NullEmbedder(can_embed=True),
                indexes=build_indexes(dimensions=4),
                pool=pool,
                store=None,
                parse_timeout_s=30.0,
            ),
            options=ConsumerOptions(target=TARGET),
        )
        stream.stop = consumer.stop
        await consumer.run()
    return database, stream


class _TimeoutStream(BytesIO):
    """模拟读取超时的响应流替身。"""

    def read(self, size: int | None = -1) -> bytes:
        """抛出读取超时异常。

        Args: size。
        """
        del size
        raise StreamReadTimeout(
            HTTPConnectionPool("test-pool"),
            "private-endpoint",
            "private-timeout",
        )


class _StorageClient:
    """模拟各类对象存储故障的客户端替身。"""

    def __init__(self, fault: str) -> None:
        """记录要模拟的故障类型。

        Args: fault。
        """
        self.fault = fault

    def head_object(self, **kwargs: Any) -> dict[str, object]:
        """返回对象元信息或抛出预设故障。

        Args: kwargs。
        """
        del kwargs
        if self.fault in ("denied", "503", "unknown", "missing"):
            raise _storage_error(self.fault)
        return {"ContentLength": 5, "ContentType": "text/markdown"}

    def get_object(self, **kwargs: Any) -> dict[str, object]:
        """返回故障响应流或抛出预设故障。

        Args: kwargs。
        """
        del kwargs
        if self.fault not in ("stream-timeout", "stream-reset"):
            raise _storage_error(self.fault)
        raw = (
            _ResetStream() if self.fault == "stream-reset" else _TimeoutStream()
        )
        return {"Body": StreamingBody(raw, 5)}


class _ResetStream(BytesIO):
    """模拟连接重置的响应流替身。"""

    def read(self, size: int | None = -1) -> bytes:
        """抛出连接重置异常。

        Args: size。
        """
        del size
        raise StreamProtocolError(
            "private-reset", ConnectionResetError("private-reset")
        )


def _storage_error(fault: str) -> Exception:
    """构造与故障类型对应的存储异常。

    Args: fault。
    """
    if fault == "read-timeout":
        return ReadTimeoutError(endpoint_url="private-endpoint")
    if fault == "unknown":
        return BotoCoreError()
    code, status = {
        "denied": ("AccessDenied", 403),
        "503": ("ServiceUnavailable", 503),
        "missing": ("NoSuchKey", 404),
    }[fault]
    return ClientError(
        {
            "Error": {"Code": code},
            "ResponseMetadata": {
                "HTTPStatusCode": status,
                "RequestId": "test",
                "HostId": "test",
                "HTTPHeaders": {},
                "RetryAttempts": 0,
            },
        },
        "GetObject",
    )


@pytest.mark.parametrize("kind", [UPLOAD_KIND, PLATFORM_KIND])
@pytest.mark.parametrize(
    "fault",
    [
        "denied",
        "503",
        "read-timeout",
        "stream-timeout",
        "stream-reset",
        "unknown",
        "missing",
    ],
)
async def test_storage_faults_cross_the_real_adapter_source_pipeline_and_worker(
    kind: str, fault: str
) -> None:
    """验证对象存储故障经真实管线后按可恢复性分类处理。

    Args: kind, fault。
    """
    storage = S3ObjectStore(
        cast("S3Client", _StorageClient(fault)), "test-bucket"
    )
    database, stream = await _run_source(UploadSource(storage), kind)
    if fault in ("503", "read-timeout", "stream-timeout", "stream-reset"):
        assert database.document.status == "pending"
        assert database.document.failure_reason == DEFERRED_REASON
        assert stream.acked == []
    else:
        assert database.document.status == "failed"
        assert "private-" not in database.document.failure_reason
        assert database.document.failure_reason == (
            "原件已经不在对象存储里了"
            if fault == "missing"
            else "无法读取原件，请检查对象存储配置或权限后重新解析"
        )
        assert stream.acked == ["1-0"]
