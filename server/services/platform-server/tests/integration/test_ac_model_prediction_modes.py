"""从真实房间创建不同用途的预测配置，并核对开机训练投递。"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import cast
from unittest.mock import AsyncMock

import pytest
from conftest import AppContext
from sqlalchemy import func, select

from integration.ac_model_helpers import (
    PREFIX,
    SignHeaders,
    create_body,
    seed_room,
)
from lib.db import Database
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.models import AcModel, AcTrainingSchedule
from platform_server.apps.hvac.models.ac_dispatch import AcDispatch
from platform_server.apps.hvac.services import ac_model_query, ac_model_service
from platform_server.apps.hvac.services.ac_model_trainer import (
    mark_failed,
    run_training,
)
from platform_server.apps.hvac.services.ac_training_schedule import reserve_due

pytestmark = pytest.mark.requires_postgres
MODELS = f"{PREFIX}/ac-models"


async def test_shutdown_queries_stay_available_without_startup_batch_reads(
    app_context: AppContext, sign: SignHeaders, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = app_context.client
    room = await seed_room(app_context.session, has_startup_batch=False)
    unavailable = AsyncMock(side_effect=AssertionError("意外查询开机训练数据"))
    monkeypatch.setattr(ac_startup_batch_crud, "find_current", unavailable)
    monkeypatch.setattr(
        ac_model_service, "current_batch_identities", unavailable
    )
    monkeypatch.setattr(ac_model_query, "load_configurations", unavailable)
    payload = create_body(room, prediction_mode="shutdown", serving_sets=[])
    response = await client.post(
        MODELS, headers=sign([AC_MANAGE]), json=payload
    )
    assert response.status_code == 201, response.text
    data = response.json()["data"]
    viewer = sign([AC_VIEW])
    detail = await client.get(response.headers["Location"], headers=viewer)
    listing = await client.get(
        MODELS, params={"room_id": str(room.room_id)}, headers=viewer
    )
    assert detail.json()["data"] == data
    assert listing.json()["data"] == [data]
    unavailable.assert_not_awaited()


async def test_shutdown_creation_without_startup_events_never_queues_training(
    app_context: AppContext, sign: SignHeaders
) -> None:
    client, session = app_context.client, app_context.session
    room = await seed_room(session, has_startup_batch=False)
    body = {
        "prediction_mode": "shutdown",
        "name": "停机观察",
        "room_id": str(room.room_id),
    }
    manager = sign([AC_MANAGE])
    headers = {**manager, "Idempotency-Key": str(uuid.uuid4())}
    created = await client.post(MODELS, headers=headers, json=body)
    assert created.status_code == 201, created.text
    data = created.json()["data"]
    path = f"{MODELS}/{data['id']}"
    assert created.headers["Location"] == path
    assert data["prediction_mode"] == "shutdown"
    assert data["status"] == "not_requested"
    assert data["trained_at"] is None
    assert data["serving_sets"] == []
    replay = await client.post(MODELS, headers=headers, json=create_body(room))
    assert replay.status_code == 201
    assert replay.headers["Location"] == path
    assert replay.json()["data"] == data
    viewer = sign([AC_VIEW])
    assert (await client.get(path, headers=viewer)).json()["data"] == data
    assert data in (await client.get(MODELS, headers=viewer)).json()["data"]
    retrain = await client.post(f"{path}:retrain", headers=manager)
    assert retrain.status_code == 422
    schedule = await client.put(
        f"{path}/training-schedule",
        headers=manager,
        json={
            "is_enabled": True,
            "interval_minutes": 30,
            "expected_revision": 0,
        },
    )
    assert schedule.status_code == 422
    tasks = (
        select(func.count())
        .select_from(AcDispatch)
        .where(AcDispatch.fields["model_id"].astext == data["id"])
    )
    assert await session.scalar(tasks) == 0


@pytest.mark.parametrize("mode", [None, "startup", "both"])
async def test_startup_creation_queues_training_and_reports_legacy_mode(
    app_context: AppContext, sign: SignHeaders, mode: str | None
) -> None:
    client, session = app_context.client, app_context.session
    room = await seed_room(session)
    body = create_body(room)
    if mode is not None:
        body["prediction_mode"] = mode
    manager = sign([AC_MANAGE])
    created = await client.post(MODELS, headers=manager, json=body)
    assert created.status_code == 202, created.text
    data = created.json()["data"]
    assert data["prediction_mode"] == (mode or "both")
    assert data["status"] == "queued"
    row = await session.get(AcModel, uuid.UUID(data["id"]))
    assert row is not None
    assert row.training_dispatch_id is not None
    if mode is None:
        row.prediction_mode = None
        await session.flush()
        response = await client.get(
            f"{MODELS}/{row.id}", headers=sign([AC_VIEW])
        )
        assert response.json()["data"]["prediction_mode"] == "both"


async def test_shutdown_skips_a_stale_schedule_and_training_delivery(
    app_context: AppContext, sign: SignHeaders
) -> None:
    client, session = app_context.client, app_context.session
    room = await seed_room(session, has_startup_batch=False)
    manager = sign([AC_MANAGE])
    body = create_body(room, prediction_mode="shutdown", serving_sets=[])
    response = await client.post(MODELS, headers=manager, json=body)
    assert response.status_code == 201
    model_id = uuid.UUID(response.json()["data"]["id"])
    due = datetime(2026, 12, 6, tzinfo=UTC)
    session.add(
        AcTrainingSchedule(
            model_id=model_id,
            is_enabled=True,
            next_run_at=due,
            interval_minutes=30,
            revision=1,
        )
    )
    await session.flush()
    assert await reserve_due(app_context.sessions, due) == 0
    database = cast(Database, app_context.sessions)
    with ThreadPoolExecutor(max_workers=1) as executor:
        ignored = await run_training(
            database, executor=executor, timezone="UTC", model_id=model_id
        )
    assert ignored.outcome == "not_requested"
    await mark_failed(database, model_id, reason="过期训练消息")
    model = await session.get(AcModel, model_id, populate_existing=True)
    assert model is not None
    assert model.status == "not_requested"
    assert model.training_dispatch_id is None
    assert model.error is None


@pytest.mark.parametrize("mode", ["startup", "both"])
async def test_startup_requires_a_serving_set_and_a_startup_batch(
    app_context: AppContext, sign: SignHeaders, mode: str
) -> None:
    client, room = app_context.client, await seed_room(
        app_context.session, has_startup_batch=False
    )
    manager = sign([AC_MANAGE])
    body = create_body(room, prediction_mode=mode)
    no_batch = await client.post(MODELS, headers=manager, json=body)
    assert no_batch.status_code == 409
    no_groups = await client.post(
        MODELS, headers=manager, json={**body, "serving_sets": []}
    )
    assert no_groups.status_code == 400
    assert "服务组合" in no_groups.text
