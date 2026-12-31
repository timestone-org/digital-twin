"""导出 HTTP 应用装配、中间件、分页、响应与流式传输公共接口。

口径见 docs/agents/api-contract.md。
"""

from lib.web.bootstrap import ApiSurface, ReadinessProbe, Runtime, create_app
from lib.web.middleware import RequestContextMiddleware
from lib.web.pagination import (
    MAX_OFFSET,
    MAX_PAGE,
    CursorPage,
    CursorParams,
    Page,
    PageParams,
    cursor_params,
    decode_cursor,
    encode_cursor,
    page_params,
)
from lib.web.response import (
    SUCCESS_CODE,
    ApiResponse,
    error_payload,
    ok,
)
from lib.web.server import serve_http
from lib.web.streaming import ClosingStreamingResponse, closing_iterator

__all__ = [
    "MAX_OFFSET",
    "MAX_PAGE",
    "SUCCESS_CODE",
    "ApiResponse",
    "ApiSurface",
    "ClosingStreamingResponse",
    "CursorPage",
    "CursorParams",
    "Page",
    "PageParams",
    "ReadinessProbe",
    "RequestContextMiddleware",
    "Runtime",
    "closing_iterator",
    "create_app",
    "cursor_params",
    "decode_cursor",
    "encode_cursor",
    "error_payload",
    "ok",
    "page_params",
    "serve_http",
]
