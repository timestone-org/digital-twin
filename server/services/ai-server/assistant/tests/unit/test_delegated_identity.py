"""验证长回合中委托身份头的转发、缓存复用、并发隔离与续签契约。"""

import asyncio

import httpx
import pytest

from ai_assistant.upstream import AuthClient, DelegatedIdentity, PlatformClient
from ai_assistant.upstream.auth import AuthUnavailable
from ai_assistant.upstream.identity import caller_headers
from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
    sign_named_context,
)
from lib.utils.timeutils import utcnow

USER = "01a03634-71b9-7038-880a-ce129b09b7d1"  # 测试用户标识
OTHER = "01a03634-71b9-7038-880a-ce129b09b7d2"  # 另一测试用户标识


def _exp(in_s: int) -> str:
    """生成相对当前时间偏移的过期时间戳字符串。

    Args: in_s。
    """
    return str(int(utcnow().timestamp()) + in_s)


def _headers(user_id: str, left_s: int, sig: str = "old") -> dict[str, str]:
    """构造带签名与剩余有效期的委托身份请求头。

    Args: user_id, left_s, sig。
    """
    return {
        "X-Auth-User-Id": user_id,
        "X-Auth-Permissions": "W10",
        "X-Auth-Exp": _exp(left_s),
        "X-Auth-Sig": sig,
    }


def _auth(minted: dict[str, str], seen: list[str] | None = None) -> AuthClient:
    """构造返回固定签发头的鉴权客户端替身。

    Args: minted, seen。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求路径并返回预设签发头。

        Args: request。
        """
        if seen is not None:
            seen.append(request.url.path)
        return httpx.Response(200, headers=minted)

    client = AuthClient(
        base_url="http://auth.test", service_key="k" * 32, timeout_s=3
    )
    client.use_transport(httpx.MockTransport(handler))
    return client


def _platform(
    identity: DelegatedIdentity, sent: list[httpx.Headers]
) -> PlatformClient:
    """构造记录出站请求头的平台客户端替身。

    Args: identity, sent。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """收集请求头并返回空列表响应。

        Args: request。
        """
        sent.append(request.headers)
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"items": [], "page": 1, "size": 200, "total": 0},
            },
        )

    client = PlatformClient(
        base_url="http://platform.test", timeout_s=5, identity=identity
    )
    client.use_transport(httpx.MockTransport(handler))
    return client


async def test_headers_with_time_left_go_out_untouched() -> None:
    """验证有效期充足的委托身份头会原样透传。"""
    identity = DelegatedIdentity(_auth(_headers(USER, 60, "new")))
    sent: list[httpx.Headers] = []

    await _platform(identity, sent).list_sources(_headers(USER, 300))

    assert sent[0]["x-auth-sig"] == "old"


async def test_headers_near_expiry_are_swapped_before_the_call() -> None:
    """验证临近过期的委托身份头会在调用前自动续签替换。"""
    identity = DelegatedIdentity(_auth(_headers(USER, 60, "new")))
    sent: list[httpx.Headers] = []

    await _platform(identity, sent).list_sources(_headers(USER, 3))

    assert sent[0]["x-auth-sig"] == "new"


async def test_an_already_expired_set_is_swapped_too() -> None:
    """验证已过期的委托身份头同样会在调用前续签替换。"""
    identity = DelegatedIdentity(_auth(_headers(USER, 60, "new")))
    sent: list[httpx.Headers] = []

    await _platform(identity, sent).list_sources(_headers(USER, -10))

    assert sent[0]["x-auth-sig"] == "new"


async def test_the_new_set_is_reused_across_calls() -> None:
    """验证新签发的委托身份头会在后续调用中缓存复用。"""
    trips: list[str] = []
    identity = DelegatedIdentity(_auth(_headers(USER, 60, "new"), trips))
    sent: list[httpx.Headers] = []
    platform = _platform(identity, sent)

    stale = _headers(USER, 1)
    for _ in range(3):
        await platform.list_sources(stale)

    assert len(trips) == 1
    assert [one["x-auth-sig"] for one in sent] == ["new", "new", "new"]


async def test_two_users_never_share_a_minted_set() -> None:
    """验证不同用户的委托身份缓存相互隔离。"""
    identity = DelegatedIdentity(_auth(_headers(USER, 60, "mine")))
    sent: list[httpx.Headers] = []
    platform = _platform(identity, sent)

    await platform.list_sources(_headers(USER, 1))
    await platform.list_sources(_headers(OTHER, 300))

    assert sent[1]["x-auth-user-id"] == OTHER
    assert sent[1]["x-auth-sig"] == "old"


async def test_a_caller_without_a_user_id_is_not_signed_for() -> None:
    """验证缺少用户标识的请求不会触发代签发。"""
    trips: list[str] = []
    identity = DelegatedIdentity(_auth(_headers(USER, 60, "new"), trips))
    sent: list[httpx.Headers] = []

    await _platform(identity, sent).list_sources({"X-Auth-Sig": "orphan"})

    assert trips == []
    assert sent[0]["x-auth-sig"] == "orphan"


async def test_auth_being_down_is_raised_not_swallowed() -> None:
    """验证鉴权服务不可用时会抛出异常而不回退使用旧头。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回服务不可用响应。

        Args: _request。
        """
        return httpx.Response(503)

    auth = AuthClient(
        base_url="http://auth.test", service_key="k" * 32, timeout_s=3
    )
    auth.use_transport(httpx.MockTransport(handler))
    sent: list[httpx.Headers] = []

    with pytest.raises(AuthUnavailable):
        await _platform(DelegatedIdentity(auth), sent).list_sources(
            _headers(USER, 1)
        )

    assert sent == []


async def test_the_service_key_goes_with_every_reissue() -> None:
    """验证每次续签请求都会携带服务级密钥请求头。"""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求头并返回新签发身份头。

        Args: request。
        """
        seen.update(request.headers)
        return httpx.Response(200, headers=_headers(USER, 60, "new"))

    auth = AuthClient(
        base_url="http://auth.test", service_key="k" * 32, timeout_s=3
    )
    auth.use_transport(httpx.MockTransport(handler))

    await DelegatedIdentity(auth).fresh(_headers(USER, 1))

    assert seen["x-service-key"] == "k" * 32


async def test_one_slow_renewal_does_not_hold_up_another_user() -> None:
    """验证单个用户的慢续签不会阻塞其他用户的身份续签。"""
    release = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        """阻塞指定用户的续签并立即响应其他用户。

        Args: request。
        """
        if USER in request.url.path:
            await release.wait()
        return httpx.Response(200, headers=_headers(OTHER, 300, "new"))

    auth = AuthClient(
        base_url="http://auth.test", service_key="k" * 32, timeout_s=3
    )
    auth.use_transport(httpx.MockTransport(handler))
    identity = DelegatedIdentity(auth)
    stuck = asyncio.create_task(identity.fresh(_headers(USER, 1)))
    await asyncio.sleep(0)
    try:
        other = await asyncio.wait_for(
            identity.fresh(_headers(OTHER, 1)), timeout=1
        )
        assert other["X-Auth-Sig"] == "new"
        assert not stuck.done()
    finally:
        release.set()
        await stuck


async def test_forwarding_and_reissue_preserve_the_account_name_claim() -> None:
    """验证转发与续签均完整保留账号名声明与签名头。"""
    context = SignedContext(USER, "reader", encode_permissions([]), 1999999999)
    name = encode_identity("合成账号")
    signed = {
        "X-Auth-User-Id": USER,
        "X-Auth-Username": name,
        "X-Auth-Role": context.role,
        "X-Auth-Permissions": context.permissions_b64,
        "X-Auth-Exp": str(context.expires_at),
        "X-Auth-Sig": sign_context("local-identity", context),
        "X-Auth-Sig-V2": sign_named_context("local-identity", context, name),
    }
    client = _auth(signed)
    try:
        assert caller_headers(signed) == signed
        assert await client.reissue_headers(USER) == signed
    finally:
        await client.close()
