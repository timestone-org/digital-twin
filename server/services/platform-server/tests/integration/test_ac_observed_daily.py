"""每日增量、进程冷启动及人工排除下的真实批次计数。"""

from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.ac_model_helpers import (
    BASE,
    PREFIX,
    TZ,
    create_body,
    seed_room,
)
from integration.hvac_workflow_helpers import (
    seed_training_episodes,
    train_graph,
    train_version,
    workflow_graph,
)
from integration.test_ac_startup_daily import context_for, one_startup
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.models import AcModel, AcStartupExclusion
from platform_server.apps.hvac.services.ac_observed_coverage import (
    ObservedCoverage,
)
from platform_server.apps.hvac.services.ac_startup_daily import (
    DAILY_RUN_APPENDED,
    append_day,
)
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.legacy_hvac_graph import (
    explicit_event_filters,
)

pytestmark = pytest.mark.requires_postgres


async def test_daily_append_and_recreated_publisher_keep_frozen_counts(
    db_session: AsyncSession, worker_sessions: MakerSessions
) -> None:
    """验证每日增量追加与重建发布器后保持冻结样本计数。

    Args: db_session, worker_sessions。
    """
    room = await seed_room(db_session)
    await seed_training_episodes(db_session, room)
    batch = await ac_startup_batch_crud.find_current(db_session, room.room_id)
    assert batch is not None
    model = AcModel(
        id=uuid4(),
        room_id=room.room_id,
        window_start=batch.window_start,
        window_end=batch.window_end,
        trained_at=batch.created_at + timedelta(seconds=1),
        batch_logic_version=batch.logic_version,
        batch_fingerprint=batch.params_fingerprint,
        sample_count=80,
    )
    cache = ObservedCoverage()
    before = await cache.counts(db_session, model, TZ)
    assert sorted(before.values()) == [40, 40]
    assert await cache.counts(db_session, model, TZ) is before
    new = batch.window_end + timedelta(days=2, hours=1)
    run = await append_day(
        worker_sessions,
        context_for(one_startup(new, new + timedelta(minutes=20))),
        room_id=room.room_id,
        day=new.date(),
        timezone=TZ,
    )
    assert run.outcome == DAILY_RUN_APPENDED
    assert run.appended == 1
    await db_session.refresh(batch)
    assert model.window_end is not None
    assert batch.window_end > model.window_end
    after = await cache.counts(db_session, model, TZ)
    assert after == before
    assert after is not before
    model.precomputed_batch_id = batch.id
    assert await ObservedCoverage().counts(db_session, model, TZ) == before
    db_session.add(
        AcStartupExclusion(
            room_id=room.room_id,
            started_at=BASE,
            reason="传感器维护",
            excluded_by="test",
        )
    )
    await db_session.flush()
    with pytest.raises(TrainingRejected, match="样本数"):
        await cache.counts(db_session, model, TZ)


async def test_observed_coverage_replays_adopted_filter(
    app_context: AppContext,
) -> None:
    """验证观测覆盖计数按已采纳版本的过滤规则重放。Args: app_context。"""
    session = app_context.session
    room = await seed_room(session)
    await seed_training_episodes(session, room)
    await session.commit()
    graph = explicit_event_filters(
        PipelineGraph.model_validate(
            workflow_graph(room.room_id, None, "hvac_startup")
        )
    )
    gate = next(n for n in graph.nodes if n.operator == "hvac_startup_filter")
    gate.config["max_minutes"] = 45
    version = await train_graph(app_context, graph.model_dump(mode="json"))
    response = await app_context.client.post(
        f"{PREFIX}/ac-models",
        json=create_body(
            room,
            startup_workflow_version_id=version,
            serving_sets=[list(room.serials)],
        ),
    )
    assert response.status_code == 201, response.text
    model = await session.get(AcModel, UUID(response.json()["data"]["id"]))
    assert model is not None
    assert model.sample_count == 40
    counts = await ObservedCoverage().counts(session, model, TZ)
    assert counts == {room.serials[0]: 40}
    combination = await train_version(app_context, room, room.serials)
    adopted = await app_context.client.post(
        f"{PREFIX}/ac-models/{model.id}:adopt-version",
        json={"version_id": combination},
    )
    assert adopted.status_code == 200, adopted.text
    await session.refresh(model)
    assert model.sample_count == 80
    assert await ObservedCoverage().counts(session, model, TZ) == counts
    session.add(
        AcStartupExclusion(
            room_id=room.room_id,
            started_at=BASE,
            reason="测点故障",
            excluded_by="test",
        )
    )
    await session.flush()
    with pytest.raises(TrainingRejected, match="样本数"):
        await ObservedCoverage().counts(session, model, TZ)
