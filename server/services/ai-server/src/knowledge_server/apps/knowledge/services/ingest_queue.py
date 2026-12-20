"""提供文档摄取队列消息的编码、解码与投递能力。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass

from lib.logging import current_traceparent, get_logger
from lib.stream import StreamGroup, StreamLike

_logger = get_logger("knowledge.ingest")

ENVELOPE_VERSION = "1"  # 队列消息信封版本

_FIELD_VERSION = "envelope_version"  # 信封版本字段名
_FIELD_DOCUMENT = "document_id"  # 文档标识字段名
_FIELD_BASE = "base_id"  # 知识库标识字段名
_FIELD_TRACEPARENT = "traceparent"  # 链路追踪上下文字段名
_FIELD_GENERATION = "ingest_generation"  # 摄取期次字段名


def source_version_group(target: StreamGroup) -> StreamGroup:
    """构造来源版本专用消费组配置。Args: target。"""
    return StreamGroup(
        stream=target.stream + ":source-versions",
        group=target.group,
        consumer=target.consumer,
    )


@dataclass(frozen=True)
class IngestMessage:
    """文档摄取队列消息实体。"""

    document_id: uuid.UUID
    base_id: uuid.UUID
    traceparent: str
    generation: uuid.UUID | None = None

    def to_fields(self) -> dict[str, str]:
        """将消息序列化为扁平字符串字段字典。"""
        fields = {
            _FIELD_VERSION: ENVELOPE_VERSION,
            _FIELD_DOCUMENT: str(self.document_id),
            _FIELD_BASE: str(self.base_id),
            _FIELD_TRACEPARENT: self.traceparent,
        }
        if self.generation is not None:
            fields[_FIELD_GENERATION] = str(self.generation)
        return fields


def new_message(
    document_id: uuid.UUID,
    base_id: uuid.UUID,
    generation: uuid.UUID | None,
) -> IngestMessage:
    """构造携带当前链路上下文的摄取消息。

    Args: document_id, base_id, generation。
    """
    return IngestMessage(
        document_id=document_id,
        base_id=base_id,
        traceparent=current_traceparent(),
        generation=generation,
    )


def _parsed(raw: str | None) -> uuid.UUID | None:
    """将字符串解析为 UUID，无效时返回空。Args: raw。"""
    if not raw:
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


def decode(fields: Mapping[str, str]) -> IngestMessage | None:
    """将队列字段字典解码为摄取消息。Args: fields。"""
    if fields.get(_FIELD_VERSION) != ENVELOPE_VERSION:
        return None
    document_id = _parsed(fields.get(_FIELD_DOCUMENT))
    base_id = _parsed(fields.get(_FIELD_BASE))
    traceparent = fields.get(_FIELD_TRACEPARENT)
    if document_id is None or base_id is None or not traceparent:
        return None
    raw_generation = fields.get(_FIELD_GENERATION)
    generation = _parsed(raw_generation)
    if raw_generation and generation is None:
        return None
    return IngestMessage(
        document_id=document_id,
        base_id=base_id,
        traceparent=traceparent,
        generation=generation,
    )


async def dispatch_ingest(
    stream: StreamLike, target: StreamGroup, message: IngestMessage
) -> None:
    """向队列投递带 traceparent 的摄取任务消息。

    Args: stream, target, message。
    """
    try:
        await stream.publish(target.stream, message.to_fields())
    except Exception as error:
        _logger.error(
            "knowledge_ingest_dispatch_failed",
            "摄取任务未能入队，这份文档停在待处理",
            document_id=str(message.document_id),
            error=error,
        )
