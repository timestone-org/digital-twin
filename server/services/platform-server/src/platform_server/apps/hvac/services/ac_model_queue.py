"""训练任务的队列消息编解码与投递能力。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass

from lib.logging import current_traceparent
from lib.stream import StreamGroup, StreamLike

ENVELOPE_VERSION = "1"  # 队列消息信封协议版本

_FIELD_VERSION = "envelope_version"  # 信封版本字段名
_FIELD_MODEL = "model_id"  # 模型标识字段名
_FIELD_TRACEPARENT = "traceparent"  # 链路追踪上下文字段名
_FIELD_DISPATCH = "dispatch_id"  # 派发标识字段名
_FIELD_PRECOMPUTED_BATCH = "precomputed_batch_id"  # 预计算批次标识字段名


@dataclass(frozen=True)
class TrainMessage:
    """一次训练任务。"""

    model_id: uuid.UUID
    traceparent: str
    dispatch_id: uuid.UUID | None = None
    precomputed_batch_id: uuid.UUID | None = None

    def to_fields(self) -> dict[str, str]:
        """将训练任务编码为扁平字符串字段字典。"""
        fields = {
            _FIELD_VERSION: ENVELOPE_VERSION,
            _FIELD_MODEL: str(self.model_id),
            _FIELD_TRACEPARENT: self.traceparent,
        }
        if self.dispatch_id is not None:
            fields[_FIELD_DISPATCH] = str(self.dispatch_id)
        if self.precomputed_batch_id is not None:
            fields[_FIELD_PRECOMPUTED_BATCH] = str(self.precomputed_batch_id)
        return fields


def new_message(
    model_id: uuid.UUID,
    dispatch_id: uuid.UUID | None = None,
    *,
    precomputed_batch_id: uuid.UUID | None = None,
) -> TrainMessage:
    """构造携带当前链路上下文的训练消息。

    Args: model_id, dispatch_id, precomputed_batch_id。
    """
    return TrainMessage(
        model_id, current_traceparent(), dispatch_id, precomputed_batch_id
    )


def decode(fields: Mapping[str, str]) -> TrainMessage | None:
    """将队列字段解码为训练任务，无法识别时返回空值。Args: fields。"""
    if fields.get(_FIELD_VERSION) != ENVELOPE_VERSION:
        return None
    traceparent = fields.get(_FIELD_TRACEPARENT)
    raw = fields.get(_FIELD_MODEL)
    if not raw or not traceparent:
        return None
    try:
        model_id = uuid.UUID(raw)
        dispatch = fields.get(_FIELD_DISPATCH)
        dispatch_id = uuid.UUID(dispatch) if dispatch is not None else None
        batch = fields.get(_FIELD_PRECOMPUTED_BATCH)
        batch_id = uuid.UUID(batch) if batch is not None else None
    except ValueError:
        return None
    return TrainMessage(model_id, traceparent, dispatch_id, batch_id)


async def publish_training(
    stream: StreamLike, *, target: StreamGroup, message: TrainMessage
) -> str:
    """投递一条带 traceparent 的训练任务消息。

    Args: stream, target, message。
    """
    return await stream.publish(target.stream, message.to_fields())
