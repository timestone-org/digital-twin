"""提供接口层的身份鉴权、容器获取与幂等键提取依赖。"""

from typing import Annotated

from fastapi import Header, Request

from lib.auth import (
    REASON_BAD_EXPIRY,
    REASON_BAD_SIGNATURE,
    REASON_BAD_SUBJECT,
    REASON_MISSING,
    REASON_TRUNCATED,
)
from lib.idempotency import normalize_idempotency_key
from lib.web.authdeps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    build_auth_deps,
)
from opcua_server.container import Container

__all__ = [
    "PERM_MANAGE",
    "PERM_OPERATE",
    "PERM_VIEW",
    "REQUIRED_CODES_ATTR",
    "REQUIRED_MODE_ATTR",
    "get_caller",
    "get_container",
    "get_idempotency_key",
    "require",
    "require_service_key",
]

PERM_VIEW = "opcua:view"  # 查看权限码
PERM_OPERATE = "opcua:operate"  # 操作权限码
PERM_MANAGE = "opcua:manage"  # 管理权限码

_MESSAGES = {  # 身份校验失败提示
    REASON_TRUNCATED: "权限集过大，边缘未能完整下发",
    REASON_MISSING: "缺少身份头，请经边缘网关访问",
    REASON_BAD_EXPIRY: "身份头的过期时刻不是整数",
    REASON_BAD_SIGNATURE: "身份头签名不符或已过期",
    REASON_BAD_SUBJECT: "身份头的主体不是合法标识",
}


def get_container(request: Request) -> Container:
    """从请求上下文获取服务组合根。

    Args: request。
    """
    container = request.app.state.container
    if not isinstance(container, Container):  # pragma: no cover  # 装配期保障
        raise RuntimeError("应用未装配 container")
    return container


def get_idempotency_key(
    idempotency_key: Annotated[str | None, Header()] = None,
) -> str | None:
    """从请求头提取并规范化幂等键。

    Args: idempotency_key。
    """
    return normalize_idempotency_key(idempotency_key)


def _message_of(reason: str) -> str:
    """将身份校验失败原因映射为用户提示文案。

    Args: reason。
    """
    return _MESSAGES.get(reason, "身份头无效")


def _signing_secret_of(request: Request) -> str:
    """从请求上下文读取边缘签名密钥。

    Args: request。
    """
    settings = get_container(request).settings
    return settings.edge_signing_secret.get_secret_value()


def _service_key_of(request: Request) -> str:
    """从请求上下文读取内部服务密钥。

    Args: request。
    """
    return get_container(request).settings.edge_service_key.get_secret_value()


_auth = build_auth_deps(
    signing_secret_of=_signing_secret_of,
    service_key_of=_service_key_of,
    message_of=_message_of,
)

get_caller = _auth.caller
require = _auth.require
require_service_key = _auth.service_key
