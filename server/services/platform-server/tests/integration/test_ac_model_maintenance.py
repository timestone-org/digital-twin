"""按实际 HTTP 权限、持久规则与训练消费核对空调维护入口。"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest
from conftest import AppContext
from unit.source_fakes import FakeAcSource, InMemoryStream

from integration.ac_model_helpers import (
    PREFIX,
    SignHeaders,
    create_model,
    seed_room,
)
from integration.test_ac_model_training_flow import (
    BASE,
    TZ,
    OneSessionDatabase,
    make_model,
)
from integration.test_ac_model_training_flow import (
    seed_room as seed_training_room,
)
from lib.db import Database
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.models import AcStartupBatch, AcStartupEpisode
from platform_server.apps.hvac.services import ac_dispatch
from platform_server.apps.hvac.services.ac_model_queue import decode
from platform_server.apps.hvac.services.ac_model_trainer import (
    TRAIN_RUN_RETAINED,
    TRAIN_RUN_TRAINED,
    run_training,
)
from platform_server.apps.hvac.services.ac_training_schedule import reserve_due
from platform_server.apps.hvac.startups import OUTCOME_USABLE

pytestmark = pytest.mark.requires_postgres


async def test_shutdown_analysis_returns_a_history_based_time(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    seeded = await seed_room(app_context.session)
    model = await create_model(app_context.client, sign([AC_MANAGE]), seeded)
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
    assert response.status_code == 200, response.text
    found = response.json()["data"]
    assert found["status"] == "recommended"
    assert found["sample_count"] == 3
    assert found["advance_minutes"] == 7
    assert found["recommended_shutdown_at"] == "2026-06-04T05:53:00.000Z"
    invalid = await app_context.client.get(
        url,
        params={**query, "target_at": "2026-06-04T14:00:00"},
        headers=sign([AC_VIEW]),
    )
    assert invalid.status_code == 400


async def test_schedule_reserves_once_and_retains_without_new_samples(
    app_context: AppContext,
    sign: SignHeaders,
) -> None:
    seeded = await seed_training_room(app_context.session, episodes=40)
    model = make_model(seeded)
    app_context.session.add(model)
    await app_context.session.flush()
    model_id = uuid.UUID(str(model.id))
    database = cast(Database, OneSessionDatabase(app_context.session))
    with ThreadPoolExecutor(max_workers=1) as executor:
        first = await run_training(
            database, executor=executor, timezone=TZ, model_id=model_id
        )
        assert first.outcome == TRAIN_RUN_TRAINED
        before = model.trained_at
        url, due = await _set_schedule(app_context, sign, model_id)
        assert await reserve_due(app_context.sessions, due) == 1
        assert await reserve_due(app_context.sessions, due) == 0
        stream = InMemoryStream()
        assert (
            await ac_dispatch.publish_waiting(
                app_context.sessions, stream, {ac_dispatch.TRAINING: "training"}
            )
            == 1
        )
        message = decode(stream.entries[0].fields)
        assert message is not None
        assert message.model_id == model_id
        run = await run_training(
            database, executor=executor, timezone=TZ, model_id=model_id
        )
    assert run.outcome == TRAIN_RUN_RETAINED
    assert model.trained_at == before
    response = await app_context.client.get(url, headers=sign([AC_VIEW]))
    found = response.json()["data"]
    assert found["last_status"] == "retained"
    assert "少于 5 条" in found["last_reason"]
    assert found["next_run_at"] == (due + timedelta(minutes=15)).isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")


async def test_schedule_promotes_and_reports_improved_candidate(
    app_context: AppContext, sign: SignHeaders
) -> None:
    session = app_context.session
    seeded = await seed_training_room(session, episodes=40)
    batch = await session.get(AcStartupBatch, seeded.batch_id)
    assert batch is not None
    batch.window_end = BASE + timedelta(days=40)
    model = make_model(seeded)
    session.add(model)
    await session.flush()
    database = cast(Database, OneSessionDatabase(session))
    with ThreadPoolExecutor(max_workers=1) as executor:
        await run_training(
            database, executor=executor, timezone=TZ, model_id=model.id
        )
        await _extend_batch(app_context, batch, seeded.serials[0])
        url, due = await _set_schedule(app_context, sign, model.id)
        assert await reserve_due(app_context.sessions, due) == 1
        result = await run_training(
            database, executor=executor, timezone=TZ, model_id=model.id
        )
    assert result.outcome == TRAIN_RUN_TRAINED
    outcome = (
        await app_context.client.get(url, headers=sign([AC_VIEW]))
    ).json()["data"]
    assert outcome["last_status"] == "promoted"
    assert outcome["sample_count"] == 12
    assert outcome["candidate_mae"] < outcome["incumbent_mae"]


async def _extend_batch(
    context: AppContext, batch: AcStartupBatch, serial: str
) -> None:
    batch.window_end = BASE + timedelta(days=101)
    batch.episode_count += 60
    for day in range(41, 101):
        started_at = BASE + timedelta(days=day)
        context.session.add(
            AcStartupEpisode(
                batch_id=batch.id,
                room_id=batch.room_id,
                started_at=started_at,
                running_set=[serial],
                complied_at=started_at + timedelta(minutes=52),
                duration_minutes=52,
                readings={serial: {"workshop_temp_avg": 28.0}},
                outcome=OUTCOME_USABLE,
                idle_minutes=390,
            )
        )
    await context.session.flush()


async def _set_schedule(
    context: AppContext, sign: SignHeaders, model_id: uuid.UUID
) -> tuple[str, datetime]:
    due = datetime.now(UTC).replace(microsecond=0) + timedelta(minutes=1)
    url = f"{PREFIX}/ac-models/{model_id}/training-schedule"
    payload = {
        "is_enabled": True,
        "interval_minutes": 15,
        "first_run_at": due.isoformat(),
        "expected_revision": 0,
    }
    viewer, manager = sign([AC_VIEW]), sign([AC_MANAGE])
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
