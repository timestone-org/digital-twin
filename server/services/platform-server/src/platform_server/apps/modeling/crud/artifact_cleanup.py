"""建模产物清理队列的写入、认领与确认。"""

import uuid
from datetime import datetime, timedelta

from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.models.artifact_cleanup import (
    ModelingArtifactCleanup,
)

_CLAIM_WINDOW = timedelta(minutes=5)  # 认领超时窗口


async def enqueue(session: AsyncSession, keys: list[str]) -> None:
    """登记待清理的建模产物键。Args: session, keys。"""
    if keys:
        await session.execute(
            insert(ModelingArtifactCleanup),
            [{"object_key": key} for key in keys],
        )


async def claim(
    session: AsyncSession, now: datetime, batch_size: int
) -> list[tuple[uuid.UUID, str]]:
    """认领一批到期可清理的产物记录。Args: session, now, batch_size。"""
    row = ModelingArtifactCleanup
    records = await session.scalars(
        select(row)
        .where(row.available_at <= now)
        .order_by(row.available_at, row.id)
        .limit(batch_size)
        .with_for_update(skip_locked=True)
    )
    claimed: list[tuple[uuid.UUID, str]] = []
    for entry in records:
        entry.available_at = now + _CLAIM_WINDOW
        claimed.append((entry.id, entry.object_key))
    return claimed


async def finish(session: AsyncSession, identities: list[uuid.UUID]) -> None:
    """确认已完成清理的产物记录。Args: session, identities。"""
    if identities:
        await session.execute(
            delete(ModelingArtifactCleanup).where(
                ModelingArtifactCleanup.id.in_(identities)
            )
        )
