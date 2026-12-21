"""关机事件预测时间线与记录器的单元测试。"""

import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_shutdown_prediction_crud,
    room_shutdown_model_history_crud,
)
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPrediction,
    RoomShutdownModelHistory,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services import (
    ac_room_shutdown_model_timeline as timeline_service,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_recorder as recorder,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_shutdown_model_timeline import (
    SHUTDOWN_LOSS_KIND,
    ActiveShutdownModel,
    sync_room_shutdown_model_history,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_recorder import (
    ResolvedShutdownPrediction,
    ShutdownPredictionContext,
    persist_new_shutdown_predictions,
    resolve_shutdown_for_extraction,
    score_shutdown_with_active_versions,
    shutdown_episode_key,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownEpisode,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startups import (
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.operators.hvac_source import LOSS_TARGET
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)
ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000011")
MODEL_A = uuid.UUID("01960000-0000-7000-8000-000000000021")
VER_ROOM = uuid.UUID("01960000-0000-7000-8000-000000000201")
VER_PAIR = uuid.UUID("01960000-0000-7000-8000-000000000202")


def _configuration() -> RoomConfiguration:
    rules = ExtractionRules()
    band = {
        METRIC_WORKSHOP_TEMP: MetricBand(Decimal(18), Decimal(26)),
        METRIC_WORKSHOP_HUMIDITY: MetricBand(Decimal(40), Decimal(65)),
    }
    units = tuple(
        BoundUnit(RoomUnit(serial, band), f"KT_{serial}")
        for serial in ("K01", "K02")
    )
    return RoomConfiguration(
        units=units,
        members=("K01", "K02"),
        timezone="Asia/Shanghai",
        rules_fingerprint=rules.fingerprint(),
        rules=rules,
    )


def _frozen(
    version_id: uuid.UUID, *, input_mode: str = "instant"
) -> FrozenRegression:
    return FrozenRegression(
        id=version_id,
        name="关机流程",
        version=1,
        target_key=LOSS_TARGET,
        columns=("mean_temp",),
        serving={"hvac_source": {"input_mode": input_mode}},
        artifact=None,
        pipeline_id=uuid.uuid4(),
        evaluation_mae=2.0,
        evaluation_rmse=3.0,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )


def _episode(
    minute: int,
    running_set: tuple[str, ...] = ("K01", "K02"),
    *,
    temperature: float | None = 23.0,
    humidity: float | None = 55.0,
    trend: tuple[float, float] | None = (0.1, -0.1),
) -> ShutdownEpisode:
    started = BASE + timedelta(minutes=minute)
    readings = {
        serial: {
            METRIC_WORKSHOP_TEMP: temperature,
            METRIC_WORKSHOP_HUMIDITY: humidity,
        }
        for serial in ("K01", "K02")
    }
    return ShutdownEpisode(
        started_at=started,
        running_set=running_set,
        lost_at=started + timedelta(minutes=12),
        loss_minutes=12,
        hold_minutes=12,
        outcome=SHUTDOWN_OUTCOME_USABLE,
        readings=readings,
        temp_slope_5m=trend[0] if trend else None,
        humidity_slope_5m=trend[1] if trend else None,
    )


@dataclass
class _StubSessions:
    current_session: AsyncSession

    @asynccontextmanager
    async def session(self):
        yield self.current_session


class _FakeInference:
    def __init__(
        self,
        estimates: dict[uuid.UUID, float | None],
        *,
        should_raise: bool = False,
    ) -> None:
        self.estimates = estimates
        self.should_raise = should_raise

    async def estimate(
        self,
        version: FrozenRegression,
        configuration: RoomConfiguration,
        conditions: StartConditions,
    ) -> float | None:
        del configuration, conditions
        if self.should_raise:
            raise RuntimeError("inference boom")
        return self.estimates.get(version.id)


def _patch_timeline(
    monkeypatch: pytest.MonkeyPatch,
    *,
    saved: dict[tuple[datetime, tuple[str, ...]], AcShutdownPrediction],
    history: list[RoomShutdownModelHistory],
    versions: dict[uuid.UUID, FrozenRegression],
) -> None:
    monkeypatch.setattr(
        ac_shutdown_prediction_crud,
        "map_by_room_moments",
        AsyncMock(return_value=saved),
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "list_by_room",
        AsyncMock(return_value=history),
    )
    monkeypatch.setattr(
        recorder, "regressions_by_id", AsyncMock(return_value=versions)
    )


async def test_sync_room_shutdown_model_history_records_only_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = AsyncMock(spec=AsyncSession)
    snap = snapshot_bindings({(): VER_ROOM})
    state: tuple[uuid.UUID | None, list[dict[str, object]]] = (MODEL_A, snap)
    latest_row: RoomShutdownModelHistory | None = None
    monkeypatch.setattr(
        timeline_service,
        "_current_state",
        AsyncMock(side_effect=lambda *_a: state),
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(side_effect=lambda *_a: latest_row),
    )
    first = await sync_room_shutdown_model_history(
        session, ROOM_ID, actor="alice", timezone="Asia/Shanghai"
    )
    assert first is not None
    latest_row = first
    assert (
        await sync_room_shutdown_model_history(
            session, ROOM_ID, actor="alice", timezone="Asia/Shanghai"
        )
        is None
    )
    state = (None, [])
    cleared = await sync_room_shutdown_model_history(
        session, ROOM_ID, actor="alice", timezone="Asia/Shanghai"
    )
    assert cleared is not None
    assert cleared.model_id is None


async def test_resolve_shutdown_reuses_durable_and_respects_instant_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_saved = _episode(10, ("K01",))
    ep_normal = _episode(20, ("K01", "K02"))
    ep_instant = _episode(30, ("K01",), temperature=30.0)
    saved_row = AcShutdownPrediction(
        room_id=ROOM_ID,
        started_at=ep_saved.started_at,
        running_set=["K01"],
        predicted_loss_minutes=9.5,
        predicted_model_id=MODEL_A,
        predicted_model_version_id=VER_ROOM,
        prediction_source=PREDICTION_SOURCE_RECORDED,
        predicted_at=BASE,
    )
    history = [
        RoomShutdownModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE + timedelta(minutes=15),
            model_id=MODEL_A,
            bindings_json=snapshot_bindings(
                {(): VER_ROOM, ("K01", "K02"): VER_PAIR}
            ),
            updated_by="alice",
        )
    ]
    _patch_timeline(
        monkeypatch,
        saved={shutdown_episode_key(ep_saved): saved_row},
        history=history,
        versions={VER_ROOM: _frozen(VER_ROOM), VER_PAIR: _frozen(VER_PAIR)},
    )
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    context = ShutdownPredictionContext(
        room_id=ROOM_ID,
        inference=cast(WorkflowInference, _FakeInference({VER_PAIR: 16.0})),
        configuration=_configuration(),
    )
    resolved = await resolve_shutdown_for_extraction(
        sessions, context, [ep_saved, ep_normal, ep_instant]
    )
    assert resolved[shutdown_episode_key(ep_saved)].is_new is False
    assert (
        resolved[shutdown_episode_key(ep_normal)].predicted_loss_minutes == 16.0
    )
    assert (
        resolved[shutdown_episode_key(ep_instant)].predicted_loss_minutes == 0.0
    )


async def test_missing_readings_and_missing_trend_never_zero_and_errors_degrade(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_missing = _episode(20, temperature=None)
    ep_no_trend = _episode(25, trend=None)
    ep_ok = _episode(30)
    history = [
        RoomShutdownModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE,
            model_id=MODEL_A,
            bindings_json=snapshot_bindings({(): VER_ROOM}),
            updated_by="alice",
        )
    ]
    _patch_timeline(
        monkeypatch,
        saved={},
        history=history,
        versions={VER_ROOM: _frozen(VER_ROOM, input_mode="trend_5m")},
    )
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    context = ShutdownPredictionContext(
        room_id=ROOM_ID,
        inference=cast(WorkflowInference, _FakeInference({VER_ROOM: 14.0})),
        configuration=_configuration(),
    )
    resolved = await resolve_shutdown_for_extraction(
        sessions, context, [ep_missing, ep_no_trend, ep_ok]
    )
    assert shutdown_episode_key(ep_missing) not in resolved
    assert shutdown_episode_key(ep_no_trend) not in resolved
    assert resolved[shutdown_episode_key(ep_ok)].predicted_loss_minutes == 14.0

    failing_ctx = ShutdownPredictionContext(
        room_id=ROOM_ID,
        inference=cast(
            WorkflowInference, _FakeInference({}, should_raise=True)
        ),
        configuration=_configuration(),
    )
    assert (
        await resolve_shutdown_for_extraction(sessions, failing_ctx, [ep_ok])
        == {}
    )


async def test_score_shutdown_with_active_versions_and_persist_only_new(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_row = AcShutdownEpisode(
        batch_id=uuid.uuid4(),
        room_id=ROOM_ID,
        started_at=BASE,
        running_set=["K01", "K02"],
        loss_minutes=10,
        hold_minutes=10,
        outcome=SHUTDOWN_OUTCOME_USABLE,
        readings={
            serial: {
                METRIC_WORKSHOP_TEMP: 23.0,
                METRIC_WORKSHOP_HUMIDITY: 55.0,
            }
            for serial in ("K01", "K02")
        },
    )
    active = ActiveShutdownModel(
        model_id=MODEL_A,
        targets=WorkflowTargets(
            configuration=_configuration(),
            targets={(SHUTDOWN_LOSS_KIND, ()): _frozen(VER_ROOM)},
        ),
        bindings_snapshot=snapshot_bindings({(): VER_ROOM}),
    )
    scored = await score_shutdown_with_active_versions(
        inference=cast(WorkflowInference, _FakeInference({VER_ROOM: 12.5})),
        active=active,
        episodes=[ep_row],
    )
    key = shutdown_episode_key(ep_row)
    assert scored[key].prediction_source == PREDICTION_SOURCE_BACKFILLED
    assert scored[key].predicted_loss_minutes == 12.5

    upsert_mock = AsyncMock()
    monkeypatch.setattr(ac_shutdown_prediction_crud, "upsert_many", upsert_mock)
    old_key = (BASE + timedelta(minutes=5), ("K01",))
    old = ResolvedShutdownPrediction(
        8.0, MODEL_A, VER_ROOM, PREDICTION_SOURCE_RECORDED, BASE, is_new=False
    )
    await persist_new_shutdown_predictions(
        AsyncMock(spec=AsyncSession), ROOM_ID, {key: scored[key], old_key: old}
    )
    assert upsert_mock.await_args is not None
    assert len(upsert_mock.await_args.args[1]) == 1
