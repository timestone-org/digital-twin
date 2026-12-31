"""提供请求追踪上下文绑定与访问日志记录中间件。"""

import time
from collections.abc import Awaitable, Callable

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from lib.logging.context import LogContext, use_log_context
from lib.logging.logger import get_logger
from lib.logging.trace import (
    compose_traceparent,
    new_span_id,
    new_trace_id,
    parse_traceparent,
)

TRACEPARENT_HEADER = "traceparent"  # W3C 链路追踪请求头名

SERVER_ERROR_STATUS = 500  # 服务端错误状态码起点
CLIENT_ERROR_STATUS = 400  # 客户端错误状态码起点

_logger = get_logger("lib.web.access")


def _route_template(request: Request) -> str:
    """获取请求匹配的路由模板或原始路径。

    Args: request。
    """
    route = request.scope.get("route")
    path = getattr(route, "path", None)
    return path if isinstance(path, str) else request.url.path


def _since(started: float) -> float:
    """计算自起始时刻起经过的毫秒数。

    Args: started。
    """
    return round((time.perf_counter() - started) * 1000, 3)


class RequestContextMiddleware(BaseHTTPMiddleware):
    """绑定请求追踪上下文并按状态码分档输出访问日志。"""

    def __init__(self, app: ASGIApp, *, health_paths: frozenset[str]) -> None:
        """初始化中间件并指定跳过访问日志的探针路径。

        Args: app, health_paths。
        """
        super().__init__(app)
        self._health_paths = health_paths

    async def dispatch(
        self,
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        """绑定追踪上下文、透传响应追踪头并记录访问日志。

        Args: request, call_next。
        """
        trace_id = (
            parse_traceparent(request.headers.get(TRACEPARENT_HEADER))
            or new_trace_id()
        )
        span_id = new_span_id()
        context = LogContext(trace_id=trace_id, span_id=span_id)
        request.state.request_log_context = context
        started = time.perf_counter()
        with use_log_context(context):
            try:
                response = await call_next(request)
            except Exception:
                self._log_access(request, SERVER_ERROR_STATUS, _since(started))
                raise
            response.headers[TRACEPARENT_HEADER] = compose_traceparent(
                trace_id, span_id
            )
            self._log_access(request, response.status_code, _since(started))
            return response

    def _log_access(
        self, request: Request, status: int, elapsed_ms: float
    ) -> None:
        """按状态码分档记录非探针请求的访问日志。

        Args: request, status, elapsed_ms。
        """
        if request.url.path in self._health_paths:
            return
        fields = {
            "http_method": request.method,
            "route": _route_template(request),
            "status": status,
            "duration_ms": elapsed_ms,
        }
        if status >= SERVER_ERROR_STATUS:
            _logger.error("http_request", "请求处理失败", **fields)
        elif status >= CLIENT_ERROR_STATUS:
            _logger.warning("http_request", "请求被拒绝", **fields)
        else:
            _logger.debug("http_request", "", **fields)
