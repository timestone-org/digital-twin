"""建模写命令的请求指纹与持久执行装配。"""

from datetime import datetime

from fastapi import Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors import ValidationFailed
from lib.utils.timeutils import utcnow
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.apps.modeling.services.command_policy import fingerprint
from platform_server.apps.modeling.services.operator_audit import (
    OperatorIdentity,
    resolve_operator,
)
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.container import Container
from platform_server.deps import get_container


def get_command_now() -> datetime:
    """返回当前命令时间戳。"""
    return utcnow()


def get_operator_identity(
    request: Request,
    caller: CallerContext,
    *,
    container: Container | None = None,
) -> OperatorIdentity:
    """解析请求中的外部操作者身份。Args: request, caller, container。"""
    headers = request.headers.getlist("X-Modeling-Operator-Id")
    if len(headers) > 1:
        raise ValidationFailed("外部操作者标识只能提交一次")
    resolved = container if container is not None else get_container(request)
    return resolve_operator(
        caller,
        headers[0] if headers else None,
        resolved.settings.modeling_trusted_operator_accounts,
        request.client.host if request.client else None,
    )


async def build_command_gate(
    request: Request,
    response: Response,
    container: Container,
    caller: CallerContext,
    idempotency_key: str | None,
    session: AsyncSession,
    sessions: Sessions,
) -> DurableModelingGate:
    """装配建模写命令的持久执行器。

    Args: request, response, container, caller, idempotency_key, session,
        sessions。
    """
    identity = get_operator_identity(request, caller, container=container)
    return DurableModelingGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        session=session,
        sessions=sessions,
        request_hash=fingerprint(
            request.method,
            request.url.path,
            await request.body(),
            identity.external_operator_id,
        ),
        on_command=lambda command_id: response.headers.__setitem__(
            "Modeling-Command-Id", command_id
        ),
        clock=get_command_now,
        operator=identity,
    )
