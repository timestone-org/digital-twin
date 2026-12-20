"""模型用途分配的查询、绑定与清除服务。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.enums import (
    PURPOSES,
    PurposeSpec,
    provider_kind_of,
    purpose_of,
)
from ai_server.apps.llm_providers.errors import (
    LlmModelUnknown,
    LlmProviderNotFound,
    LlmPurposeMismatch,
    LlmPurposeUnknown,
)
from ai_server.apps.llm_providers.models import (
    LlmAssignment,
    LlmProvider,
)
from ai_server.apps.llm_providers.rules import (
    mrl_dimensions_mismatch,
    purpose_mismatch,
)
from ai_server.apps.llm_providers.schemas import (
    LlmAssignmentIn,
    LlmPurposeOut,
)
from ai_server.apps.llm_providers.services.provider_service import (
    ASSIGNMENT_PROVIDER_FK,
    assignment_mismatch,
    models_of,
)
from lib.logging import get_logger

_logger = get_logger("platform.llm_providers")


def purpose_out(
    spec: PurposeSpec,
    row: LlmAssignment | None,
    provider: LlmProvider | None,
) -> LlmPurposeOut:
    """将用途规格与分配记录转换为响应模型。Args: spec, row, provider。"""
    return LlmPurposeOut(
        purpose=spec.code,
        label=spec.label,
        description=spec.description,
        kind=spec.kind,
        consumer=spec.consumer,
        is_vision_required=spec.is_vision_required,
        has_env_default=spec.has_env_default,
        provider_id=None if row is None else row.provider_id,
        provider_name=None if provider is None else provider.name,
        model_name=None if row is None else row.model_name,
        updated_at=None if row is None else row.updated_at,
    )


async def list_purposes(session: AsyncSession) -> list[LlmPurposeOut]:
    """按目录顺序查询全部用途及其当前分配。Args: session。"""
    rows = {one.purpose: one for one in await crud.assignment.list_all(session)}
    providers = {one.id: one for one in await crud.provider.list_all(session)}
    return [
        purpose_out(
            spec,
            rows.get(spec.code),
            _provider_of(rows.get(spec.code), providers),
        )
        for spec in PURPOSES
    ]


async def assign(
    session: AsyncSession,
    purpose: str,
    body: LlmAssignmentIn,
    *,
    actor: str,
) -> LlmPurposeOut:
    """将用途分配到指定供应商与模型。Args: session, purpose, body, actor。"""
    spec = _spec(purpose)
    provider = await crud.provider.get(session, body.provider_id)
    if provider is None:
        raise LlmProviderNotFound("没有这一路供应商")
    _check_kind(spec, provider)
    _check_model(spec, provider, body.model_name)
    try:
        row = await crud.assignment.upsert(
            session,
            purpose=purpose,
            provider_id=provider.id,
            model_name=body.model_name,
            actor=actor,
        )
    except IntegrityError as error:
        if _constraint_name(error) != ASSIGNMENT_PROVIDER_FK:
            raise
        raise LlmProviderNotFound("没有这一路供应商") from error
    _logger.info(
        "llm_purpose_assigned",
        "改了一个用途走哪一路模型",
        purpose=purpose,
        actor=actor,
    )
    return purpose_out(spec, row, provider)


async def clear(session: AsyncSession, purpose: str, *, actor: str) -> None:
    """清除指定用途的分配（幂等）。Args: session, purpose, actor。"""
    _spec(purpose)
    row = await crud.assignment.get(session, purpose)
    if row is None:
        return
    await crud.assignment.delete(session, row)
    _logger.info(
        "llm_purpose_cleared",
        "清掉了一个用途的分配",
        purpose=purpose,
        actor=actor,
    )


def _spec(purpose: str) -> PurposeSpec:
    """按用途码获取用途规格。Args: purpose。"""
    spec = purpose_of(purpose)
    if spec is None:
        raise LlmPurposeUnknown("未登记的用途")
    return spec


def _check_kind(spec: PurposeSpec, provider: LlmProvider) -> None:
    """校验供应商接入形态是否支持该用途。Args: spec, provider。"""
    kind = provider_kind_of(provider.kind)
    if kind is None:  # pragma: no cover  # 形态码由数据库约束保证
        return
    rejected = purpose_mismatch(kind, spec)
    if rejected is not None:
        raise LlmPurposeMismatch(rejected)


def _check_model(spec: PurposeSpec, provider: LlmProvider, name: str) -> None:
    """校验供应商上的指定模型是否匹配用途要求。Args: spec, provider, name。"""
    models = models_of(provider)
    rejected = assignment_mismatch(spec, provider.name, models, name)
    if rejected is not None:
        raise LlmModelUnknown(rejected)
    selected = next((one for one in models if one.name == name), None)
    if selected is not None:
        mrl_rejected = mrl_dimensions_mismatch(
            provider.options_json, [selected]
        )
        if mrl_rejected is not None:
            raise LlmPurposeMismatch(mrl_rejected)


def _constraint_name(error: IntegrityError) -> str | None:
    """提取完整性异常对应的约束名称。Args: error。"""
    cause = getattr(error.orig, "__cause__", None)
    found = getattr(cause, "constraint_name", None)
    if isinstance(found, str):
        return found
    direct = getattr(error.orig, "constraint_name", None)
    return direct if isinstance(direct, str) else None


def _provider_of(
    row: LlmAssignment | None, providers: dict[uuid.UUID, LlmProvider]
) -> LlmProvider | None:
    """获取分配记录关联的供应商对象。Args: row, providers。"""
    return None if row is None else providers.get(row.provider_id)
