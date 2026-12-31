"""提供 W3C Trace Context 标识的生成、解析与组装能力。

跨进程与异步消息传播口径见 docs/agents/observability.md §4.2。
"""

import os
import re

from lib.logging.context import current_log_context

_VERSION = "00"  # traceparent 版本号
_SAMPLED = "01"  # traceparent 采样标志
_TRACE_HEX = 32  # trace_id 十六进制长度
_SPAN_HEX = 16  # span_id 十六进制长度

_TRACEPARENT_RE = re.compile(  # traceparent 格式校验正则
    rf"^{_VERSION}-(?P<trace>[0-9a-f]{{{_TRACE_HEX}}})"
    rf"-(?P<span>[0-9a-f]{{{_SPAN_HEX}}})-[0-9a-f]{{2}}$"
)


def new_trace_id() -> str:
    """生成新的 trace_id 标识。"""
    return os.urandom(_TRACE_HEX // 2).hex()


def new_span_id() -> str:
    """生成新的 span_id 标识。"""
    return os.urandom(_SPAN_HEX // 2).hex()


def parse_traceparent(raw: str | None) -> str | None:
    """从 traceparent 字符串解析 trace_id，非法时返回 None。

    Args: raw。
    """
    if not raw:
        return None
    matched = _TRACEPARENT_RE.match(raw.strip().lower())
    if matched is None:
        return None
    trace, parent = matched.group("trace"), matched.group("span")
    return trace if trace.strip("0") and parent.strip("0") else None


def compose_traceparent(trace_id: str | None, span_id: str | None) -> str:
    """将 trace_id 与 span_id 组装为合规的 traceparent，缺失时自动补全。

    Args: trace_id, span_id。
    """
    trace = _normalized(trace_id, _TRACE_HEX) or new_trace_id()
    span = _normalized(span_id, _SPAN_HEX) or new_span_id()
    return f"{_VERSION}-{trace}-{span}-{_SAMPLED}"


def current_traceparent() -> str:
    """基于当前日志上下文生成 traceparent，缺失时自动创建新链路。"""
    context = current_log_context()
    return compose_traceparent(context.trace_id, context.span_id)


def _normalized(raw: str | None, width: int) -> str | None:
    """将标识规整为指定宽度的有效十六进制串。

    Args: raw, width。
    """
    if not raw:
        return None
    cleaned = raw.replace("-", "").lower()[:width]
    if not cleaned.strip("0") or any(
        char not in "0123456789abcdef" for char in cleaned
    ):
        return None
    return cleaned.rjust(width, "0")
