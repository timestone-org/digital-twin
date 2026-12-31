"""开机事件历史预测记录、对比摘要与异步补全的 Postgres 集成测试。"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import cast
from zoneinfo import ZoneInfo

import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import BASE, PREFIX, TZ, Seeded, seed_room
from integration.hvac_workflow_helpers import (
    seed_training_episodes,
    startup_training_reader,
    train_version,
)
from integration.modeling_helpers import data_of
from platform_server.apps.hvac.crud import (
    ac_startup_backfill_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_prediction_crud,
    room_model_history_crud,
)
from platform_server.apps.hvac.model_statuses import MODEL_STATUS_READY
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupExclusion,
    AcStartupPrediction,
    AcWorkflowBinding,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    resolve_active_startup_model,
    seed_missing_room_histories,
    sync_room_model_history,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_backfill import (
    run_backfill_job,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_SUCCEEDED,
    OUTCOME_TIMEOUT,
    OUTCOME_USABLE,
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.operators.hvac_source import (
    HvacEventSourceConfig,
)
from platform_server.apps.modeling.services.hvac_event_frame import (
    all_startup_events,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

pytestmark = pytest.mark.requires_postgres


class _StaticInference:
    """固定预测值推理替身，用于集成验证落库与不覆盖口径。"""

    def __init__(self, value: float) -> None:
        self._value = value

    async def estimate(
        self,
        version: FrozenRegression,
        configuration: object,
        conditions: object,
    ) -> float:
        del version, configuration, conditions
        return self._value


@dataclass(frozen=True)
class _EpisodeSpec:
    offset_hours: int
    running_set: list[str]
    actual: int | None
    predicted: float | None = None
    source: str | None = None
    model_id: uuid.UUID | None = None
    version_id: uuid.UUID | None = None
    outcome: str = OUTCOME_USABLE


async def _prepare_room(
    context: AppContext, *, should_clear_episodes: bool = True
) -> tuple[Seeded, AcStartupBatch, uuid.UUID]:
    session = context.session
    seeded = await seed_room(session)
    await seed_training_episodes(session, seeded)
    await session.commit()
    version_id = uuid.UUID(await train_version(context, seeded, None))
    batch = await ac_startup_batch_crud.find_current(session, seeded.room_id)
    assert batch is not None
    if should_clear_episodes:
        await ac_startup_episode_crud.replace_window(
            session,
            batch_id=batch.id,
            window=TimeWindow(
                start=BASE - timedelta(days=1),
                end=BASE + timedelta(days=120),
            ),
            episodes=[],
        )
    return seeded, batch, version_id


async def _bind_room_model(
    session: AsyncSession,
    seeded: Seeded,
    version_id: uuid.UUID,
    *,
    is_published: bool,
) -> AcModel:
    batch = await ac_startup_batch_crud.find_current(session, seeded.room_id)
    assert batch is not None
    model = AcModel(
        room_id=seeded.room_id,
        name=f"模型-{uuid.uuid4().hex[:6]}",
        status=MODEL_STATUS_READY,
        trained_at=BASE,
        workflow_run_id=uuid.uuid4(),
        prediction_mode="startup",
        serving_sets=[list(seeded.serials)],
        half_life_days=180.0,
        precomputed_batch_id=batch.id,
        batch_fingerprint=batch.params_fingerprint,
        created_by="tester",
    )
    session.add(model)
    await session.flush()
    session.add(
        AcWorkflowBinding(
            model_id=model.id,
            kind="hvac_startup",
            serial="",
            model_version_id=version_id,
            updated_by="tester",
        )
    )
    if is_published:
        session.add(
            AcModelPublication(
                model_id=model.id,
                opcua_instance_id=uuid.uuid4(),
                is_enabled=True,
            )
        )
    await session.flush()
    return model


async def _add_episode(
    session: AsyncSession, batch: AcStartupBatch, spec: _EpisodeSpec
) -> AcStartupEpisode:
    started = BASE + timedelta(hours=spec.offset_hours)
    row = AcStartupEpisode(
        batch_id=batch.id,
        room_id=batch.room_id,
        started_at=started,
        running_set=spec.running_set,
        complied_at=(
            started + timedelta(minutes=spec.actual)
            if spec.actual is not None
            else None
        ),
        duration_minutes=spec.actual,
        outcome=spec.outcome,
        readings={
            serial: {"workshop_temp_avg": 28.0} for serial in spec.running_set
        },
        idle_minutes=60,
        predicted_duration_minutes=spec.predicted,
        predicted_model_id=spec.model_id,
        predicted_model_version_id=spec.version_id,
        prediction_source=spec.source,
    )
    session.add(row)
    await session.flush()
    return row


async def _seed_summary_cases(
    session: AsyncSession,
    batch: AcStartupBatch,
    seeded: Seeded,
    model_id: uuid.UUID,
    version_id: uuid.UUID,
) -> None:
    u1, all_u = [seeded.serials[0]], list(seeded.serials)
    specs = (
        _EpisodeSpec(
            1, u1, 0, 1.0, PREDICTION_SOURCE_RECORDED, model_id, version_id
        ),
        _EpisodeSpec(
            2,
            all_u,
            20,
            24.0,
            PREDICTION_SOURCE_BACKFILLED,
            model_id,
            version_id,
        ),
        _EpisodeSpec(3, u1, 15),
        _EpisodeSpec(
            4, u1, 10, 11.0, PREDICTION_SOURCE_RECORDED, model_id, version_id
        ),
        _EpisodeSpec(
            5,
            u1,
            None,
            35.0,
            PREDICTION_SOURCE_RECORDED,
            model_id,
            version_id,
            OUTCOME_TIMEOUT,
        ),
    )
    for spec in specs:
        await _add_episode(session, batch, spec)
    session.add(
        AcStartupExclusion(
            room_id=seeded.room_id,
            started_at=BASE + timedelta(hours=4),
            reason="检修",
            excluded_by="tester",
        )
    )
    await session.commit()


async def test_episode_filters_summary_and_workflow_audit(
    app_context: AppContext,
) -> None:
    seeded, batch, version_id = await _prepare_room(app_context)
    model = await _bind_room_model(
        app_context.session, seeded, version_id, is_published=True
    )
    await _seed_summary_cases(
        app_context.session, batch, seeded, model.id, version_id
    )
    base_url = f"{PREFIX}/rooms/{seeded.room_id}"
    filtered = await app_context.client.get(
        f"{base_url}/startup-episodes",
        params={
            "prediction_source": PREDICTION_SOURCE_RECORDED,
            "include_excluded": "false",
            "has_prediction": "true",
            "outcome": OUTCOME_USABLE,
        },
    )
    assert filtered.status_code == 200
    items = data_of(filtered)["items"]
    assert len(items) == 1
    assert items[0]["predicted_duration_minutes"] == 1.0
    assert items[0]["prediction_source"] == PREDICTION_SOURCE_RECORDED

    summary = data_of(
        await app_context.client.get(f"{base_url}/startup-prediction-summary")
    )
    assert summary["missing_predictions"] == 1
    assert summary["overall"]["sample_count"] == 2
    assert summary["recorded"]["sample_count"] == 1
    assert summary["backfilled"]["sample_count"] == 1
    assert summary["versions"][0]["version"] == 1

    full = await all_startup_events(
        app_context.sessions,
        HvacEventSourceConfig(room_id=seeded.room_id),
        startup_training_reader(),
    )
    assert "predicted_duration_minutes" in full.keys
    gate, _ = registry.build("hvac_startup_filter", {})
    cleaned = gate.run({"frame": full})["frame"]
    assert "predicted_duration_minutes" not in cleaned.keys
    assert "prediction_source" not in cleaned.keys


async def _assert_durable_keeps_recorded(
    session: AsyncSession,
    room_id: uuid.UUID,
    episode: AcStartupEpisode,
    model_id: uuid.UUID,
    version_id: uuid.UUID,
) -> None:
    units = list(episode.running_set)
    for value, source in (
        (9.5, PREDICTION_SOURCE_RECORDED),
        (99.0, PREDICTION_SOURCE_BACKFILLED),
    ):
        await ac_startup_prediction_crud.upsert_many(
            session,
            [
                AcStartupPrediction(
                    room_id=room_id,
                    started_at=episode.started_at,
                    running_set=units,
                    predicted_duration_minutes=value,
                    predicted_model_id=model_id,
                    predicted_model_version_id=version_id,
                    prediction_source=source,
                    predicted_at=datetime(2026, 6, 1, tzinfo=UTC),
                )
            ],
        )
    saved = (
        await ac_startup_prediction_crud.map_by_room_moments(
            session, room_id, [episode.started_at]
        )
    )[(episode.started_at, tuple(units))]
    assert saved.predicted_duration_minutes == 9.5
    assert saved.prediction_source == PREDICTION_SOURCE_RECORDED


def _prestart_reader() -> AcSourceReader:
    local = BASE.astimezone(ZoneInfo(TZ)).replace(tzinfo=None)
    samples = [
        {
            "CT": local + timedelta(hours=hour, minutes=-1),
            "workshop_temp_avg": 29.0,
            "fan_frequency": 0.0,
        }
        for hour in (1, 2, 3)
    ]
    return AcSourceReader(source=FakeAcSource(samples=samples), timezone=TZ)


async def _trigger_and_run(
    app_context: AppContext,
    room_id: uuid.UUID,
    reader: AcSourceReader,
    *,
    should_recompute: bool,
    value: float,
) -> tuple[int, int]:
    response = await app_context.client.post(
        f"{PREFIX}/rooms/{room_id}/startup-predictions:backfill",
        json={"should_recompute_backfilled": should_recompute},
        headers={"Idempotency-Key": f"bf-{uuid.uuid4().hex}"},
    )
    assert response.status_code == 202, response.text
    if not should_recompute:
        dup = await app_context.client.post(
            f"{PREFIX}/rooms/{room_id}/startup-predictions:backfill",
            json={"should_recompute_backfilled": False},
        )
        assert dup.status_code == 409
    done = await run_backfill_job(
        app_context.sessions,
        reader,
        cast(WorkflowInference, _StaticInference(value)),
        uuid.UUID(str(data_of(response)["id"])),
    )
    assert done is not None
    assert done.status == BACKFILL_STATUS_SUCCEEDED
    return done.predicted_count, done.skipped_count


async def _seed_three_backfill_episodes(
    session: AsyncSession,
    batch: AcStartupBatch,
    unit: str,
    model_id: uuid.UUID,
    version_id: uuid.UUID,
) -> tuple[AcStartupEpisode, AcStartupEpisode, AcStartupEpisode]:
    u1 = [unit]
    ep_rec = await _add_episode(
        session,
        batch,
        _EpisodeSpec(
            1, u1, 10, 9.5, PREDICTION_SOURCE_RECORDED, model_id, version_id
        ),
    )
    ep_miss = await _add_episode(session, batch, _EpisodeSpec(2, u1, 14))
    ep_bf = await _add_episode(
        session,
        batch,
        _EpisodeSpec(
            3, u1, 16, 17.0, PREDICTION_SOURCE_BACKFILLED, model_id, version_id
        ),
    )
    await _assert_durable_keeps_recorded(
        session, batch.room_id, ep_rec, model_id, version_id
    )
    await session.commit()
    return ep_rec, ep_miss, ep_bf


async def test_durable_guard_and_async_backfill_preserve_recorded(
    app_context: AppContext,
) -> None:
    session = app_context.session
    seeded, batch, version_id = await _prepare_room(app_context)
    unpub = await _bind_room_model(
        session, seeded, version_id, is_published=False
    )
    pub = await _bind_room_model(session, seeded, version_id, is_published=True)
    active = await resolve_active_startup_model(session, seeded.room_id, TZ)
    assert active is not None
    assert active.model_id == pub.id
    assert active.model_id != unpub.id
    assert (
        await sync_room_model_history(
            session, seeded.room_id, actor="tester", timezone=TZ
        )
        is not None
    )
    episodes = await _seed_three_backfill_episodes(
        session, batch, seeded.serials[0], pub.id, version_id
    )
    ep_rec, ep_miss, ep_bf = episodes
    reader = _prestart_reader()
    assert await _trigger_and_run(
        app_context, seeded.room_id, reader, should_recompute=False, value=13.5
    ) == (1, 2)
    assert await _trigger_and_run(
        app_context, seeded.room_id, reader, should_recompute=True, value=16.25
    ) == (2, 1)
    for row in episodes:
        await session.refresh(row)
    assert ep_rec.predicted_duration_minutes == 9.5
    assert ep_rec.prediction_source == PREDICTION_SOURCE_RECORDED
    assert ep_miss.predicted_duration_minutes == 16.25
    assert ep_bf.predicted_duration_minutes == 16.25
    jobs = await app_context.client.get(
        f"{PREFIX}/rooms/{seeded.room_id}/startup-prediction-backfills"
    )
    assert jobs.status_code == 200
    assert len(data_of(jobs)["items"]) == 2


async def test_timeline_seeding_and_binding_updates(
    app_context: AppContext,
) -> None:
    session = app_context.session
    seeded, _batch, version_id = await _prepare_room(
        app_context, should_clear_episodes=False
    )
    model = await _bind_room_model(
        session, seeded, version_id, is_published=True
    )
    await session.commit()

    assert await seed_missing_room_histories(app_context.sessions, TZ) >= 1
    assert await seed_missing_room_histories(app_context.sessions, TZ) == 0
    assert (
        await sync_room_model_history(session, seeded.room_id, actor="tester")
        is None
    )

    cleared = await app_context.client.put(
        f"{PREFIX}/ac-models/{model.id}/workflow-bindings",
        json={"bindings": []},
    )
    assert cleared.status_code == 200
    restored = await app_context.client.put(
        f"{PREFIX}/ac-models/{model.id}/workflow-bindings",
        json={
            "bindings": [
                {
                    "kind": "hvac_startup",
                    "serial": None,
                    "model_version_id": str(version_id),
                }
            ]
        },
    )
    assert restored.status_code == 200
    history = await room_model_history_crud.list_by_room(
        session, seeded.room_id
    )
    assert len(history) == 3
    assert history[1].model_id is None


async def test_claim_next_and_summary_edge_routes(
    app_context: AppContext,
) -> None:
    session = app_context.session
    seeded, _batch, version_id = await _prepare_room(
        app_context, should_clear_episodes=False
    )
    await _bind_room_model(session, seeded, version_id, is_published=True)
    await session.commit()

    enqueued = await app_context.client.post(
        f"{PREFIX}/rooms/{seeded.room_id}/startup-predictions:backfill",
        json={"should_recompute_backfilled": False},
    )
    assert enqueued.status_code == 202
    claimed = await ac_startup_backfill_crud.claim_next(
        session, now=datetime.now(UTC), lease_seconds=60
    )
    assert claimed is not None
    assert claimed.status == "running"

    missing = uuid.uuid4()
    assert (
        await app_context.client.get(
            f"{PREFIX}/rooms/{missing}/startup-prediction-summary"
        )
    ).status_code == 404
    assert (
        await app_context.client.get(
            f"{PREFIX}/rooms/{missing}/startup-prediction-backfills"
        )
    ).status_code == 404
    filtered = await app_context.client.get(
        f"{PREFIX}/rooms/{seeded.room_id}/startup-prediction-summary",
        params={
            "model_version_id": str(version_id),
            "started_at__gte": (BASE - timedelta(days=1)).isoformat(),
            "started_at__lt": (BASE + timedelta(days=365)).isoformat(),
        },
    )
    assert filtered.status_code == 200
