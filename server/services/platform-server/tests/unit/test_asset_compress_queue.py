"""验证压缩任务信封的编解码、字段校验与派发容错契约。"""

import uuid
from typing import cast

import pytest

from lib.stream import StreamGroup, StreamLike
from platform_server.apps.assets.services import compress_queue

ASSET_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000001")  # 测试素材 ID
TRACE = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"  # 测试链路头


def message() -> compress_queue.CompressMessage:
    """构造测试用压缩任务消息。"""
    return compress_queue.CompressMessage(asset_id=ASSET_ID, traceparent=TRACE)


def test_a_message_survives_a_round_trip() -> None:
    """验证消息编码再解码后内容保持一致。"""
    decoded = compress_queue.decode(message().to_fields())

    assert decoded == message()


def test_the_envelope_carries_the_traceparent() -> None:
    """验证消息信封携带链路传播头。"""
    assert message().to_fields()["traceparent"] == TRACE


def test_a_message_from_a_future_envelope_version_is_refused() -> None:
    """验证未知信封版本的消息被拒绝解析。"""
    fields = dict(message().to_fields())
    fields["envelope_version"] = "2"

    assert compress_queue.decode(fields) is None


@pytest.mark.parametrize("missing", ["asset_id", "traceparent"])
def test_a_message_missing_a_required_field_is_refused(missing: str) -> None:
    """验证缺少必填字段的消息被拒绝解析。Args: missing。"""
    fields = dict(message().to_fields())
    fields[missing] = ""

    assert compress_queue.decode(fields) is None


def test_a_message_with_an_unparseable_id_is_refused() -> None:
    """验证包含非法素材标识的消息被拒绝解析。"""
    fields = dict(message().to_fields())
    fields["asset_id"] = "not-a-uuid"

    assert compress_queue.decode(fields) is None


def test_new_message_stamps_the_current_trace() -> None:
    """验证新建消息自动写入非空链路标识。"""
    fresh = compress_queue.new_message(ASSET_ID)

    assert fresh.asset_id == ASSET_ID
    assert fresh.traceparent != ""


class _BrokenStream:
    """模拟发布恒失败并记录尝试次数的流替身。"""

    def __init__(self) -> None:
        """初始化失败尝试计数器。"""
        self.attempts = 0

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """递增计数并抛出连接异常。Args: stream, fields。"""
        del stream, fields
        self.attempts += 1
        raise RuntimeError("队列不可达")


class _RecordingStream:
    """记录所有已发布消息字段的流替身。"""

    def __init__(self) -> None:
        """初始化已发送消息列表。"""
        self.sent: list[dict[str, str]] = []

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """记录消息字段并返回模拟消息 ID。Args: stream, fields。"""
        del stream
        self.sent.append(dict(fields))
        return "1-1"


TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组


async def test_dispatch_puts_the_message_on_the_stream() -> None:
    """验证派发操作将压缩消息写入目标流。"""
    stream = _RecordingStream()

    await compress_queue.dispatch_compression(
        cast(StreamLike, stream), target=TARGET, message=message()
    )

    assert stream.sent[0]["asset_id"] == str(ASSET_ID)


async def test_dispatch_swallows_queue_failures() -> None:
    """验证队列发布失败时不向外抛出异常。"""
    stream = _BrokenStream()

    await compress_queue.dispatch_compression(
        cast(StreamLike, stream), target=TARGET, message=message()
    )

    assert stream.attempts == 1
