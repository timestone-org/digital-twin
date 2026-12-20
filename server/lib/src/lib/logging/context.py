"""提供请求级日志上下文的读取、绑定与还原能力。"""

from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar, Token
from dataclasses import dataclass, replace


@dataclass(frozen=True)
class LogContext:
    """表示单次请求或批任务的公共日志字段。"""

    trace_id: str | None = None
    span_id: str | None = None
    user_id: str | None = None
    route: str | None = None


_EMPTY = LogContext()  # 空默认日志上下文

_context_var: ContextVar[LogContext] = ContextVar(
    "lib_log_context", default=_EMPTY
)


def current_log_context() -> LogContext:
    """获取当前日志上下文，未绑定时返回空上下文。"""
    return _context_var.get()


def bind_log_context(
    *,
    trace_id: str | None = None,
    span_id: str | None = None,
    user_id: str | None = None,
    route: str | None = None,
) -> Token[LogContext]:
    """在当前上下文上叠加非空字段并返回还原凭证。

    Args: trace_id, span_id, user_id, route。
    """
    current = current_log_context()
    merged = replace(
        current,
        trace_id=trace_id if trace_id is not None else current.trace_id,
        span_id=span_id if span_id is not None else current.span_id,
        user_id=user_id if user_id is not None else current.user_id,
        route=route if route is not None else current.route,
    )
    return _context_var.set(merged)


def reset_log_context(token: Token[LogContext]) -> None:
    """将日志上下文还原至绑定前状态。

    Args: token。
    """
    _context_var.reset(token)


@contextmanager
def use_log_context(context: LogContext) -> Generator[None]:
    """在当前作用域内临时切换为指定日志上下文。Args: context。"""
    token = _context_var.set(context)
    try:
        yield
    finally:
        reset_log_context(token)
