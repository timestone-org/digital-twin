"""已发布目录入口必须保留身份、状态码和幂等，且只转交一次。"""

from dataclasses import replace

import httpx
from conftest import SignHeaders
from pydantic import SecretStr

from platform_server.ai_client import AiClient
from platform_server.app import build_app
from platform_server.settings import Settings

PATH = "/api/v1/platform/llm-providers"  # 管理面网关路径
INTERNAL = "/internal/v1/platform/llm-catalog"  # 内部目录路径


async def test_management_gateway_preserves_auth_and_never_retries(
    settings: Settings, sign: SignHeaders
) -> None:
    """验证管理网关透传鉴权与幂等信息且对超时请求不重试。

    Args: settings, sign。
    """
    calls: list[httpx.Request] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        """模拟上游响应并校验请求超时配置。

        Args: request。
        """
        assert request.extensions["timeout"]["read"] < 20
        calls.append(request)
        if request.method == "PATCH":
            raise httpx.ReadTimeout("upstream")
        return httpx.Response(
            201, json={"code": 0}, headers={"Location": PATH + "/1"}
        )

    app = build_app(settings)
    proxy = AiClient(
        "http://test-ai",
        SecretStr("service"),
        transport=httpx.MockTransport(upstream),
    )
    app.state.container = replace(app.state.container, ai=proxy)
    headers = {
        **sign(("llm:manage",)),
        "Idempotency-Key": "create-1",
        "Authorization": "Bearer local",
        "X-Service-Key": "forged",
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        denied = await client.post(PATH, headers=sign(("llm:view",)), json={})
        assert denied.status_code == 403
        assert (await client.get(INTERNAL, headers=headers)).status_code == 401
        assert not calls
        sent = await client.post(PATH, headers=headers, json={"name": "测试"})
        assert sent.status_code == 201
        assert sent.headers["location"] == PATH + "/1"
        assert calls[0].headers["x-auth-sig-v2"] == headers["X-Auth-Sig-V2"]
        assert calls[0].headers["idempotency-key"] == "create-1"
        assert "authorization" not in calls[0].headers
        assert "x-service-key" not in calls[0].headers
        unknown = await client.patch(PATH + "/1", headers=headers, json={})
        assert unknown.status_code == 503
        assert len(calls) == 2
    await proxy.close()


async def test_no_ai_and_unauthorized_requests_do_not_reach_any_model(
    settings: Settings, sign: SignHeaders
) -> None:
    """验证未配置上游或未授权请求分别返回不可用与未认证错误。

    Args: settings, sign。
    """
    app = build_app(settings.model_copy(update={"ai_base_url": None}))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get(PATH)).status_code == 401
        response = await client.get(PATH, headers=sign(("llm:view",)))
        assert response.status_code == 503
