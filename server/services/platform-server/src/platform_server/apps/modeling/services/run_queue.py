"""提供建模运行任务队列消息的编码、解码与投递能力。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass, replace

from lib.logging import current_traceparent
from lib.stream import StreamGroup, StreamLike
from platform_server.settings import Settings

ENVELOPE_VERSION = "1"  # 队列消息信封版本

_FIELD_VERSION = "envelope_version"  # 消息信封版本字段名
_FIELD_RUN = "run_id"  # 运行标识字段名
_FIELD_TRACEPARENT = "traceparent"  # 链路追踪头字段名


@dataclass(frozen=True)
class RunMessage:
    """一次待执行的运行。"""

    run_id: uuid.UUID
    traceparent: str

    def to_fields(self) -> dict[str, str]:
        """将运行消息编码为扁平字符串字段。"""
        return {
            _FIELD_VERSION: ENVELOPE_VERSION,
            _FIELD_RUN: str(self.run_id),
            _FIELD_TRACEPARENT: self.traceparent,
        }


def new_message(run_id: uuid.UUID) -> RunMessage:
    """构建携带当前链路信息的运行消息。Args: run_id。"""
    return RunMessage(run_id=run_id, traceparent=current_traceparent())


def decode(fields: Mapping[str, str]) -> RunMessage | None:
    """将队列消息字段解码为运行消息，无法识别时返回空。Args: fields。"""
    if fields.get(_FIELD_VERSION) != ENVELOPE_VERSION:
        return None
    traceparent = fields.get(_FIELD_TRACEPARENT)
    raw = fields.get(_FIELD_RUN)
    if not raw or not traceparent:
        return None
    try:
        run_id = uuid.UUID(raw)
    except ValueError:
        return None
    return RunMessage(run_id=run_id, traceparent=traceparent)


async def publish_run(
    stream: StreamLike, *, target: StreamGroup, message: RunMessage
) -> str:
    """将带 traceparent 的运行任务消息投递至目标流并返回条目标识。

    Args: stream, target, message。
    """
    return await stream.publish(target.stream, message.to_fields())


def rules_target(target: StreamGroup) -> StreamGroup:
    """生成规则计算任务使用的独立队列目标。Args: target。"""
    return replace(
        target, stream=f"{target.stream}:rules", group=f"{target.group}:rules"
    )


def modeling_target(settings: Settings) -> StreamGroup:
    """按平台配置构造建模运行队列目标。Args: settings。"""
    return StreamGroup(
        stream=settings.modeling_stream,
        group=settings.modeling_group,
        consumer=settings.app_instance,
    )
