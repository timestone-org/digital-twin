"""验证摄取任务信封字段编解码、版本校验与投递异常契约。"""

import uuid
from collections.abc import Mapping

from knowledge_server.apps.knowledge.services import ingest_queue
from lib.stream import StreamGroup

DOC = uuid.UUID("00000000-0000-7000-8000-000000000002")  # 测试文档标识
BASE = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 测试知识库标识
TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组


class _Stream:
    """记录已发布消息并支持模拟故障的消息流替身。"""

    def __init__(self, *, is_failing: bool = False) -> None:
        """初始化消息记录与故障开关。

        Args: is_failing。
        """
        self.sent: list[tuple[str, Mapping[str, str]]] = []
        self._is_failing = is_failing

    async def publish(self, stream: str, fields: Mapping[str, str]) -> str:
        """记录消息或按配置模拟发布失败。

        Args: stream, fields。
        """
        if self._is_failing:
            raise RuntimeError("队列此刻不可达")
        self.sent.append((stream, fields))
        return "1-0"


def test_the_envelope_always_carries_a_traceparent() -> None:
    """验证新建摄取信封始终包含链路追踪标识与必填字段。"""
    fields = ingest_queue.new_message(DOC, BASE, DOC).to_fields()
    assert "traceparent" in fields
    assert fields["document_id"] == str(DOC)
    assert fields["base_id"] == str(BASE)
    assert fields["ingest_generation"] == str(DOC)
    assert fields["envelope_version"] == "1"


def test_a_round_trip_keeps_every_field() -> None:
    """验证信封序列化与反序列化完整保留基础字段。"""
    message = ingest_queue.IngestMessage(
        document_id=DOC, base_id=BASE, traceparent="tp"
    )
    assert ingest_queue.decode(message.to_fields()) == message


def test_a_generation_round_trip_keeps_the_fence() -> None:
    """验证信封往返编解码保留摄取代际标识。"""
    message = ingest_queue.IngestMessage(
        document_id=DOC,
        base_id=BASE,
        traceparent="tp",
        generation=DOC,
    )
    assert ingest_queue.decode(message.to_fields()) == message


def test_a_malformed_generation_is_refused() -> None:
    """验证非法代际标识的信封被拒绝解析。"""
    fields = ingest_queue.IngestMessage(DOC, BASE, "tp").to_fields()
    fields["ingest_generation"] = "不是 uuid"
    assert ingest_queue.decode(fields) is None


def test_an_older_envelope_version_is_refused() -> None:
    """验证不兼容的旧版信封被拒绝解析。"""
    fields = dict(ingest_queue.IngestMessage(DOC, BASE, "tp").to_fields())
    fields["envelope_version"] = "0"
    assert ingest_queue.decode(fields) is None


def test_a_malformed_id_is_refused() -> None:
    """验证非法文档标识的信封被拒绝解析。"""
    fields = dict(ingest_queue.IngestMessage(DOC, BASE, "tp").to_fields())
    fields["document_id"] = "不是 uuid"
    assert ingest_queue.decode(fields) is None


def test_a_missing_traceparent_is_refused() -> None:
    """验证缺少链路追踪标识的信封被拒绝解析。"""
    fields = dict(ingest_queue.IngestMessage(DOC, BASE, "tp").to_fields())
    fields["traceparent"] = ""
    assert ingest_queue.decode(fields) is None


async def test_dispatch_puts_the_message_on_the_stream() -> None:
    """验证投递接口将摄取信封写入目标消息流。"""
    stream = _Stream()
    await ingest_queue.dispatch_ingest(
        stream,  # pyright: ignore[reportArgumentType]
        TARGET,
        ingest_queue.new_message(DOC, BASE, DOC),
    )
    assert stream.sent[0][0] == "s"


async def test_a_failed_dispatch_never_raises() -> None:
    """验证投递失败时不会向上抛出异常。"""
    stream = _Stream(is_failing=True)
    await ingest_queue.dispatch_ingest(
        stream,  # pyright: ignore[reportArgumentType]
        TARGET,
        ingest_queue.new_message(DOC, BASE, DOC),
    )
    assert stream.sent == []
