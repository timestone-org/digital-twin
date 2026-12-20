"""模板配置写入的权限、幂等与审计身份。"""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from platform_server.apps.modeling.deps import (
    WriteGate,
    get_instance_write_context,
    get_manage_context,
    get_publish_context,
)
from platform_server.apps.modeling.services.pipeline_service import Actor


@dataclass(frozen=True)
class ConfigurationWriteContext:
    """模板或实例配置写入的上下文信息。"""

    gate: WriteGate
    actor: Actor


def _context(request: Request, gate: WriteGate) -> ConfigurationWriteContext:
    """组装配置写入上下文。Args: request, gate。"""
    return ConfigurationWriteContext(
        gate=gate,
        actor=Actor(
            user_id=str(gate.caller.user_id),
            name=gate.caller.username,
            source_ip=request.client.host if request.client else None,
        ),
    )


def get_template_write(
    request: Request, gate: Annotated[WriteGate, Depends(get_manage_context)]
) -> ConfigurationWriteContext:
    """提供模板写操作上下文。Args: request, gate。"""
    return _context(request, gate)


def get_instance_write(
    request: Request,
    gate: Annotated[WriteGate, Depends(get_instance_write_context)],
) -> ConfigurationWriteContext:
    """提供实例写操作上下文。Args: request, gate。"""
    return _context(request, gate)


def get_instance_publish(
    request: Request, gate: Annotated[WriteGate, Depends(get_publish_context)]
) -> ConfigurationWriteContext:
    """提供实例发布操作上下文。Args: request, gate。"""
    return _context(request, gate)
