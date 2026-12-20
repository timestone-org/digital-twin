"""提供模型压缩任务的队列信封编解码与投递能力。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass

from lib.logging import current_traceparent, get_logger
from lib.stream import StreamGroup, StreamLike

_logger = get_logger("platform.assets.compress")

ENVELOPE_VERSION = "1"  # 信封协议版本

_FIELD_VERSION = "envelope_version"  # 信封版本字段名
_FIELD_ASSET = "asset_id"  # 素材标识字段名
_FIELD_TRACEPARENT = "traceparent"  # 链路追踪上下文字段名


@dataclass(frozen=True)
class CompressMessage:
    """一次模型压缩任务。"""

    asset_id: uuid.UUID
    traceparent: str

    def to_fields(self) -> dict[str, str]:
        """将压缩任务消息编码为扁平字符串字段映射。"""
        return {
            _FIELD_VERSION: ENVELOPE_VERSION,
            _FIELD_ASSET: str(self.asset_id),
            _FIELD_TRACEPARENT: self.traceparent,
        }


def new_message(asset_id: uuid.UUID) -> CompressMessage:
    """当前链路上的一条压缩任务。

    Args: asset_id。
    """
    return CompressMessage(asset_id=asset_id, traceparent=current_traceparent())


def decode(fields: Mapping[str, str]) -> CompressMessage | None:
    """将队列消息字段解码为压缩任务，无法识别时返回空。

    Args: fields。
    """
    if fields.get(_FIELD_VERSION) != ENVELOPE_VERSION:
        return None
    traceparent = fields.get(_FIELD_TRACEPARENT)
    raw = fields.get(_FIELD_ASSET)
    if not raw or not traceparent:
        return None
    try:
        asset_id = uuid.UUID(raw)
    except ValueError:
        return None
    return CompressMessage(asset_id=asset_id, traceparent=traceparent)


async def publish_compression(
    stream: StreamLike, *, target: StreamGroup, message: CompressMessage
) -> str:
    """向目标队列发布带 traceparent 的压缩任务并返回消息标识。

    Args: stream, target, message。
    """
    return await stream.publish(target.stream, message.to_fields())


async def dispatch_compression(
    stream: StreamLike, *, target: StreamGroup, message: CompressMessage
) -> None:
    """向队列投递压缩任务并记录投递失败。

    Args: stream, target, message。
    """
    try:
        await publish_compression(stream, target=target, message=message)
    except Exception as error:
        _logger.error(
            "asset_compress_dispatch_failed",
            "压缩任务未能入队，该素材的压缩档停在待压缩",
            asset_id=str(message.asset_id),
            error=error,
        )
