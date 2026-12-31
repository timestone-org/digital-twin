"""提供建模幂等创建回执的任务字段与服务地址补齐能力。"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from pydantic import BaseModel, JsonValue, RootModel, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas import ModelDeploymentOut
from platform_server.apps.modeling.schemas.template import (
    ModelingInstanceOut,
    ModelingTemplateOut,
)
from platform_server.apps.modeling.services import (
    instance_service,
    model_service,
    template_service,
)
from platform_server.apps.modeling.services.serving_contract import (
    invoke_url,
    signature_url,
)

if TYPE_CHECKING:
    from platform_server.deps import WriteGate

type TaskResult = (
    ModelDeploymentOut | ModelingInstanceOut | ModelingTemplateOut
)


class TaskReceipt(RootModel[dict[str, JsonValue]]):
    """原样保存首次响应载荷的对象模型。"""

    @property
    def id(self) -> uuid.UUID:
        """返回响应载荷中的资源标识。"""
        return uuid.UUID(str(self.root["id"]))


@dataclass(frozen=True)
class TaskCommand[ResultT: TaskResult]:
    """封装带幂等端点与目标输出模型的创建命令。"""

    endpoint: str
    model: type[ResultT]
    action: Callable[[], Awaitable[ResultT]]


async def run_task_once[ResultT: TaskResult](
    session: AsyncSession,
    gate: "WriteGate",
    command: TaskCommand[ResultT],
) -> ResultT:
    """幂等执行命令并补齐回执中的任务及地址字段。

    Args: session, gate, command。
    """

    async def action() -> TaskReceipt:
        """执行目标命令并封装首次响应载荷。"""
        result = await command.action()
        return TaskReceipt.model_validate(
            result.model_dump(mode="json", by_alias=True)
        )

    receipt = await gate.run_once(
        endpoint=command.endpoint, model=TaskReceipt, action=action
    )
    payload = await payload_with_task(session, command.model, receipt.root)
    return command.model.model_validate(payload)


def requires_task(model: type[BaseModel]) -> bool:
    """判断输出模型是否需要补齐任务字段。Args: model。"""
    return model in (
        ModelDeploymentOut,
        ModelingInstanceOut,
        ModelingTemplateOut,
    )


async def payload_with_task(
    session: AsyncSession,
    model: type[BaseModel],
    payload: dict[str, JsonValue],
) -> dict[str, JsonValue]:
    """补齐回执载荷中缺失的任务与调用地址字段。

    Args: session, model, payload。
    """
    if not requires_task(model):
        return payload
    result = dict(payload)
    if "task" not in result:
        result["task"] = await _task_of_receipt(session, model, payload)
    if model is ModelDeploymentOut:
        task = TypeAdapter[ModelTask](ModelTask).validate_python(result["task"])
        code = str(result["code"])
        result.setdefault("invoke_url", invoke_url(code, task))
        result.setdefault("signature_url", signature_url(code))
    return result


async def _task_of_receipt(
    session: AsyncSession,
    model: type[BaseModel],
    payload: dict[str, JsonValue],
) -> ModelTask:
    """根据回执关联资源查询对应的模型任务类型。

    Args: session, model, payload。
    """
    if model is ModelDeploymentOut:
        version_id = uuid.UUID(str(payload["model_version_id"]))
        return (await model_service.get_version(session, version_id)).task
    resource_id = uuid.UUID(str(payload["id"]))
    if model is ModelingTemplateOut:
        return (await template_service.get_template(session, resource_id)).task
    return (await instance_service.get_instance(session, resource_id)).task
