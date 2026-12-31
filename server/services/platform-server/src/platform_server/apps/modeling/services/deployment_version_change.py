"""校验并记录锁定部署上的模型版本变更。"""

import uuid

from pydantic import JsonValue, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import deployment_switch as switches
from platform_server.apps.modeling.crud import model_version_crud
from platform_server.apps.modeling.errors import (
    ModelVersionNotFound,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.management_errors import (
    DeploymentRevisionConflict,
    DeploymentSignatureChanged,
    DeploymentVersionMismatch,
)
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelVersion,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.operators import OperatorRegistryError
from platform_server.apps.modeling.schemas.management import DeploymentSwitchIn
from platform_server.apps.modeling.services.input_defaults import (
    FrozenInputDefault,
    leading_frozen_defaults,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_list
from platform_server.apps.modeling.services.management_guard import (
    require_active_version,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.serving import (
    SERVING_FROZEN_DEFAULT_FORMATS,
)
from platform_server.apps.modeling.services.template_service import record_audit


def require_revision(
    deployment: ModelingDeployment, expected: int | None
) -> None:
    """核对调用方提供的部署修订号。Args: deployment, expected。"""
    if expected is not None and (deployment.revision or 1) != expected:
        raise DeploymentRevisionConflict("部署已修改，请重新读取")


async def require_deployment_version(
    session: AsyncSession, deployment: ModelingDeployment
) -> ModelVersion:
    """按部署指向的精确版本表加载关联模型版本，缺失时报错。

    Args: session, deployment。
    """
    version = await model_version_crud.get_for_deployment(session, deployment)
    if version is None:
        raise ModelVersionNotFound("部署关联的模型版本不存在")
    return version


async def change_version(
    session: AsyncSession,
    deployment: ModelingDeployment,
    payload: DeploymentSwitchIn,
    actor: Actor,
    rollback_of: uuid.UUID | None = None,
    *,
    source: ModelVersion | None = None,
    target: ModelVersion | None = None,
) -> ModelVersion:
    """在锁定的部署上校验目标并记录切换，返回生效版本。

    Args: session, deployment, payload, actor, rollback_of, source, target。
    """
    require_revision(deployment, payload.expected_revision)
    resolved_source = (
        source
        if source is not None
        else await require_deployment_version(session, deployment)
    )
    resolved_target = await require_active_version(
        session, payload.model_version_id, loaded=target
    )
    require_compatible_version(resolved_source, resolved_target, payload)
    if resolved_source.id == resolved_target.id:
        return resolved_target
    _apply_version(deployment, resolved_target)
    switches.add_switch(
        session,
        _switch_row(
            deployment,
            resolved_source,
            resolved_target,
            payload,
            (actor, rollback_of),
        ),
    )
    record_audit(
        session,
        actor,
        (
            "deployment_version_rolled_back"
            if rollback_of
            else "deployment_version_switched"
        ),
        deployment.id,
        (
            {"model_version_id": str(resolved_source.id)},
            {
                "model_version_id": str(resolved_target.id),
                "revision": deployment.revision,
            },
        ),
    )
    return resolved_target


def _apply_version(
    deployment: ModelingDeployment, target: ModelVersion
) -> None:
    """更新部署指向的目标版本并递增修订号。Args: deployment, target。"""
    deployment.model_version_id = (
        target.id if target.task != "rule_calculation" else None
    )
    deployment.rule_version_id = (
        target.id if target.task == "rule_calculation" else None
    )
    deployment.revision = (deployment.revision or 1) + 1


def require_compatible_version(
    source: ModelVersion, target: ModelVersion, payload: DeploymentSwitchIn
) -> None:
    """校验目标的归属、任务和签名。Args: source, target, payload。"""
    if source.pipeline_id != target.pipeline_id or source.task != target.task:
        raise DeploymentVersionMismatch("请选择同一模型且任务类型相同的版本")
    if not target.servable:
        raise ModelVersionUnservable("目标模型版本不可服务")
    if (
        _signature_contract(source) != _signature_contract(target)
        and not payload.is_signature_change_confirmed
    ):
        raise DeploymentSignatureChanged(
            "模型输入输出签名已改变，请核对并显式确认"
        )


def _switch_row(
    deployment: ModelingDeployment,
    source: ModelVersion,
    target: ModelVersion,
    payload: DeploymentSwitchIn,
    context: tuple[Actor, uuid.UUID | None],
) -> ModelingDeploymentSwitch:
    """构造部署版本切换历史记录。

    Args: deployment, source, target, payload, context。
    """
    actor, rollback_of = context
    return ModelingDeploymentSwitch(
        deployment_id=deployment.id,
        deployment_code=deployment.code,
        from_model_id=source.id if source.task != "rule_calculation" else None,
        from_rule_id=source.id if source.task == "rule_calculation" else None,
        to_model_id=target.id if target.task != "rule_calculation" else None,
        to_rule_id=target.id if target.task == "rule_calculation" else None,
        revision=deployment.revision,
        rollback_of_id=rollback_of,
        is_signature_change_confirmed=payload.is_signature_change_confirmed,
        created_by_name=actor.name,
    )


def _signature_contract(version: ModelVersion) -> dict[str, JsonValue]:
    """提取用于版本兼容性比对的签名契约。Args: version。"""
    signature = TypeAdapter(dict[str, JsonValue]).validate_python(
        version.signature_json
    )
    inputs = signature.get("inputs")
    if not isinstance(inputs, list) or not inputs:
        return {
            "inputs": version.feature_keys,
            "data_period": signature.get("data_period"),
            "output": {"key": version.target_key, "task": version.task},
            "rule_result": _rule_result_contract(version),
        }
    defaults = _confirmed_frozen_defaults(version)
    return {
        "format_version": signature.get("format_version"),
        "requires_timestamp": signature.get("requires_timestamp"),
        "data_period": signature.get("data_period"),
        "inputs": [
            _input_contract(item, defaults)
            for item in inputs
            if isinstance(item, dict)
        ],
        "output": signature.get("output"),
        "rule_result": _rule_result_contract(version),
    }


def _confirmed_frozen_defaults(
    version: ModelVersion,
) -> dict[str, FrozenInputDefault]:
    """只从执行入口填充的冻结格式核实来源；Args: version。"""
    serving = version.serving_json
    if (
        version.task not in {"regression", "classification"}
        or serving.get("format_version") not in SERVING_FROZEN_DEFAULT_FORMATS
        or serving.get("task") != version.task
    ):
        return {}
    try:
        return leading_frozen_defaults(
            [as_dict(step) for step in as_list(serving.get("steps"))]
        )
    except (OperatorRegistryError, OverflowError):
        return {}


def _input_contract(
    item: dict[str, JsonValue], defaults: dict[str, FrozenInputDefault]
) -> dict[str, JsonValue]:
    """保留已核实的缺失策略；均值更新不改变输入契约。Args: item, defaults。"""
    result = {
        key: value
        for key, value in item.items()
        if key not in {"label", "training_stats", "description"}
    }
    key = item.get("key")
    default = defaults.get(key) if isinstance(key, str) else None
    value = item.get("default_on_missing")
    if (
        default is None
        or default.strategy is None
        or isinstance(value, bool)
        or value != default.value
        or item.get("is_required") is not False
        or item.get("missing_policy")
        != {"on_missing": "fitted_default", "on_null": "fitted_default"}
    ):
        return result
    result["default_source"] = default.strategy
    if default.strategy in {"mean", "median"}:
        result.pop("default_on_missing")
    return result


def _rule_result_contract(version: ModelVersion) -> JsonValue:
    """提取规则计算模型的规则配置契约。Args: version。"""
    if version.task != "rule_calculation":
        return None
    serving = TypeAdapter(dict[str, JsonValue]).validate_python(
        version.serving_json
    )
    steps = serving.get("steps")
    if not isinstance(steps, list):
        return None
    return [
        step.get("config")
        for step in steps
        if isinstance(step, dict) and step.get("operator") == "energy_rules"
    ]
