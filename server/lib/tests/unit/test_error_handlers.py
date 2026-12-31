"""验证异常处理器映射、兜底分流及时间归一化工具契约。"""

from datetime import UTC, datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from starlette.requests import Request

from lib.errors.handlers import (
    FALLBACK_CODE,
    GENERIC_SERVER_MESSAGE,
    _field_path,
    _handle_app_error,
    _handle_http_exception,
    _handle_validation_error,
    register_exception_handlers,
)
from lib.utils.timeutils import format_rfc3339, to_utc


def _empty_request() -> Request:
    """构造用于直接调用异常处理器的最小 HTTP 请求对象。"""
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/probe",
            "headers": [],
        }
    )


async def test_http_exception_maps_client_and_server_errors_with_headers() -> (
    None
):
    """验证 HTTP 异常会正确区分客户端与服务端错误并透传响应头。"""
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/client-err")
    async def client_err() -> None:
        """抛出带自定义响应头的客户端 HTTP 异常。"""
        raise HTTPException(
            status_code=405,
            detail="不支持的方法",
            headers={"Allow": "POST"},
        )

    @app.get("/server-err")
    async def server_err() -> None:
        """抛出包含内部细节的服务端 HTTP 异常。"""
        raise HTTPException(status_code=502, detail="上游内部堆栈细节")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        client_resp = await client.get("/client-err")
        server_resp = await client.get("/server-err")

    assert client_resp.status_code == 405
    assert client_resp.headers["allow"] == "POST"
    assert client_resp.json()["code"] == 40007
    assert client_resp.json()["message"] == "不支持的方法"

    assert server_resp.status_code == 502
    assert server_resp.json()["code"] == FALLBACK_CODE
    assert server_resp.json()["message"] == GENERIC_SERVER_MESSAGE
    assert "上游内部堆栈细节" not in server_resp.text


async def test_validation_error_formats_indexed_field_paths() -> None:
    """验证参数校验错误会将嵌套列表索引格式化为字段路径。"""
    app = FastAPI()
    register_exception_handlers(app)

    class Item(BaseModel):
        """测试用嵌套条目模型。"""

        count: int

    class Payload(BaseModel):
        """测试用批量请求体模型。"""

        items: list[Item]

    @app.post("/batch")
    async def batch(payload: Payload) -> dict[str, int]:
        """返回请求体中的条目数量。Args: payload。"""
        return {"count": len(payload.items)}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/batch", json={"items": [{"count": "bad"}]}
        )

    assert response.status_code == 400
    assert response.json()["details"][0]["field"] == "items[0].count"
    assert _field_path(("body", "items", 2, "name")) == "items[2].name"


@pytest.mark.parametrize(
    "handler",
    [_handle_app_error, _handle_validation_error, _handle_http_exception],
    ids=["app", "validation", "http"],
)
async def test_mismatched_exception_falls_back_to_unexpected_handler(
    handler: object,
) -> None:
    """验证收到不匹配异常类型时处理器会回退到通用 500 响应。Args: handler。"""
    assert callable(handler)
    response = await handler(_empty_request(), RuntimeError("internal"))
    assert response.status_code == 500
    assert b"50000" in response.body
    assert b"internal" not in response.body


def test_to_utc_normalizes_naive_and_offset_datetimes() -> None:
    """验证无时区与带偏移时间都会被归一化为 UTC 时间。"""
    naive = datetime(2026, 8, 10, 9, 30, 0, 500000)  # noqa: DTZ001
    aware_utc = to_utc(naive)
    assert aware_utc == datetime(2026, 8, 10, 9, 30, 0, 500000, tzinfo=UTC)

    cst = timezone(timedelta(hours=8))
    local = datetime(2026, 8, 10, 17, 30, 0, 123999, tzinfo=cst)
    assert format_rfc3339(local) == "2026-08-10T09:30:00.123Z"
