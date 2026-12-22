"""可推理回归模型及其产物的批量读取。"""

import uuid
from collections.abc import AsyncIterator, Collection

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from lib.db import dialect_name_of, json_contains
from platform_server.apps.modeling.models import (
    ModelingModelArtifact,
    ModelingModelVersion,
)

type RegressionRow = tuple[ModelingModelVersion, ModelingModelArtifact | None]


def _regressions() -> (
    Select[tuple[ModelingModelVersion, ModelingModelArtifact]]
):
    """构建可推理回归模型与产物的查询语句。"""
    model = ModelingModelVersion
    artifact = ModelingModelArtifact
    return (
        select(model, artifact)
        .outerjoin(artifact, artifact.model_version_id == model.id)
        .options(
            load_only(
                model.id,
                model.name,
                model.pipeline_id,
                model.created_at,
                model.run_id,
                model.metrics_json,
                model.version,
                model.target_key,
                model.serving_channel,
                model.serving_json,
            ),
        )
        .where(
            model.servable,
            model.archived_at.is_(None),
            model.task == "regression",
        )
    )


async def for_source(
    session: AsyncSession, source_key: str, scope: dict[str, str | int]
) -> AsyncIterator[RegressionRow]:
    """按来源条件流式读取可推理回归模型。Args: session, source_key, scope。"""
    model = ModelingModelVersion
    statement = (
        _regressions()
        .where(
            json_contains(
                model.serving_json,
                scope,
                dialect_name=dialect_name_of(session),
                path=(source_key,),
            )
        )
        .order_by(model.created_at.desc(), model.id.desc())
        .execution_options(yield_per=100)
    )
    result = await session.stream(statement)
    try:
        async for row, artifact in result:
            yield row, artifact
    finally:
        await result.close()


async def for_versions(
    session: AsyncSession, version_ids: Collection[uuid.UUID]
) -> list[RegressionRow]:
    """按版本标识批量查询回归模型与产物。Args: session, version_ids。"""
    if not version_ids:
        return []
    rows = await session.execute(
        _regressions().where(ModelingModelVersion.id.in_(version_ids))
    )
    return [(row, artifact) for row, artifact in rows]


async def lock_versions(
    session: AsyncSession, version_ids: Collection[uuid.UUID]
) -> None:
    """锁定待绑定的模型版本集合。Args: session, version_ids。"""
    if version_ids:
        await session.execute(
            select(ModelingModelVersion.id)
            .where(ModelingModelVersion.id.in_(version_ids))
            .order_by(ModelingModelVersion.id)
            .with_for_update()
        )


async def labels_by_ids(
    session: AsyncSession, version_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, tuple[str, int]]:
    """批量读取历史或现用版本的展示名与版本号（含已归档版本）。

    Args: session, version_ids。
    """
    if not version_ids:
        return {}
    rows = await session.execute(
        select(
            ModelingModelVersion.id,
            ModelingModelVersion.name,
            ModelingModelVersion.version,
        ).where(ModelingModelVersion.id.in_(version_ids))
    )
    return {row_id: (name, int(ver)) for row_id, name, ver in rows.all()}
