"""提供结构化日志器的装配与上下文感知输出能力。"""

import json
import logging
import sys
import traceback
from dataclasses import dataclass
from typing import Any, Literal, cast

from lib.logging.context import current_log_context
from lib.utils.timeutils import format_rfc3339, utcnow

LogFormat = Literal["json", "text"]

_RESERVED = frozenset(  # 日志输出保留字段名
    {"ts", "level", "service", "role", "instance", "event", "msg"}
)


@dataclass(frozen=True)
class _Origin:
    """表示当前日志来源的服务、角色与实例标识。"""

    service: str
    role: str
    instance: str


_origin = _Origin(service="service", role="api", instance="local")


def _payload_of(record: logging.LogRecord) -> dict[str, Any] | None:
    """提取日志记录附带的结构化载荷。

    Args: record。
    """
    raw = getattr(record, "payload", None)
    if not isinstance(raw, dict):
        return None
    return cast(dict[str, Any], raw)


class _JsonFormatter(logging.Formatter):
    """将日志记录格式化为单行 JSON 文本。"""

    def format(self, record: logging.LogRecord) -> str:
        """输出单条日志记录的 JSON 字符串。

        Args: record。
        """
        payload = _payload_of(record)
        if payload is None:
            payload = {"event": "log", "msg": record.getMessage()}
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


class _TextFormatter(logging.Formatter):
    """将日志记录格式化为可读文本。"""

    def format(self, record: logging.LogRecord) -> str:
        """输出单条日志记录的可读文本。

        Args: record。
        """
        payload = _payload_of(record)
        if payload is None:
            return record.getMessage()
        head = (
            f"{payload.get('ts')} {payload.get('level'):<5} "
            f"{payload.get('event')}"
        )
        rest = {
            key: value
            for key, value in payload.items()
            if key not in _RESERVED and value is not None
        }
        tail = " ".join(f"{key}={value!r}" for key, value in rest.items())
        message = payload.get("msg") or ""
        return f"{head} {message} {tail}".rstrip()


class _NoiseFilter(logging.Filter):
    """过滤低于阈值或非应用事件的高噪声日志记录。"""

    def __init__(self, level: int) -> None:
        """初始化过滤器并设置输出级别阈值。

        Args: level。
        """
        super().__init__()
        self._level = level

    def filter(self, record: logging.LogRecord) -> bool:
        """判定日志记录是否允许输出。

        Args: record。
        """
        if record.levelno < self._level:
            return False
        return (
            self._level <= logging.DEBUG
            or record.levelno >= logging.WARNING
            or _payload_of(record) is not None
        )


def configure_logging(
    *,
    service: str,
    role: str,
    instance: str,
    level: str = "INFO",
    log_format: LogFormat = "json",
) -> None:
    """装配根日志器及其输出格式与过滤级别。

    Args: service, role, instance, level, log_format。
    """
    global _origin  # noqa: PLW0603
    _origin = _Origin(service=service, role=role, instance=instance)

    handler = logging.StreamHandler(stream=sys.stdout)
    handler.setFormatter(
        _JsonFormatter() if log_format == "json" else _TextFormatter()
    )
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level.upper())
    handler.addFilter(_NoiseFilter(root.level))


def _error_fields(error: BaseException) -> dict[str, str]:
    """将异常对象提取为结构化错误字段。

    Args: error。
    """
    return {
        "type": type(error).__name__,
        "message": str(error),
        "stack": "".join(
            traceback.format_exception(type(error), error, error.__traceback__)
        ),
    }


class ContextLogger:
    """按统一字段规范输出携带当前上下文的结构化日志。"""

    def __init__(self, name: str) -> None:
        """按指定名称初始化日志器。

        Args: name。
        """
        self._logger = logging.getLogger(name)

    def debug(self, event: str, msg: str = "", **fields: Any) -> None:
        """输出调试级别结构化日志。Args: event, msg, fields。"""
        self._emit(logging.DEBUG, event, msg, fields)

    def info(self, event: str, msg: str = "", **fields: Any) -> None:
        """输出信息级别结构化日志。Args: event, msg, fields。"""
        self._emit(logging.INFO, event, msg, fields)

    def warning(self, event: str, msg: str = "", **fields: Any) -> None:
        """输出警告级别结构化日志。Args: event, msg, fields。"""
        self._emit(logging.WARNING, event, msg, fields)

    def error(self, event: str, msg: str = "", **fields: Any) -> None:
        """输出错误级别结构化日志。Args: event, msg, fields。"""
        self._emit(logging.ERROR, event, msg, fields)

    def _emit(
        self,
        level: int,
        event: str,
        msg: str,
        fields: dict[str, Any],
    ) -> None:
        """按指定级别组装并写出结构化日志。

        Args: level, event, msg, fields。
        """
        if not self._logger.isEnabledFor(level):
            return
        context = current_log_context()
        payload: dict[str, Any] = {
            "ts": format_rfc3339(utcnow()),
            "level": logging.getLevelName(level),
            "service": _origin.service,
            "role": _origin.role,
            "instance": _origin.instance,
            "logger": self._logger.name,
            "trace_id": context.trace_id,
            "span_id": context.span_id,
            "event": event,
        }
        if context.user_id is not None:
            payload["user_id"] = context.user_id
        if context.route is not None:
            payload["route"] = context.route
        if msg:
            payload["msg"] = msg
        error = fields.pop("error", None)
        if isinstance(error, BaseException):
            payload["error"] = _error_fields(error)
        elif error is not None:
            payload["error"] = error
        payload.update(fields)
        self._logger.log(level, event, extra={"payload": payload})


def get_logger(name: str) -> ContextLogger:
    """获取绑定当前日志上下文的日志器实例。

    Args: name。
    """
    return ContextLogger(name)
