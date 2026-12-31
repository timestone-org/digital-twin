"""定义语音输入 WebSocket 消息契约、协议常量与关闭码。设计见 ADR-0038。"""

import json
from dataclasses import dataclass
from typing import cast

# 语音输入 WebSocket 端点路径
SPEECH_WS_PATH = "/api/v1/knowledge/speech/ws"
# 认证子协议标记
AUTH_SUBPROTOCOL = "dt.auth"

# 客户端结束当前语音输入动作
ACTION_STOP = "stop"
# 客户端取消当前语音输入动作
ACTION_CANCEL = "cancel"

# 服务端系统控制消息类型
TYPE_SYSTEM = "system"
# 服务端转写数据消息类型
TYPE_DATA = "data"
# 服务端错误消息类型
TYPE_ERROR = "error"
# 识别会话就绪事件
EVENT_READY = "ready"
# 识别会话完成事件
EVENT_DONE = "done"
# 中间增量转写阶段
STAGE_PARTIAL = "partial"
# 最终确定转写阶段
STAGE_FINAL = "final"

# 正常关闭码
CLOSE_NORMAL = 1000
# 非法控制帧关闭码
CLOSE_BAD_FRAME = 1003
# 未认证或无权限关闭码
CLOSE_UNAUTHENTICATED = 1008
# 服务内部错误关闭码
CLOSE_INTERNAL_ERROR = 1011
# 语音识别服务不可用关闭码
CLOSE_ASR_UNAVAILABLE = 1013

# 客户端动作字段名
ACTION_KEY = "action"
# 允许的客户端动作集合
ACTIONS = frozenset({ACTION_STOP, ACTION_CANCEL})


@dataclass(frozen=True)
class Transcript:
    """表示返回给客户端的单次完整转写结果。"""

    stage: str
    text: str


def ready_frame() -> dict[str, object]:
    """构造识别会话就绪系统消息。"""
    return {"type": TYPE_SYSTEM, "event": EVENT_READY}


def done_frame() -> dict[str, object]:
    """构造识别会话完成系统消息。"""
    return {"type": TYPE_SYSTEM, "event": EVENT_DONE}


def transcript_frame(transcript: Transcript) -> dict[str, object]:
    """构造转写结果数据消息。

    Args: transcript。
    """
    return {
        "type": TYPE_DATA,
        "payload": {"stage": transcript.stage, "text": transcript.text},
    }


def error_frame(code: int, message: str) -> dict[str, object]:
    """构造业务错误消息。

    Args: code, message。
    """
    return {"type": TYPE_ERROR, "code": code, "message": message}


def client_action(raw: str) -> str | None:
    """从客户端文本帧解析受支持的动作名称。

    Args: raw。
    """
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None
    action = cast("dict[str, object]", parsed).get(ACTION_KEY)
    if not isinstance(action, str) or action not in ACTIONS:
        return None
    return action
