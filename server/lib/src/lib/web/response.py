"""提供统一响应信封模型、错误字段模型与成功响应构造方法。"""

from pydantic import BaseModel, Field

from lib.errors.payload import error_payload
from lib.logging.context import current_log_context

__all__ = [
    "SUCCESS_CODE",
    "SUCCESS_MESSAGE",
    "ApiResponse",
    "FieldErrorOut",
    "error_payload",
    "ok",
]


SUCCESS_CODE = 0  # 成功响应业务码
SUCCESS_MESSAGE = "ok"  # 成功响应默认提示语


class FieldErrorOut(BaseModel):
    """表示字段级校验错误的对外响应结构。"""

    field: str
    code: str
    message: str


class ApiResponse[DataT](BaseModel):
    """表示统一对外响应信封结构。"""

    code: int = SUCCESS_CODE
    message: str = SUCCESS_MESSAGE
    data: DataT | None = None
    trace_id: str = ""
    details: list[FieldErrorOut] | None = Field(default=None)


def _trace_id() -> str:
    """获取当前日志上下文中的追踪标识。"""
    return current_log_context().trace_id or ""


def ok[DataT](
    data: DataT | None = None,
    *,
    message: str = SUCCESS_MESSAGE,
) -> ApiResponse[DataT]:
    """构造包含追踪标识的成功响应信封。

    Args: data, message。
    """
    return ApiResponse[DataT](
        code=SUCCESS_CODE,
        message=message,
        data=data,
        trace_id=_trace_id(),
    )
