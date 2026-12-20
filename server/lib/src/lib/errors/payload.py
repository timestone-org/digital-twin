"""提供统一错误响应信封的数据构造能力。"""

from typing import Any

from lib.errors.base import FieldError
from lib.logging.context import current_log_context


def error_payload(
    *,
    code: int,
    message: str,
    details: tuple[FieldError, ...] = (),
) -> dict[str, Any]:
    """构造供异常处理器返回的失败响应体。

    Args: code, message, details。
    """
    body: dict[str, Any] = {
        "code": code,
        "message": message,
        "data": None,
        "trace_id": current_log_context().trace_id or "",
    }
    if details:
        body["details"] = [
            {
                "field": item.field,
                "code": item.code,
                "message": item.message,
            }
            for item in details
        ]
    return body
