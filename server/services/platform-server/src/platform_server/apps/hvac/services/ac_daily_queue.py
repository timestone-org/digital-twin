"""提供每日增量任务的队列信封编解码与投递能力。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date

from lib.logging import current_traceparent
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.hvac.services.ac_startup_daily import (
    format_business_date,
    parse_business_date,
)

ENVELOPE_VERSION = "1"  # 消息信封版本号

_FIELD_VERSION = "envelope_version"  # 版本号字段名
_FIELD_ROOM = "room_id"  # 房间标识字段名
_FIELD_DATE = "business_date"  # 业务日期字段名
_FIELD_TRACEPARENT = "traceparent"  # 链路追踪字段名


@dataclass(frozen=True)
class DailyMessage:
    """表示单日单个房间的增量任务消息。"""

    room_id: uuid.UUID
    business_date: date
    traceparent: str

    def to_fields(self) -> dict[str, str]:
        """将任务消息序列化为字符串字段字典。"""
        return {
            _FIELD_VERSION: ENVELOPE_VERSION,
            _FIELD_ROOM: str(self.room_id),
            _FIELD_DATE: format_business_date(self.business_date),
            _FIELD_TRACEPARENT: self.traceparent,
        }


def build(room_id: uuid.UUID, day: date) -> DailyMessage:
    """构建携带当前链路信息的日增量任务消息。

    Args: room_id, day。
    """
    return DailyMessage(
        room_id=room_id,
        business_date=day,
        traceparent=current_traceparent(),
    )


def decode(fields: Mapping[str, str]) -> DailyMessage | None:
    """将队列字段映射解码为日增量任务消息。

    Args: fields。
    """
    if fields.get(_FIELD_VERSION) != ENVELOPE_VERSION:
        return None
    traceparent = fields.get(_FIELD_TRACEPARENT)
    room_id = _as_uuid(fields.get(_FIELD_ROOM))
    day = parse_business_date(fields.get(_FIELD_DATE) or "")
    if room_id is None or day is None or not traceparent:
        return None
    return DailyMessage(
        room_id=room_id, business_date=day, traceparent=traceparent
    )


def _as_uuid(raw: str | None) -> uuid.UUID | None:
    """尝试将字符串解析为 UUID。Args: raw。"""
    if not raw:
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


async def publish_daily(
    stream: StreamLike,
    *,
    target: StreamGroup,
    messages: Sequence[DailyMessage],
) -> list[str]:
    """将带 traceparent 的日增量任务消息批量投递至目标流。

    Args: stream, target, messages。
    """
    return [
        await stream.publish(target.stream, message.to_fields())
        for message in messages
    ]
