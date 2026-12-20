"""提供基于签名身份头与服务级密钥的请求鉴权及权限校验依赖。"""

import hmac
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from lib.auth.context import CallerContext
from lib.auth.edge_headers import decode_caller
from lib.errors import PermissionDenied, Unauthenticated
from lib.utils.timeutils import utcnow

REQUIRED_CODES_ATTR = "__auth_required_codes__"  # 端点所需权限码属性名
REQUIRED_MODE_ATTR = "__auth_required_mode__"  # 端点权限校验模式属性名

MODE_ALL = "all"  # 需持有全部权限码
MODE_ANY = "any"  # 持有任一权限码即可

type SecretReader = Callable[[Request], str]  # 从请求读取密钥的函数
type MessageOf = Callable[[str], str]  # 将失败原因映射为提示语的函数

type CallerDependency = Callable[[Request], Awaitable[CallerContext]]
type ServiceKeyDependency = Callable[[Request], Awaitable[None]]
type PermissionDependency = Callable[[CallerContext], Awaitable[CallerContext]]

_DEFAULT_MESSAGE = "身份信息缺失或已过期，请重新登录"  # 默认认证失败提示语


def _default_message_of(reason: str) -> str:
    """返回默认认证失败提示语。

    Args: reason。
    """
    del reason
    return _DEFAULT_MESSAGE


@dataclass(frozen=True)
class AuthDeps:
    """封装单个服务的身份解析、服务密钥校验与权限校验依赖。"""

    caller: CallerDependency
    service_key: ServiceKeyDependency
    require: Callable[..., PermissionDependency]


def build_auth_deps(
    *,
    signing_secret_of: SecretReader,
    service_key_of: SecretReader,
    message_of: MessageOf = _default_message_of,
) -> AuthDeps:
    """构造用于请求鉴权与权限校验的依赖集合。

    Args: signing_secret_of, service_key_of, message_of。
    """
    caller = _build_caller(signing_secret_of, message_of)
    return AuthDeps(
        caller=caller,
        service_key=_build_service_key(service_key_of),
        require=_build_require(caller),
    )


def _build_caller(
    signing_secret_of: SecretReader, message_of: MessageOf
) -> CallerDependency:
    """构造调用者身份解析依赖。

    Args: signing_secret_of, message_of。
    """

    async def get_caller(request: Request) -> CallerContext:
        """解析并校验请求中的签名身份头以获取调用者上下文。

        Args: request。
        """
        outcome = decode_caller(
            request.headers,
            signing_secret=signing_secret_of(request),
            now=utcnow(),
        )
        if outcome.caller is None:
            raise Unauthenticated(message_of(outcome.reason))
        return outcome.caller

    return get_caller


def _build_service_key(service_key_of: SecretReader) -> ServiceKeyDependency:
    """构造内部端点服务级密钥校验依赖。

    Args: service_key_of。
    """

    async def require_service_key(request: Request) -> None:
        """校验内部请求携带的服务级密钥是否有效。

        Args: request。
        """
        expected = service_key_of(request)
        given = request.headers.get("X-Service-Key")
        if not expected or not given:
            raise Unauthenticated("服务级密钥缺失")
        if not hmac.compare_digest(expected, given):
            raise Unauthenticated("服务级密钥不符")

    return require_service_key


def _build_require(
    caller: CallerDependency,
) -> Callable[..., PermissionDependency]:
    """构造按权限码校验调用者访问权限的依赖工厂。

    Args: caller。
    """

    def require(*codes: str, mode: str = MODE_ALL) -> PermissionDependency:
        """声明端点所需的权限码与校验模式并返回校验依赖。

        Args: codes, mode（all 全持有或 any 任一持有）。
        """
        required = frozenset(codes)

        async def dependency(
            context: Annotated[CallerContext, Depends(caller)],
        ) -> CallerContext:
            """校验当前调用者是否满足端点声明的权限要求。

            Args: context。
            """
            satisfied = (
                context.has_any(required)
                if mode == MODE_ANY
                else context.has_all(required)
            )
            if not satisfied:
                raise PermissionDenied("没有该操作的权限")
            return context

        setattr(dependency, REQUIRED_CODES_ATTR, required)
        setattr(dependency, REQUIRED_MODE_ATTR, mode)
        return dependency

    return require
