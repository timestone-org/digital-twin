"""建模配置写入的权限、幂等与审计身份。"""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from lib.auth import CallerContext
from platform_server.apps.modeling.deps import (
    WriteGate,
    get_manage_context,
    require_modeling_manage,
    require_modeling_publish,
)
from platform_server.apps.modeling.services.pipeline_service import Actor


@dataclass(frozen=True)
class ConfigurationWriteContext:
    """模板发布写入的上下文信息。"""

    gate: WriteGate
    actor: Actor


def _actor_from(request: Request, caller: CallerContext) -> Actor:
    """从请求来源与调用者构造操作人信息。Args: request, caller。"""
    return Actor(
        user_id=str(caller.user_id),
        name=caller.username,
        source_ip=request.client.host if request.client else None,
    )


def get_manage_actor(
    request: Request,
    caller: Annotated[CallerContext, Depends(require_modeling_manage)],
) -> Actor:
    """提供带来源地址的模板管理写操作人身份。Args: request, caller。"""
    return _actor_from(request, caller)


def get_publish_actor(
    request: Request,
    caller: Annotated[CallerContext, Depends(require_modeling_publish)],
) -> Actor:
    """提供带来源地址的模型发布写操作人身份。Args: request, caller。"""
    return _actor_from(request, caller)


def get_template_write(
    request: Request, gate: Annotated[WriteGate, Depends(get_manage_context)]
) -> ConfigurationWriteContext:
    """提供模板写操作上下文。Args: request, gate。"""
    return ConfigurationWriteContext(
        gate=gate, actor=_actor_from(request, gate.caller)
    )
