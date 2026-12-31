"""通用工作流定时重训后按共同样本决定是否更新部署。"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import InMemoryStream

from integration.modeling_helpers import (
    ENERGY,
    LOAD,
    PIPELINES,
    RUNS,
    TEMPERATURE,
    create_pipeline,
    data_of,
    drive_run,
    linear_graph,
)
from integration.test_modeling_api import _seed_ledger
from integration.test_modeling_schedules import scheduler
from lib.utils.ids import uuid7
from platform_server.apps.dataset.models import DatasetRecord

pytestmark = pytest.mark.requires_postgres
DEPLOYMENTS = "/api/v1/platform/modeling-deployments"  # 部署管理接口路径。


@pytest.mark.parametrize(
    ("shift", "status"), [(0.0, "skipped"), (40.0, "published")]
)
async def test_scheduled_retraining_compares_same_new_holdout(
    app_context: AppContext, shift: float, status: str
) -> None:
    """验证定时重训基于共同新验证集决定是否发布并切换部署。

    Args: app_context, shift, status。
    """
    client = app_context.client
    table = await _seed_ledger(client, app_context.session, "promotion_ledger")
    pipeline = await create_pipeline(
        client, "promote", linear_graph("promotion_ledger")
    )
    pipeline_id = str(pipeline["id"])
    incumbent = await _first_publish(app_context, pipeline_id)
    await _append_fresh_observations(
        app_context.session, uuid.UUID(table), shift
    )

    scheduled = await _scheduled_run(app_context, pipeline_id)
    deployments = data_of(await client.get(DEPLOYMENTS))
    assert scheduled["status"] == "succeeded"
    assert scheduled["publication_status"] == status, scheduled[
        "publication_error"
    ]
    code = f"workflow-{uuid.UUID(pipeline_id).hex}"
    current = next(item for item in deployments if item["code"] == code)
    if status == "published":
        assert current["model_version_id"] == scheduled["published_version_id"]
        assert current["model_version_id"] != incumbent
    else:
        assert "共同验证" in scheduled["publication_error"]
        assert current["model_version_id"] == incumbent


async def _first_publish(context: AppContext, pipeline_id: str) -> str:
    """触发首次自动发布运行并返回已发布版本标识。

    Args: context, pipeline_id。
    """
    response = await context.client.post(
        f"{PIPELINES}/{pipeline_id}:run", json={"auto_publish": True}
    )
    assert response.status_code == 202, response.text
    run_id = data_of(response)["id"]
    await drive_run(context.sessions, uuid.UUID(run_id))
    detail = data_of(await context.client.get(f"{RUNS}/{run_id}"))
    assert detail["publication_status"] == "published", detail[
        "publication_error"
    ]
    return str(detail["published_version_id"])


async def _append_fresh_observations(
    session: AsyncSession, table: uuid.UUID, shift: float
) -> None:
    """向指定台账表追加带偏移量的新观测记录。

    Args: session, table, shift。
    """
    now = datetime.now(UTC).replace(microsecond=0)
    for index in range(80):
        temperature = 20.0 + index % 13 * 0.7
        load = 400.0 + index % 7 * 15.0
        session.add(
            DatasetRecord(
                table_id=table,
                ts=now - timedelta(seconds=(80 - index) * 40),
                row_id=uuid7(),
                source="collect",
                values_json={
                    TEMPERATURE: temperature,
                    LOAD: load,
                    ENERGY: 2 * temperature + 3 * load + 5 + shift,
                },
            )
        )
    await session.commit()


async def _scheduled_run(
    context: AppContext, pipeline_id: str
) -> dict[str, Any]:
    """配置并触发一次定时自动发布运行，返回运行详情。

    Args: context, pipeline_id。
    """
    url = f"{PIPELINES}/{pipeline_id}/schedule"
    due = datetime.now(UTC) + timedelta(minutes=1)
    response = await context.client.put(
        url,
        json={
            "is_enabled": True,
            "interval_minutes": 30,
            "auto_publish": True,
            "first_run_at": due.isoformat(),
            "expected_revision": 0,
        },
    )
    assert response.status_code == 200, response.text
    await scheduler(context, InMemoryStream()).tick(due)
    last = data_of(await context.client.get(url))["last_run_id"]
    await drive_run(context.sessions, uuid.UUID(last))
    return dict(data_of(await context.client.get(f"{RUNS}/{last}")))
