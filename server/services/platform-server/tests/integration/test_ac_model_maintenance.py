"""按实际 HTTP 权限、持久规则与训练消费核对空调维护入口。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from conftest import AppContext
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    create_body,
    create_model,
    seed_room,
)
from integration.modeling_helpers import data_of
from integration.test_ac_selected_workflow import (
    _room_pipeline,
)
from integration.workflow_training_driver import train_selected_workflow
from lib.stream import RedisStream, StreamGroup
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.services.ac_training_schedule import reserve_due
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)

pytestmark = pytest.mark.requires_postgres


async def test_shutdown_analysis_returns_a_history_based_time(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证停机分析在无历史可用结论时返回 404。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session)
    model = await create_model(
        app_context.client,
        sign(TRAIN_PERMISSIONS),
        seeded,
    )
    for day in (1, 2, 3):
        start = datetime(2026, 6, day, 14)  # noqa: DTZ001 - EMS 存当地时间
        for minute in range(-1, 11):
            ac_source.samples.append(
                {
                    "CT": start + timedelta(minutes=minute),
                    "fan_frequency": 25 if minute < 0 else 0,
                    "workshop_temp_avg": 23 if minute < 10 else 40,
                    "workshop_humidity_avg": 55,
                }
            )
    url = f"{PREFIX}/ac-models/{model['id']}/shutdown-analysis"
    query = {"target_at": "2026-06-04T14:00:00+08:00", "margin_minutes": 2}
    response = await app_context.client.get(
        url, params=query, headers=sign([AC_VIEW])
    )
    assert response.status_code == 404


async def test_schedule_creates_a_candidate_and_preserves_the_active_version(
    app_context: AppContext, sign: SignHeaders, training_stream: RedisStream
) -> None:
    """验证定时训练生成候选版本并保留当前生效版本。

    Args: app_context, sign, training_stream。
    """
    context = app_context
    room, pipeline = await _room_pipeline(context)
    created = await context.client.post(
        f"{PREFIX}/ac-models",
        json=create_body(room, training_pipeline_id=pipeline),
    )
    model_id = uuid.UUID(data_of(created)["id"])
    trainer = WorkflowTrainer(
        context.sessions,
        training_stream,
        StreamGroup(
            stream="test:schedule:" + uuid.uuid4().hex,
            group="runs",
            consumer="worker",
        ),
    )
    before = await train_selected_workflow(context, model_id, trainer)
    url, due = await _set_schedule(context, sign, model_id)
    assert await reserve_due(context.sessions, due) == 1
    assert await reserve_due(context.sessions, due) == 0
    candidate = await train_selected_workflow(context, model_id, trainer)
    assert before != candidate
    active = data_of(
        await context.client.get(
            f"{PREFIX}/ac-models/{model_id}/workflow-bindings"
        )
    )[0]
    old = data_of(await context.client.get(f"{PREFIX}/modeling-runs/{before}"))
    assert active["model_version_id"] == old["published_version_id"]
    assert data_of(await context.client.get(url))["last_status"] == "retained"


async def _set_schedule(
    context: AppContext, sign: SignHeaders, model_id: uuid.UUID
) -> tuple[str, datetime]:
    """配置模型训练计划并校验读写权限与乐观锁。

    Args: context, sign, model_id。
    """
    due = datetime.now(UTC).replace(microsecond=0) + timedelta(minutes=1)
    url = f"{PREFIX}/ac-models/{model_id}/training-schedule"
    payload = {
        "is_enabled": True,
        "interval_minutes": 15,
        "first_run_at": due.isoformat(),
        "expected_revision": 0,
    }
    viewer, manager = sign([AC_VIEW]), sign(TRAIN_PERMISSIONS)
    assert (await context.client.get(url, headers=viewer)).json()["data"][
        "revision"
    ] == 0
    assert (
        await context.client.put(url, json=payload, headers=viewer)
    ).status_code == 403
    response = await context.client.put(url, json=payload, headers=manager)
    assert response.status_code == 200, response.text
    assert (
        await context.client.put(url, json=payload, headers=manager)
    ).status_code == 409
    return url, due
