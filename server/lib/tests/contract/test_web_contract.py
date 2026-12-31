"""验证对外 HTTP 契约：统一信封形状、真实状态码、分页上限与时间格式。"""

import subprocess
import sys
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated

import httpx
import pytest
from fastapi import APIRouter, Depends, FastAPI

from lib.errors import Conflict, NotFound, ValidationFailed
from lib.errors.base import FieldError
from lib.errors.handlers import register_exception_handlers
from lib.logging.context import (
    bind_log_context,
    current_log_context,
    reset_log_context,
)
from lib.utils.timeutils import format_rfc3339
from lib.web import (
    ApiResponse,
    CursorPage,
    CursorParams,
    Page,
    PageParams,
    create_app,
    cursor_params,
    encode_cursor,
    ok,
    page_params,
)
from lib.web.pagination import MAX_PAGE_SIZE


def build_router() -> APIRouter:
    """构建覆盖成功、各类业务异常与未捕获异常的探测路由。"""
    router = APIRouter(prefix="/api/v1/probe")

    async def success() -> ApiResponse[dict[str, str]]:
        """返回成功的标准信封响应。"""
        return ok({"value": "x"})

    async def missing() -> ApiResponse[None]:
        """抛出资源不存在异常。"""
        raise NotFound("资源不存在")

    async def conflicting() -> ApiResponse[None]:
        """抛出资源冲突异常。"""
        raise Conflict("已存在")

    async def invalid() -> ApiResponse[None]:
        """抛出包含字段明细的参数校验异常。"""
        raise ValidationFailed(
            "参数校验失败",
            details=(
                FieldError(
                    field="period.start",
                    code="invalid_format",
                    message="应为 RFC3339 时间",
                ),
            ),
        )

    async def boom() -> ApiResponse[None]:
        """抛出未捕获运行时异常以验证兜底行为。"""
        raise RuntimeError("内部表名 secret_table 不该外泄")

    router.add_api_route("/ok", success, methods=["GET"])
    router.add_api_route("/missing", missing, methods=["GET"])
    router.add_api_route("/conflict", conflicting, methods=["GET"])
    router.add_api_route("/invalid", invalid, methods=["GET"])
    router.add_api_route("/boom", boom, methods=["GET"])
    return router


def build_paging_router() -> APIRouter:
    """构建覆盖页码分页与游标分页的探测路由。"""
    router = APIRouter(prefix="/api/v1/probe")

    async def paged(
        page: Annotated[PageParams, Depends(page_params)],
    ) -> ApiResponse[Page[str]]:
        """返回按页码分页的响应信封。

        Args: page。
        """
        return ok(Page[str](items=[], page=page.page, size=page.size, total=0))

    async def streamed(
        cursor: Annotated[CursorParams, Depends(cursor_params)],
    ) -> ApiResponse[CursorPage[str]]:
        """返回按游标分页的响应信封。

        Args: cursor。
        """
        return ok(
            CursorPage[str](
                items=[f"row-{cursor.limit}"],
                next=encode_cursor({"after": cursor.after or ""}),
                has_more=True,
            )
        )

    router.add_api_route("/paged", paged, methods=["GET"])
    router.add_api_route("/streamed", streamed, methods=["GET"])
    return router


@pytest.fixture
async def client() -> AsyncIterator[httpx.AsyncClient]:
    """提供挂载探测路由的异步测试客户端。"""
    app = create_app(
        title="probe",
        prefix="/api/v1/probe",
        routers=(build_router(), build_paging_router()),
    )
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test"
    ) as instance:
        yield instance


async def test_success_envelope_carries_code_message_and_trace_id(
    client: httpx.AsyncClient,
) -> None:
    """验证成功响应信封包含状态码、消息、数据与链路标识。

    Args: client。
    """
    response = await client.get("/api/v1/probe/ok")
    body = response.json()
    assert response.status_code == 200
    assert body["code"] == 0
    assert body["message"] == "ok"
    assert body["data"] == {"value": "x"}
    assert len(body["trace_id"]) == 32


async def test_trace_id_follows_incoming_traceparent(
    client: httpx.AsyncClient,
) -> None:
    """验证响应链路标识沿用入站 traceparent 并生成新跨度标识。

    Args: client。
    """
    trace = "4bf92f3577b34da6a3ce929d0e0e4736"
    response = await client.get(
        "/api/v1/probe/ok",
        headers={"traceparent": f"00-{trace}-00f067aa0ba902b7-01"},
    )
    assert response.json()["trace_id"] == trace
    returned = response.headers["traceparent"].split("-")
    assert returned[1] == trace
    assert returned[2] != "00f067aa0ba902b7"


@pytest.mark.parametrize(
    ("path", "status", "code"),
    [
        ("/api/v1/probe/missing", 404, 40003),
        ("/api/v1/probe/conflict", 409, 40004),
        ("/api/v1/probe/invalid", 400, 40001),
    ],
    ids=["not-found", "conflict", "validation"],
)
async def test_http_status_is_real_not_always_200(
    client: httpx.AsyncClient, path: str, status: int, code: int
) -> None:
    """验证业务异常映射为真实的 HTTP 状态码与错误码。

    Args: client, path, status, code。
    """
    response = await client.get(path)
    assert response.status_code == status
    assert response.json()["code"] == code


async def test_field_errors_use_dotted_paths(
    client: httpx.AsyncClient,
) -> None:
    """验证校验失败的字段明细保留点分路径结构。

    Args: client。
    """
    body = (await client.get("/api/v1/probe/invalid")).json()
    assert body["details"] == [
        {
            "field": "period.start",
            "code": "invalid_format",
            "message": "应为 RFC3339 时间",
        }
    ]


async def test_unhandled_exception_never_leaks_internals(
    client: httpx.AsyncClient,
) -> None:
    """验证未捕获异常返回 500 且不泄露内部错误信息。

    Args: client。
    """
    response = await client.get("/api/v1/probe/boom")
    body = response.json()
    assert response.status_code == 500
    assert body["code"] == 50000
    assert "secret_table" not in body["message"]


async def test_liveness_probe_answers_without_dependencies(
    client: httpx.AsyncClient,
) -> None:
    """验证存活探针返回正常状态。

    Args: client。
    """
    response = await client.get("/api/v1/probe/health")
    assert response.status_code == 200
    assert response.json() == {"status": "alive"}


async def test_page_size_over_hard_cap_is_rejected_not_truncated(
    client: httpx.AsyncClient,
) -> None:
    """验证页码分页每页条数超过上限时返回校验错误。

    Args: client。
    """
    response = await client.get(f"/api/v1/probe/paged?size={MAX_PAGE_SIZE + 1}")
    assert response.status_code == 400
    assert response.json()["code"] == 40001


async def test_page_defaults_are_applied(
    client: httpx.AsyncClient,
) -> None:
    """验证页码分页未传参数时应用默认分页值。

    Args: client。
    """
    body = (await client.get("/api/v1/probe/paged")).json()
    assert body["data"] == {"items": [], "page": 1, "size": 20, "total": 0}


async def test_cursor_defaults_are_applied(
    client: httpx.AsyncClient,
) -> None:
    """验证游标分页未传参数时应用默认条数上限。

    Args: client。
    """
    body = (await client.get("/api/v1/probe/streamed")).json()
    assert body["data"] == {
        "items": ["row-100"],
        "next": "eyJhZnRlciI6IiJ9",
        "has_more": True,
    }


async def test_cursor_collection_never_carries_a_total(
    client: httpx.AsyncClient,
) -> None:
    """验证游标分页响应不包含总数字段。

    Args: client。
    """
    body = (await client.get("/api/v1/probe/streamed")).json()
    assert "total" not in body["data"]


async def test_cursor_limit_over_hard_cap_is_rejected_not_truncated(
    client: httpx.AsyncClient,
) -> None:
    """验证游标分页条数超过上限时返回校验错误。

    Args: client。
    """
    response = await client.get(
        f"/api/v1/probe/streamed?limit={MAX_PAGE_SIZE + 1}"
    )
    assert response.status_code == 400
    assert response.json()["code"] == 40001


def test_rfc3339_is_utc_with_millisecond_precision() -> None:
    """验证时间格式化输出毫秒精度 UTC RFC3339 字符串。"""
    moment = datetime(2026, 8, 10, 9, 30, 0, 123456, tzinfo=UTC)
    assert format_rfc3339(moment) == "2026-08-10T09:30:00.123Z"


async def test_failed_request_restores_the_ambient_log_context(
    client: httpx.AsyncClient,
) -> None:
    """验证请求失败后外围日志上下文被完整恢复。

    Args: client。
    """
    token = bind_log_context(trace_id="a" * 32, span_id="b" * 16)
    try:
        ambient = current_log_context()
        returned = await client.get(
            "/api/v1/probe/boom",
            headers={
                "traceparent": "00-" + ("c" * 32) + "-" + ("d" * 16) + "-01"
            },
        )
        assert returned.json()["trace_id"] == "c" * 32
        assert current_log_context() == ambient
    finally:
        reset_log_context(token)


@pytest.mark.parametrize(
    "upstream",
    [
        None,
        "invalid",
        "00-0123456789abcdef0123456789abcdef-1111111111111111-01",
    ],
)
async def test_standalone_fallback_reports_a_consistent_trace(
    upstream: str | None,
) -> None:
    """验证独立注册的兜底异常处理器输出一致的链路标识。

    Args: upstream。
    """
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/fail")
    async def fail() -> None:
        """抛出测试异常以触发兜底异常处理。"""
        raise ValueError("fixture failure")

    headers = {} if upstream is None else {"traceparent": upstream}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
        timeout=10,
    ) as client:
        response = await client.get("/fail", headers=headers)
    assert response.status_code == 500
    trace = response.json()["trace_id"]
    emitted = response.headers["traceparent"].split("-")
    assert len(trace) == 32
    assert emitted[1] == trace
    assert len(emitted[2]) == 16
    if upstream is not None and upstream.startswith("00-"):
        assert trace == upstream.split("-")[1]


def test_public_error_handlers_can_be_imported_first() -> None:
    """验证公开的异常处理模块可被独立率先导入。"""
    loaded = subprocess.run(
        [
            sys.executable,
            "-c",
            "from lib.errors.handlers import register_exception_handlers",
        ],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert loaded.returncode == 0, loaded.stderr
