"""验证身份识别、权限码校验与服务级密钥鉴权依赖的契约。"""

import uuid

import pytest
from starlette.requests import Request

from lib.auth import (
    CallerContext,
    SignedContext,
    encode_permissions,
    sign_context,
)
from lib.errors import PermissionDenied, Unauthenticated
from lib.utils.timeutils import utcnow
from lib.web.authdeps import (
    MODE_ANY,
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    build_auth_deps,
)

SECRET = "unit-test-edge-signing-secret-0123456789"  # 测试用签名密钥
SERVICE_KEY = "unit-test-service-key-0123456789abcdef"  # 测试用服务级密钥
CODES = ("ac:view", "ac:manage")  # 测试用权限码元组

AUTH = build_auth_deps(  # 测试复用的鉴权依赖集合
    signing_secret_of=lambda _request: SECRET,
    service_key_of=lambda _request: SERVICE_KEY,
)


def request_of(headers: dict[str, str]) -> Request:
    """构造仅包含指定请求头的最小 HTTP 请求对象。

    Args: headers。
    """
    raw = [
        (name.lower().encode("ascii"), value.encode("utf-8"))
        for name, value in headers.items()
    ]
    return Request({"type": "http", "method": "GET", "headers": raw})


def signed_headers(codes: tuple[str, ...] = CODES) -> dict[str, str]:
    """生成携带有效签名与指定权限码的身份请求头。

    Args: codes。
    """
    user_id = str(uuid.uuid4())
    permissions = encode_permissions(codes)
    expires_at = int(utcnow().timestamp()) + 60
    context = SignedContext(
        user_id=user_id,
        role="admin",
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    return {
        "X-Auth-User-Id": user_id,
        "X-Auth-Role": "admin",
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(SECRET, context),
    }


async def caller_of(codes: tuple[str, ...] = CODES) -> CallerContext:
    """通过鉴权依赖解析携带指定权限码的调用方上下文。

    Args: codes。
    """
    return await AUTH.caller(request_of(signed_headers(codes)))


async def test_signed_headers_yield_the_caller() -> None:
    """验证合法签名请求头可解析出包含预期权限码的调用方。"""
    caller = await caller_of()
    assert caller.permissions == frozenset(CODES)


async def test_headers_without_a_signature_are_401() -> None:
    """验证缺失签名请求头时拒绝访问并抛出未认证异常。"""
    with pytest.raises(Unauthenticated):
        await AUTH.caller(request_of({}))


async def test_a_message_mapper_can_say_which_step_failed() -> None:
    """验证自定义错误文案映射器可按失败原因输出说明。"""
    auth = build_auth_deps(
        signing_secret_of=lambda _request: SECRET,
        service_key_of=lambda _request: SERVICE_KEY,
        message_of=lambda reason: f"卡在：{reason}",
    )
    with pytest.raises(Unauthenticated, match="卡在：missing_headers"):
        await auth.caller(request_of({}))


async def test_holding_every_code_passes() -> None:
    """验证具备全部所需权限码的调用方通过校验。"""
    dependency = AUTH.require(*CODES)
    caller = await caller_of()
    assert await dependency(caller) is caller


async def test_missing_one_code_is_403() -> None:
    """验证缺失任一所需权限码时抛出权限不足异常。"""
    dependency = AUTH.require(*CODES)
    with pytest.raises(PermissionDenied):
        await dependency(await caller_of(codes=("ac:view",)))


async def test_any_mode_needs_only_one_code() -> None:
    """验证任一模式仅需具备其中一个权限码即可通过。"""
    dependency = AUTH.require(*CODES, mode=MODE_ANY)
    caller = await caller_of(codes=("ac:view",))
    assert await dependency(caller) is caller


async def test_any_mode_still_refuses_a_caller_with_none_of_them() -> None:
    """验证任一模式下完全不具备所需权限码仍被拒绝。"""
    dependency = AUTH.require(*CODES, mode=MODE_ANY)
    with pytest.raises(PermissionDenied):
        await dependency(await caller_of(codes=("other:code",)))


async def test_the_dependency_declares_the_codes_it_wants() -> None:
    """验证权限依赖对象对外暴露所需权限码集合与匹配模式属性。"""
    dependency = AUTH.require(*CODES, mode=MODE_ANY)
    assert getattr(dependency, REQUIRED_CODES_ATTR) == frozenset(CODES)
    assert getattr(dependency, REQUIRED_MODE_ATTR) == MODE_ANY


async def test_a_missing_service_key_is_refused() -> None:
    """验证请求缺失服务级密钥时默认拒绝访问。"""
    with pytest.raises(Unauthenticated):
        await AUTH.service_key(request_of({}))


async def test_a_wrong_service_key_is_refused() -> None:
    """验证请求携带错误服务级密钥时拒绝访问。"""
    with pytest.raises(Unauthenticated):
        await AUTH.service_key(request_of({"X-Service-Key": "nope"}))


async def test_an_unconfigured_service_key_refuses_everyone() -> None:
    """验证服务级密钥为空配置时拒绝所有请求。"""
    auth = build_auth_deps(
        signing_secret_of=lambda _request: SECRET,
        service_key_of=lambda _request: "",
    )
    with pytest.raises(Unauthenticated):
        await auth.service_key(request_of({"X-Service-Key": ""}))


async def test_the_exact_service_key_passes() -> None:
    """验证服务级密钥完全匹配时校验通过且返回空值。"""
    request = request_of({"X-Service-Key": SERVICE_KEY})
    assert await AUTH.service_key(request) is None
