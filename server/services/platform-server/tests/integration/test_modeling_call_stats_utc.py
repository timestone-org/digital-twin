"""调用统计按 UTC 自然日分桶的集成测试。"""

import uuid
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.test_modeling_open_api import _served
from platform_server.apps.modeling.crud.deployment import call_log_crud
from platform_server.apps.modeling.models import ModelingCallLog

pytestmark = pytest.mark.requires_postgres


async def test_call_stats_bucket_by_utc_day_under_a_local_session_zone(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证本地会话时区下调用统计仍按 UTC 日分桶。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, _ = await _served(
        app_client, db_session, worker_sessions, "utc-day"
    )
    deployment_id = uuid.UUID(deployment["id"])
    for hour in (15, 16):
        db_session.add(
            ModelingCallLog(
                deployment_id=deployment_id,
                row_count=1,
                duration_ms=1,
                status=200,
                created_at=datetime(2026, 1, 1, hour, 30, tzinfo=UTC),
            )
        )
    await db_session.flush()
    await db_session.execute(text("SET TIME ZONE 'Asia/Shanghai'"))
    counted = await call_log_crud.daily_counts(
        db_session, deployment_id, datetime(2025, 12, 31, tzinfo=UTC)
    )
    assert [(day.astimezone(UTC), total) for day, total, _ in counted] == [
        (datetime(2026, 1, 1, tzinfo=UTC), 2)
    ]
