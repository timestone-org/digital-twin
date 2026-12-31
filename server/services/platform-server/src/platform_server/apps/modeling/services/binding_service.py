"""管理模型版本与公式条目的按位置绑定、换版及启停。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import formula_library
from platform_server.apps.modeling.crud import binding_crud
from platform_server.apps.modeling.errors import (
    BindingCodeTaken,
    BindingEntryChanged,
    BindingNotFound,
    BindingParamsMismatch,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelVersion,
)
from platform_server.apps.modeling.services.constraints import violates
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_list,
)
from platform_server.apps.modeling.services.management_guard import (
    require_active_version,
)
from platform_server.apps.modeling.services.model_schema import (
    entry_keys_of,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.template_service import (
    record_audit,
)

PARAM_COLUMN = "column"  # 列形参标识
_CODE_CONSTRAINT = "uq_modeling_bindings_fx_code"  # 公式编码唯一约束名
_VERSION = "model_version_id"  # 审计快照模型版本键
_ENABLED = "is_enabled"  # 审计快照启停状态键


@dataclass(frozen=True)
class BindingDraft:
    """创建模型绑定所需的目标公式与模型版本。"""

    fx_code: str
    model_version_id: uuid.UUID


def require_bindable_version(version: ModelVersion) -> None:
    """校验模型版本支持公式绑定与上线预测。Args: version。"""
    if version.task == "rule_calculation":
        raise ModelVersionUnservable(
            "规则模型返回结构化结果，请通过模型服务的 :calculate 接口调用"
        )
    if not version.servable:
        raise ModelVersionUnservable(
            version.unservable_reason or "这个模型版本不可上线"
        )


async def insert_binding(
    session: AsyncSession,
    *,
    fx_code: str,
    version: ModelVersion,
    params: Sequence[str],
    features: Sequence[str],
    actor: Actor,
) -> ModelingBinding:
    """持久化模型公式绑定记录并写入创建审计。

    Args: session, fx_code, version, params, features, actor。
    """
    _require_same_arity(params, features)
    row = binding_crud.add(
        session,
        ModelingBinding(
            fx_code=fx_code,
            model_version_id=version.id,
            param_map_json=[
                {"param": name, "feature": feature}
                for name, feature in zip(params, features, strict=True)
            ],
            param_names_snapshot=list(params),
            is_enabled=True,
            created_by=actor.user_id,
            created_by_name=actor.name,
        ),
    )
    try:
        await session.flush()
    except IntegrityError as error:
        if not violates(error, _CODE_CONSTRAINT):
            raise
        raise BindingCodeTaken("这条公式条目已经绑过一个模型版本了") from error
    record_audit(
        session,
        actor,
        "binding_created",
        row.id,
        (None, {"fx_code": row.fx_code, _VERSION: str(row.model_version_id)}),
    )
    return row


async def create_binding(
    session: AsyncSession, *, draft: BindingDraft, actor: Actor
) -> ModelingBinding:
    """将模型版本绑定到公式条目。Args: session, draft, actor。"""
    if await binding_crud.get_by_code(session, draft.fx_code) is not None:
        raise BindingCodeTaken("这条公式条目已经绑过一个模型版本了")
    version = await require_active_version(session, draft.model_version_id)
    require_bindable_version(version)
    params = await _column_params(session, draft.fx_code)
    features = _entry_of(version)
    return await insert_binding(
        session,
        fx_code=draft.fx_code,
        version=version,
        params=params,
        features=features,
        actor=actor,
    )


async def rebind(
    session: AsyncSession,
    *,
    binding: ModelingBinding,
    version_id: uuid.UUID,
    actor: Actor,
    is_remap_confirmed: bool = False,
    should_flush: bool = True,
) -> ModelingBinding:
    """将已有绑定切换至新模型版本。

    Args: session, binding, version_id, actor, is_remap_confirmed,
        should_flush。
    """
    version = await require_active_version(session, version_id)
    require_bindable_version(version)
    params = [str(name) for name in binding.param_names_snapshot]
    entry = _entry_of(version)
    _require_same_arity(params, entry)
    if not is_remap_confirmed:
        _require_same_entry(binding, entry)
    before: dict[str, object] = {_VERSION: str(binding.model_version_id)}
    binding.model_version_id = version.id
    binding.param_map_json = [
        {"param": name, "feature": feature}
        for name, feature in zip(params, entry, strict=True)
    ]
    if should_flush:
        await session.flush()
    record_audit(
        session,
        actor,
        "binding_rebound",
        binding.id,
        (before, {_VERSION: str(version.id)}),
    )
    return binding


def _require_same_entry(row: ModelingBinding, entry: list[str]) -> None:
    """校验新旧版本的入口列顺序一致。Args: row, entry。"""
    current = [
        str(as_dict(item).get("feature"))
        for item in as_list(row.param_map_json)
    ]
    if current != entry:
        raise BindingEntryChanged(
            "新版本要的输入列与这条绑定当初对上的不一样"
            f"（原来是 {current}，现在是 {entry}），"
            "请确认新的对应关系后再换版本"
        )


async def set_enabled(
    session: AsyncSession,
    *,
    binding: ModelingBinding,
    is_enabled: bool,
    actor: Actor,
) -> ModelingBinding:
    """启停指定模型绑定。Args: session, binding, is_enabled, actor。"""
    before: dict[str, object] = {_ENABLED: binding.is_enabled}
    binding.is_enabled = is_enabled
    await session.flush()
    record_audit(
        session,
        actor,
        "binding_toggled",
        binding.id,
        (before, {_ENABLED: is_enabled}),
    )
    return binding


async def delete_binding(
    session: AsyncSession, binding_id: uuid.UUID, actor: Actor
) -> None:
    """删除指定模型绑定。Args: session, binding_id, actor。"""
    row = await require_binding(session, binding_id)
    before: dict[str, object] = {
        "fx_code": row.fx_code,
        _VERSION: str(row.model_version_id),
    }
    await binding_crud.delete(session, row)
    record_audit(session, actor, "binding_deleted", row.id, (before, None))


async def require_binding(
    session: AsyncSession, binding_id: uuid.UUID
) -> ModelingBinding:
    """获取指定模型绑定。Args: session, binding_id。"""
    row = await binding_crud.get(session, binding_id)
    if row is None:
        raise BindingNotFound("绑定不存在")
    return row


async def _column_params(
    session: AsyncSession, fx_code: str
) -> tuple[str, ...]:
    """获取公式条目的列形参名称列表。Args: session, fx_code。"""
    entry = await formula_library.load_entry(session, fx_code)
    if entry is None:
        raise BindingParamsMismatch("公式库里没有这条条目")
    if any(param.kind != PARAM_COLUMN for param in entry.params):
        raise BindingParamsMismatch(
            "这条公式条目上有非列形参，进不了模型的特征矩阵"
        )
    return tuple(param.name for param in entry.params)


def _entry_of(version: ModelVersion) -> list[str]:
    """获取模型版本的入口列契约。Args: version。"""
    return entry_keys_of(
        dict(version.signature_json), [str(key) for key in version.feature_keys]
    )


def _require_same_arity(params: Sequence[str], features: Sequence[str]) -> None:
    """校验公式形参与模型输入列数量一致。Args: params, features。"""
    if len(params) != len(features):
        raise BindingParamsMismatch(
            f"公式条目有 {len(params)} 个形参，"
            f"模型要 {len(features)} 个特征，对不上"
        )
