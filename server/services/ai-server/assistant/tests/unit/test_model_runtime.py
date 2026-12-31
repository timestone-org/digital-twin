"""验证共享模型客户端工厂按实际连接配置决定缓存与客户端复用契约。"""

import asyncio
from dataclasses import dataclass, field, replace

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr

from ai_server.model_runtime import (
    InProcessAsgiTransport,
    ModelClientsFactory,
)


@dataclass(frozen=True)
class _Settings:
    """用于测试客户端复用的最小连接配置对象。"""

    platform_base_url: str = "http://platform"
    edge_service_key: SecretStr = field(
        default_factory=lambda: SecretStr("test-key")
    )
    llm_catalog_timeout_s: float = 3
    llm_catalog_refresh_s: float = 10
    llm_login_timeout_s: float = 15


def test_equivalent_settings_share_cache_and_token_client() -> None:
    """验证等价配置共享目录缓存与令牌客户端且不同工厂互不共享。"""
    factory = ModelClientsFactory()
    first = factory.build(_Settings())
    same = factory.build(_Settings(platform_base_url="http://platform/"))
    other_process = ModelClientsFactory().build(_Settings())

    assert same.catalog is first.catalog
    assert same.tokens is first.tokens
    assert other_process.catalog is not first.catalog


@pytest.mark.parametrize(
    ("field", "value", "is_catalog_shared", "is_token_client_shared"),
    [
        ("platform_base_url", "http://other", False, False),
        ("edge_service_key", SecretStr("other-key"), False, False),
        ("llm_catalog_timeout_s", 6, False, True),
        ("llm_catalog_refresh_s", 12, False, True),
        ("llm_login_timeout_s", 20, True, False),
    ],
)
def test_only_matching_configurations_share_clients(
    field: str,
    value: str | SecretStr | int,
    is_catalog_shared: bool,
    is_token_client_shared: bool,
) -> None:
    """验证仅相关配置完全一致的实例才会共享对应客户端。

    Args: field, value, is_catalog_shared, is_token_client_shared。
    """
    factory = ModelClientsFactory()
    settings = _Settings()
    first = factory.build(settings)
    second = factory.build(replace(settings, **{field: value}))

    assert (first.catalog is second.catalog) is is_catalog_shared
    assert (first.tokens is second.tokens) is is_token_client_shared


async def test_factory_aclose_closes_all_created_http_clients() -> None:
    """验证工厂关停时关闭全部已创建的目录与令牌 HTTP 客户端。"""
    factory = ModelClientsFactory()
    built = factory.build(_Settings())
    catalog_http = factory._sources[0]._client()
    token_http = built.tokens._client()
    assert not catalog_http.is_closed
    assert not token_http.is_closed

    await factory.aclose()

    assert catalog_http.is_closed
    assert token_http.is_closed


async def test_in_process_transport_handles_500_timeout_and_no_timeout() -> (
    None
):
    """验证进程内 ASGI 传输层在无超时、超时与未捕获异常场景下的契约行为。"""
    app = FastAPI()

    @app.get("/ok")
    async def ok_route() -> dict[str, str]:
        """返回正常应答。"""
        return {"status": "ok"}

    @app.get("/boom")
    async def boom_route() -> dict[str, str]:
        """抛出未处理异常以验证 500 收敛。"""
        raise RuntimeError("boom")

    @app.get("/slow")
    async def slow_route() -> dict[str, str]:
        """阻塞等待以触发客户端读取超时。"""
        await asyncio.sleep(1.0)
        return {"status": "late"}

    transport = InProcessAsgiTransport(app)

    direct = await transport.handle_async_request(
        httpx.Request("GET", "http://in-process/ok")
    )
    assert direct.status_code == 200

    unbounded = await transport.handle_async_request(
        httpx.Request(
            "GET",
            "http://in-process/ok",
            extensions={"timeout": {"read": None}},
        )
    )
    assert unbounded.status_code == 200

    async with httpx.AsyncClient(
        base_url="http://in-process", transport=transport, timeout=5.0
    ) as client:
        ok_response = await client.get("/ok")
        assert ok_response.status_code == 200
        boom_response = await client.get("/boom")
        assert boom_response.status_code == 500

    async with httpx.AsyncClient(
        base_url="http://in-process", transport=transport, timeout=0.05
    ) as timed:
        with pytest.raises(httpx.ReadTimeout):
            await timed.get("/slow")
