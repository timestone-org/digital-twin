"""开机抽取分片任务的消息信封编解码与投递服务。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass

from lib.stream import StreamGroup, StreamLike

ENVELOPE_VERSION = "1"  # 消息信封协议版本号

_FIELD_VERSION = "envelope_version"  # 信封版本字段名
_FIELD_BATCH = "batch_id"  # 批次标识字段名
_FIELD_ROOM = "room_id"  # 房间标识字段名
_FIELD_MONTH = "month"  # 月份键字段名
_FIELD_TRACEPARENT = "traceparent"  # 链路追踪上下文头字段名
_FIELD_DISPATCH = "dispatch_id"  # 投递记录标识字段名


@dataclass(frozen=True)
class ShardMessage:
    """单月开机抽取分片任务消息。"""

    batch_id: uuid.UUID
    room_id: uuid.UUID
    month: str
    traceparent: str
    dispatch_id: uuid.UUID | None = None

    def to_fields(self) -> dict[str, str]:
        """将消息序列化为扁平字符串字段字典。"""
        fields = {
            _FIELD_VERSION: ENVELOPE_VERSION,
            _FIELD_BATCH: str(self.batch_id),
            _FIELD_ROOM: str(self.room_id),
            _FIELD_MONTH: self.month,
            _FIELD_TRACEPARENT: self.traceparent,
        }
        if self.dispatch_id is not None:
            fields[_FIELD_DISPATCH] = str(self.dispatch_id)
        return fields


def decode(fields: Mapping[str, str]) -> ShardMessage | None:
    """将消息字段解码为分片任务，格式无效时返回 None。Args: fields。"""
    if fields.get(_FIELD_VERSION) != ENVELOPE_VERSION:
        return None
    month = fields.get(_FIELD_MONTH)
    traceparent = fields.get(_FIELD_TRACEPARENT)
    batch_id = _as_uuid(fields.get(_FIELD_BATCH))
    room_id = _as_uuid(fields.get(_FIELD_ROOM))
    if batch_id is None or room_id is None or not month or not traceparent:
        return None
    dispatch = fields.get(_FIELD_DISPATCH)
    dispatch_id = _as_uuid(dispatch)
    if dispatch is not None and dispatch_id is None:
        return None
    return ShardMessage(
        batch_id=batch_id,
        room_id=room_id,
        month=month,
        traceparent=traceparent,
        dispatch_id=dispatch_id,
    )


def _as_uuid(raw: str | None) -> uuid.UUID | None:
    """将可选字符串解析为 UUID，无效时返回 None。Args: raw。"""
    if not raw:
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


async def publish_shards(
    stream: StreamLike, *, target: StreamGroup, messages: list[ShardMessage]
) -> list[str]:
    """将一批带 traceparent 的分片任务投递到目标消息流。

    Args: stream, target, messages。
    """
    return [
        await stream.publish(target.stream, message.to_fields())
        for message in messages
    ]
