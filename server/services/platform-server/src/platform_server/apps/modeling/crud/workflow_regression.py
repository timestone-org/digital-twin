"""按冻结的训练来源或版本集合批量读取可推理回归模型。"""

import uuid
from collections.abc import AsyncIterator, Collection

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from platform_server.apps.modeling.models import (
    ModelingModelArtifact,
    ModelingModelVersion,
)

type RegressionRow = tuple[ModelingModelVersion, ModelingModelArtifact | None]


def _regressions() -> (
    Select[tuple[ModelingModelVersion, ModelingModelArtifact]]
):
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
    """按来源分批读取版本。Args: session, source_key, scope。"""
    model = ModelingModelVersion
    statement = (
        _regressions()
        .where(model.serving_json[source_key].contains(scope))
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
    """一起取出绑定的版本与制品。Args: session, version_ids。"""
    if not version_ids:
        return []
    rows = await session.execute(
        _regressions().where(ModelingModelVersion.id.in_(version_ids))
    )
    return [(row, artifact) for row, artifact in rows]


async def lock_versions(
    session: AsyncSession, version_ids: Collection[uuid.UUID]
) -> None:
    """在同一事务内按主键顺序锁定各待绑定版本。Args: session, version_ids。"""
    if version_ids:
        await session.execute(
            select(ModelingModelVersion.id)
            .where(ModelingModelVersion.id.in_(version_ids))
            .order_by(ModelingModelVersion.id)
            .with_for_update()
        )
