"""画布扩展线形的请求级协商；非 HTTP 调用保留完整内部数据。"""

from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar

from platform_server.apps.modeling.errors import GraphRevisionConflict

CANVAS_VERSION = "1.1"
_canvas: ContextVar[bool | None] = ContextVar("modeling_canvas", default=None)


@contextmanager
def canvas_format(version: str | None) -> Generator[None]:
    """为单次请求选择响应格式。Args: version。"""
    token = _canvas.set(version == CANVAS_VERSION)
    try:
        yield
    finally:
        _canvas.reset(token)


def omit_canvas_field(_value: object) -> bool:
    """旧客户端省略画布扩展字段。Args: _value。"""
    return _canvas.get() is False


def require_canvas(version: str) -> None:
    """旧请求不能创建或改写新版文档。Args: version。"""
    if version == CANVAS_VERSION and _canvas.get() is False:
        raise GraphRevisionConflict(
            "该工作流包含新版画布定义，请使用支持 1.1 的客户端"
        )
