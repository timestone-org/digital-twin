"""验证订阅账号登录态管理、加密存储、退出及内部令牌下发契约。"""

import datetime as dt
from dataclasses import replace
from typing import Any

import httpx
import pytest
from conftest import HeaderFactory as SignHeaders
from pydantic import SecretStr
from sqlalchemy import select

from ai_server.apps.llm_providers.catalog import LLM_VIEW
from ai_server.apps.llm_providers.models import LlmProviderCredential
from ai_server.apps.llm_providers.services import (
    CredentialStore,
    DeviceLogin,
    OAuthClient,
)
from ai_server.apps.llm_providers.services.tokens import TokenBundle
from ai_server.catalog_container import LlmParts
from integration.catalog_support import AppContext
from lib.crypto import SecretCipher
from lib.testing import InMemoryCache

pytestmark = pytest.mark.requires_postgres

PROVIDERS = "/api/v1/platform/llm-providers"  # 供应商管理接口前缀
LEASE = "/internal/v1/platform/llm-credentials/{id}:token"  # 内部令牌下发路径
SECRET = "llm-provider-secret-0123456789abcdef"  # 测试用加密主密钥
HTTP_CREATED = 201  # 创建成功状态码
HTTP_NO_CONTENT = 204  # 无内容状态码
HTTP_BAD_REQUEST = 400  # 错误请求状态码
HTTP_UNAUTHORIZED = 401  # 未认证状态码
HTTP_FORBIDDEN = 403  # 无权限状态码
HTTP_NOT_FOUND = 404  # 未找到状态码
HTTP_CONFLICT = 409  # 资源冲突状态码

START_BODY = {  # 设备码登录启动响应样本
    "device_auth_id": "deviceauth_secret",
    "user_code": "ABCD-1234",
    "interval": "5",
    "expires_at": "2099-01-01T00:00:00+00:00",
}
GRANT_BODY = {  # 设备码授权响应样本
    "authorization_code": "code-1",
    "code_verifier": "ver-from-server",
}
TOKEN_BODY = {  # 初始令牌响应样本
    "access_token": "at-first",
    "refresh_token": "rt-first",
    "expires_in": 3600,
}
REFRESHED_BODY = {  # 刷新后令牌响应样本
    "access_token": "at-second",
    "refresh_token": "rt-second",
    "expires_in": 3600,
}


def data_of(response: httpx.Response) -> Any:
    """提取响应信封中的 data 字段。Args: response。"""
    return response.json()["data"]


class _Upstream:
    """按预设序列返回应答并计数的模拟上游服务。"""

    def __init__(self) -> None:
        """初始化应答队列与请求计数器。"""
        self.answers: list[tuple[int, dict[str, Any]]] = []
        self.sent = 0

    def queue(self, *answers: tuple[int, dict[str, Any]]) -> None:
        """追加待返回的模拟上游应答。Args: answers。"""
        self.answers.extend(answers)

    def handle(self, _request: httpx.Request) -> httpx.Response:
        """返回队首预设应答并累计请求次数。Args: _request。"""
        self.sent += 1
        status, body = self.answers.pop(0)
        return httpx.Response(status, json=body)

    def client(self) -> httpx.AsyncClient:
        """构造绑定当前模拟处理器的异步 HTTP 客户端。"""
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handle))


@pytest.fixture
def upstream() -> _Upstream:
    """提供用例级模拟上游客户端夹具。"""
    return _Upstream()


@pytest.fixture
def login_context(app_context: AppContext, upstream: _Upstream) -> AppContext:
    """装配包含加密器、凭据存储与设备码登录的测试容器。

    Args: app_context, upstream。
    """
    application = app_context.app
    container = application.state.catalog_container
    cipher = SecretCipher(SECRET, label="test")
    oauth = OAuthClient(upstream.client())
    store = CredentialStore(
        sessions=app_context.sessions.begin,
        cipher=cipher,
        oauth=oauth,
        cache=InMemoryCache(),
    )
    application.state.catalog_container = replace(
        container,
        llm=LlmParts(
            cipher=cipher,
            credentials=store,
            device_login=DeviceLogin(
                oauth=oauth, cache=InMemoryCache(), store=store
            ),
        ),
        settings=container.settings.model_copy(
            update={"llm_provider_secret": SecretStr(SECRET)}
        ),
    )
    return app_context


async def _codex_provider(client: httpx.AsyncClient) -> str:
    """创建订阅账号形态的测试供应商并返回其 ID。Args: client。"""
    response = await client.post(
        PROVIDERS,
        json={
            "name": "订阅账号",
            "kind": "codex_oauth",
            "models": [{"name": "gpt-5-codex", "kind": "chat"}],
        },
    )
    assert response.status_code == HTTP_CREATED, response.text
    return str(data_of(response)["id"])


async def _endpoint_provider(client: httpx.AsyncClient) -> str:
    """创建端点形态的测试供应商并返回其 ID。Args: client。"""
    response = await client.post(
        PROVIDERS,
        json={
            "name": "百炼",
            "base_url": "https://endpoint/compatible-mode/v1",
            "api_key": "sk-very-secret-1234",
            "models": [{"name": "qwen-plus", "kind": "chat"}],
        },
    )
    assert response.status_code == HTTP_CREATED, response.text
    return str(data_of(response)["id"])


async def _logged_in(
    context: AppContext, upstream: _Upstream, provider_id: str
) -> None:
    """完成一次设备码登录流程。Args: context, upstream, provider_id。"""
    upstream.queue(
        (200, START_BODY), (200, GRANT_BODY), (200, dict(TOKEN_BODY))
    )
    started = await context.client.post(
        f"{PROVIDERS}/{provider_id}/credential:start-login"
    )
    assert started.status_code == httpx.codes.OK, started.text
    polled = await context.client.post(
        f"{PROVIDERS}/{provider_id}/credential:poll-login",
        json={"ref": data_of(started)["ref"]},
    )
    assert polled.status_code == httpx.codes.OK, polled.text
    assert data_of(polled)["is_done"] is True


async def test_a_fresh_lane_reports_that_it_is_not_connected(
    login_context: AppContext,
) -> None:
    """验证未登录供应商状态接口返回未连接。Args: login_context。"""
    provider_id = await _codex_provider(login_context.client)
    response = await login_context.client.get(
        f"{PROVIDERS}/{provider_id}/credential"
    )
    assert response.status_code == httpx.codes.OK
    assert data_of(response)["is_connected"] is False


async def test_a_finished_login_lands_encrypted_and_never_comes_back_out(
    login_context: AppContext, upstream: _Upstream
) -> None:
    """验证登录后令牌密文落库且对外不泄露。Args: login_context, upstream。"""
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    read = await login_context.client.get(
        f"{PROVIDERS}/{provider_id}/credential"
    )
    body = read.text
    assert "at-first" not in body
    assert "rt-first" not in body
    assert data_of(read)["is_connected"] is True
    rows = await login_context.session.execute(select(LlmProviderCredential))
    stored = rows.scalars().one()
    assert "at-first" not in stored.token_enc


async def test_the_internal_face_leases_a_short_lived_token(
    login_context: AppContext, upstream: _Upstream, settings: Any
) -> None:
    """验证内部接口可下发短期访问令牌。

    Args: login_context, upstream, settings。
    """
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    response = await login_context.client.post(
        LEASE.format(id=provider_id),
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert response.status_code == httpx.codes.OK, response.text
    leased = data_of(response)
    assert leased["access_token"] == "at-first"
    assert leased["expires_at"]


async def test_the_internal_face_refuses_without_the_service_key(
    login_context: AppContext,
) -> None:
    """验证缺少服务密钥时内部下发接口返回 401。Args: login_context。"""
    provider_id = await _codex_provider(login_context.client)
    response = await login_context.client.post(LEASE.format(id=provider_id))
    assert response.status_code == HTTP_UNAUTHORIZED


async def test_leasing_a_lane_that_never_logged_in_is_a_404(
    login_context: AppContext, settings: Any
) -> None:
    """验证未登录供应商下发令牌返回 404。Args: login_context, settings。"""
    provider_id = await _codex_provider(login_context.client)
    response = await login_context.client.post(
        LEASE.format(id=provider_id),
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_a_stale_token_is_refreshed_on_this_side_before_it_goes_out(
    login_context: AppContext, upstream: _Upstream, settings: Any
) -> None:
    """验证即将过期令牌在下发前自动刷新。

    Args: login_context, upstream, settings。
    """
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    await _make_stale(login_context)
    upstream.queue((200, dict(REFRESHED_BODY)))
    before = upstream.sent
    response = await login_context.client.post(
        LEASE.format(id=provider_id),
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert response.status_code == httpx.codes.OK, response.text
    assert data_of(response)["access_token"] == "at-second"
    assert upstream.sent == before + 1


async def test_a_refresh_that_upstream_rejects_reads_as_reconnect_needed(
    login_context: AppContext, upstream: _Upstream, settings: Any
) -> None:
    """验证上游拒绝刷新时返回 409 并保留错误状态。

    Args: login_context, upstream, settings。
    """
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    await _make_stale(login_context)
    upstream.queue((400, {"error": {"message": "invalid_grant"}}))
    response = await login_context.client.post(
        LEASE.format(id=provider_id),
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert response.status_code == HTTP_CONFLICT, response.text
    read = await login_context.client.get(
        f"{PROVIDERS}/{provider_id}/credential"
    )
    assert data_of(read)["is_connected"] is True
    assert data_of(read)["last_error"]


async def test_a_lane_that_someone_else_is_refreshing_does_not_queue_up(
    login_context: AppContext, upstream: _Upstream, settings: Any
) -> None:
    """验证刷新锁被占用时不排队等待并直接返回现存令牌。

    Args: login_context, upstream, settings。
    """
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    await _make_stale(login_context)
    await _hold_the_refresh_lock(login_context, provider_id)
    before = upstream.sent
    response = await login_context.client.post(
        LEASE.format(id=provider_id),
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert response.status_code == httpx.codes.OK, response.text
    assert data_of(response)["access_token"] == "at-first"
    assert upstream.sent == before


async def _hold_the_refresh_lock(context: AppContext, provider_id: str) -> None:
    """预占指定供应商的令牌刷新锁。Args: context, provider_id。"""
    application = context.app
    store = application.state.catalog_container.llm.credentials
    cache = (
        store._cache
    )  # pyright: ignore[reportPrivateUsage]  # 理由：锁是实现细节，用例只为占住它
    await cache.set_if_absent(
        f"llm-credential-refresh:{provider_id}", "别人", ttl_s=30
    )


async def test_a_login_only_hangs_on_a_lane_that_actually_logs_in(
    login_context: AppContext,
) -> None:
    """验证端点形态供应商拒绝发起设备码登录。Args: login_context。"""
    provider_id = await _endpoint_provider(login_context.client)
    response = await login_context.client.post(
        f"{PROVIDERS}/{provider_id}/credential:start-login"
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_unknown_provider_is_a_404(
    login_context: AppContext,
) -> None:
    """验证查询不存在的供应商登录态返回 404。Args: login_context。"""
    response = await login_context.client.get(
        f"{PROVIDERS}/00000000-0000-0000-0000-000000000001/credential"
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_signing_out_removes_the_row_and_says_so_only_once(
    login_context: AppContext, upstream: _Upstream
) -> None:
    """验证退出登录删除凭据且重复退出返回 404。

    Args: login_context, upstream。
    """
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    gone = await login_context.client.delete(
        f"{PROVIDERS}/{provider_id}/credential"
    )
    assert gone.status_code == HTTP_NO_CONTENT
    again = await login_context.client.delete(
        f"{PROVIDERS}/{provider_id}/credential"
    )
    assert again.status_code == HTTP_NOT_FOUND


async def test_deleting_the_provider_takes_its_login_with_it(
    login_context: AppContext, upstream: _Upstream
) -> None:
    """验证删除供应商会级联清理登录态。Args: login_context, upstream。"""
    provider_id = await _codex_provider(login_context.client)
    await _logged_in(login_context, upstream, provider_id)
    gone = await login_context.client.delete(f"{PROVIDERS}/{provider_id}")
    assert gone.status_code == HTTP_NO_CONTENT
    rows = await login_context.session.execute(select(LlmProviderCredential))
    assert rows.scalars().all() == []


async def test_a_viewer_can_see_the_login_but_cannot_change_it(
    login_context: AppContext, sign: SignHeaders
) -> None:
    """验证只读权限可查看登录态但不能变更。Args: login_context, sign。"""
    provider_id = await _codex_provider(login_context.client)
    viewer = sign((LLM_VIEW,))
    read = await login_context.client.get(
        f"{PROVIDERS}/{provider_id}/credential", headers=viewer
    )
    assert read.status_code == httpx.codes.OK
    denied = await login_context.client.post(
        f"{PROVIDERS}/{provider_id}/credential:start-login", headers=viewer
    )
    assert denied.status_code == HTTP_FORBIDDEN


async def _make_stale(context: AppContext) -> None:
    """将已存凭据密文内的过期时间改为临期。Args: context。"""
    rows = await context.session.execute(select(LlmProviderCredential))
    row = rows.scalars().one()
    cipher = SecretCipher(SECRET, label="test")
    stale = TokenBundle(
        access_token="at-first",
        refresh_token="rt-first",
        expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(seconds=30),
    )
    row.token_enc = stale.to_cipher_text(cipher)
    await context.session.flush()
