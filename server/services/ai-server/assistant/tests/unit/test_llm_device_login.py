"""验证设备码登录两步编排、句柄隔离与并发单飞契约。"""

import asyncio
import datetime as dt
import uuid
from typing import Any, cast

import httpx
import pytest

from ai_server.apps.llm_providers.errors import LlmLoginSessionExpired
from ai_server.apps.llm_providers.services.device_login import DeviceLogin
from ai_server.apps.llm_providers.services.oauth_client import OAuthClient
from ai_server.apps.llm_providers.services.tokens import TokenBundle
from lib.testing import InMemoryCache

ACTOR = str(uuid.uuid4())  # 测试操作者标识
PROVIDER = uuid.uuid4()  # 测试供应商标识

START_BODY = {  # 设备码启动响应示例
    "device_auth_id": "deviceauth_secret",
    "user_code": "ABCD-1234",
    "interval": "5",
    "expires_at": "2099-01-01T00:00:00+00:00",
}
GRANT_BODY = {  # 授权码轮询响应示例
    "authorization_code": "code-1",
    "code_verifier": "ver-from-server",
}
TOKEN_BODY = {  # 令牌交换响应示例
    "access_token": "at-1",
    "refresh_token": "rt-1",
    "expires_in": 3600,
}


class _Saved:
    """记录已保存的令牌包及关联信息。"""

    def __init__(self) -> None:
        """初始化记录容器。"""
        self.bundles: list[TokenBundle] = []
        self.providers: list[uuid.UUID] = []
        self.actors: list[str | None] = []

    async def save(
        self,
        provider_id: uuid.UUID,
        bundle: TokenBundle,
        *,
        auth_mode: str,
        actor: str | None,
    ) -> None:
        """保存并校验一次登录产出的令牌包。

        Args: provider_id, bundle, auth_mode, actor。
        """
        assert auth_mode == "chatgpt"
        self.bundles.append(bundle)
        self.providers.append(provider_id)
        self.actors.append(actor)


def _login(*bodies: tuple[int, dict[str, Any]]) -> tuple[DeviceLogin, _Saved]:
    """构造带模拟上游响应的设备码登录服务及记录器。

    Args: bodies。
    """
    calls = iter(bodies)

    def handle(_request: httpx.Request) -> httpx.Response:
        """按顺序返回预设的 HTTP 响应。

        Args: _request。
        """
        status, body = next(calls)
        return httpx.Response(status, json=body)

    saved = _Saved()
    return (
        DeviceLogin(
            oauth=OAuthClient(
                httpx.AsyncClient(transport=httpx.MockTransport(handle))
            ),
            cache=InMemoryCache(),
            store=saved,
        ),
        saved,
    )


async def test_the_browser_gets_a_handle_not_the_device_auth_id() -> None:
    """验证启动登录仅返回不透明句柄而非上游 device_auth_id。"""
    login, _ = _login((200, START_BODY))
    started = await login.start(PROVIDER)
    assert started.ref != START_BODY["device_auth_id"]
    assert started.user_code == "ABCD-1234"


async def test_an_unknown_handle_reads_as_expired() -> None:
    """验证轮询不存在的句柄时抛出登录已过期错误。"""
    login, _ = _login()
    with pytest.raises(LlmLoginSessionExpired):
        await login.poll("没这个句柄", provider_id=PROVIDER, actor=ACTOR)


async def test_a_pending_poll_keeps_waiting() -> None:
    """验证上游返回授权等待状态时轮询保持未完成。"""
    login, saved = _login(
        (200, START_BODY),
        (403, {}),
        (403, {}),
    )
    started = await login.start(PROVIDER)
    first = await login.poll(started.ref, provider_id=PROVIDER, actor=ACTOR)
    assert first.is_done is False
    second = await login.poll(started.ref, provider_id=PROVIDER, actor=ACTOR)
    assert second.is_done is False
    assert saved.bundles == []


async def test_a_finished_poll_saves_the_bundle_and_burns_the_handle() -> None:
    """验证轮询成功后保存令牌并作废登录句柄。"""
    login, saved = _login(
        (200, START_BODY),
        (200, GRANT_BODY),
        (200, TOKEN_BODY),
    )
    started = await login.start(PROVIDER)
    done = await login.poll(started.ref, provider_id=PROVIDER, actor=ACTOR)
    assert done.is_done is True
    assert saved.bundles[0].access_token == "at-1"
    assert saved.actors == [ACTOR]
    assert saved.providers == [PROVIDER]
    with pytest.raises(LlmLoginSessionExpired):
        await login.poll(started.ref, provider_id=PROVIDER, actor=ACTOR)


async def test_a_handle_that_lost_its_provider_reads_as_expired() -> None:
    """验证缓存中供应商标识非法的句柄被判定为已过期。"""
    cache = InMemoryCache()
    await cache.set_json(
        "platform:llm-device-login:ref-1",
        {"provider_id": "不是 uuid", "device_auth_id": "d", "user_code": "u"},
        ttl_s=60,
    )
    made = DeviceLogin(
        oauth=OAuthClient(httpx.AsyncClient()), cache=cache, store=_Saved()
    )
    with pytest.raises(LlmLoginSessionExpired):
        await made.poll("ref-1", provider_id=PROVIDER, actor=ACTOR)


async def test_a_handle_polled_under_another_provider_is_refused() -> None:
    """验证跨供应商使用同一登录句柄轮询时被拒绝。"""
    login, saved = _login((200, START_BODY))
    started = await login.start(PROVIDER)
    with pytest.raises(LlmLoginSessionExpired):
        await login.poll(started.ref, provider_id=uuid.uuid4(), actor=ACTOR)
    assert saved.bundles == []


async def test_concurrent_poll_same_handle_is_single_flight() -> None:
    """验证同一登录句柄并发轮询时单飞执行且仅落库一次。"""
    poll_started = asyncio.Event()
    release_poll = asyncio.Event()
    poll_calls = 0
    exchange_calls = 0

    class _SlowOAuth:
        """模拟可阻塞轮询的 OAuth 客户端替身。"""

        async def start_device_code(self) -> Any:
            """返回预设的设备码启动结果。"""
            return type(
                "Started",
                (),
                {
                    "device_auth_id": "dev-1",
                    "user_code": "ABCD-1234",
                    "verification_uri": "https://example.test/verify",
                    "interval_s": 5,
                    "expires_in_s": 300,
                },
            )()

        async def poll_device_code(self, **_kwargs: Any) -> Any:
            """阻塞至放行事件后返回模拟授权结果。

            Args: _kwargs。
            """
            nonlocal poll_calls
            poll_calls += 1
            poll_started.set()
            await release_poll.wait()
            return type(
                "Polled",
                (),
                {"grant": object(), "interval_s": 5},
            )()

        async def exchange_code(self, _grant: object) -> TokenBundle:
            """返回模拟的令牌包并计数。

            Args: _grant。
            """
            nonlocal exchange_calls
            exchange_calls += 1
            return TokenBundle(
                access_token="at-1",
                refresh_token="rt-1",
                expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(hours=1),
            )

    saved = _Saved()
    login = DeviceLogin(
        oauth=cast("Any", _SlowOAuth()),
        cache=InMemoryCache(),
        store=saved,
    )
    started = await login.start(PROVIDER)

    first = asyncio.create_task(
        login.poll(started.ref, provider_id=PROVIDER, actor=ACTOR)
    )
    await poll_started.wait()
    second = await login.poll(started.ref, provider_id=PROVIDER, actor=ACTOR)
    assert second.is_done is False
    release_poll.set()
    first_result = await first

    assert first_result.is_done is True
    assert poll_calls == 1
    assert exchange_calls == 1
    assert len(saved.bundles) == 1
