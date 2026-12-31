"""开机事件预测时间线、记录器与审计列隔离的单元测试。"""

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
    ac_startup_prediction_crud,
    room_model_history_crud,
)
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupPrediction,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services import (
    ac_room_model_timeline as timeline_service,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_recorder as recorder,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    STARTUP_KIND,
    ActiveStartupModel,
    TimelineSnapshot,
    parse_snapshot,
    snapshot_bindings,
    sync_room_model_history,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_recorder import (
    PredictionContext,
    ResolvedPrediction,
    episode_key,
    persist_new_predictions,
    resolve_for_extraction,
    score_with_active_versions,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    Episode,
    ExtractionRules,
)
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    OUTCOME_USABLE,
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.operators.frame import FrameColumn
from platform_server.apps.modeling.operators.hvac_event_filter import (
    AUDIT_COLUMNS,
    HvacEventFilter,
)
from platform_server.apps.modeling.operators.hvac_source import (
    STARTUP_TARGET,
    HvacFrame,
    HvacSourceContract,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from unit.source_fakes import FakeAcSource

BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)
ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000001")
MODEL_A = uuid.UUID("01960000-0000-7000-8000-000000000010")
VER_ROOM = uuid.UUID("01960000-0000-7000-8000-000000000101")
VER_SINGLE = uuid.UUID("01960000-0000-7000-8000-000000000102")
VER_PAIR = uuid.UUID("01960000-0000-7000-8000-000000000103")


def _configuration() -> RoomConfiguration:
    rules = ExtractionRules()
    band = {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))}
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


def _frozen(version_id: uuid.UUID) -> FrozenRegression:
    return FrozenRegression(
        id=version_id,
        name="开机流程",
        version=1,
        target_key=STARTUP_TARGET,
        columns=("worst_temp_over",),
        serving={},
        artifact=None,
        pipeline_id=uuid.uuid4(),
        evaluation_mae=2.0,
        evaluation_rmse=3.0,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )


def _episode(minute: int, running_set: tuple[str, ...]) -> Episode:
    started = BASE + timedelta(minutes=minute)
    return Episode(
        started_at=started,
        running_set=running_set,
        complied_at=started + timedelta(minutes=15),
        outcome=OUTCOME_USABLE,
        readings={"K01": {METRIC_WORKSHOP_TEMP: 28.0}},
        idle_minutes=30,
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
            raise RuntimeError("inference exploded")
        return self.estimates.get(version.id)


def _reader() -> AcSourceReader:
    return AcSourceReader(source=FakeAcSource(), timezone="Asia/Shanghai")


def _context(inference: _FakeInference) -> PredictionContext:
    return PredictionContext(
        room_id=ROOM_ID,
        reader=_reader(),
        inference=cast(WorkflowInference, inference),
        configuration=_configuration(),
    )


def _make_prestart(
    readings_for: (
        dict[datetime, dict[str, dict[str, float | None]]] | None
    ) = None,
):
    default_readings: dict[str, dict[str, float | None]] = {
        "K01": {METRIC_WORKSHOP_TEMP: 27.0}
    }

    async def _load(
        _reader: AcSourceReader,
        _config: RoomConfiguration,
        items: list[tuple[StartConditions, object]],
    ) -> list[tuple[StartConditions, object]]:
        return [
            (
                StartConditions(
                    started_at=cond.started_at,
                    running_set=cond.running_set,
                    idle_minutes=cond.idle_minutes,
                    readings=(
                        readings_for.get(cond.started_at, default_readings)
                        if readings_for is not None
                        else default_readings
                    ),
                ),
                meta,
            )
            for cond, meta in items
        ]

    return _load


def _patch_timeline(
    monkeypatch: pytest.MonkeyPatch,
    *,
    saved: dict[tuple[datetime, tuple[str, ...]], AcStartupPrediction],
    history: list[RoomStartupModelHistory],
    versions: dict[uuid.UUID, FrozenRegression],
) -> None:
    monkeypatch.setattr(
        ac_startup_prediction_crud,
        "map_by_room_moments",
        AsyncMock(return_value=saved),
    )
    monkeypatch.setattr(
        room_model_history_crud, "list_by_room", AsyncMock(return_value=history)
    )
    monkeypatch.setattr(
        recorder, "regressions_by_id", AsyncMock(return_value=versions)
    )


def test_snapshot_bindings_round_trips_and_prefers_exact_scope() -> None:
    raw = snapshot_bindings(
        {("K02", "K01"): VER_PAIR, (): VER_ROOM, ("K01",): VER_SINGLE}
    )
    row = RoomStartupModelHistory(
        room_id=ROOM_ID,
        effective_at=BASE,
        model_id=MODEL_A,
        bindings_json=[
            *raw,
            {"serial": "K01", "model_version_id": "not-a-uuid"},
            {"serial": "K02", "model_version_id": 123},
        ],
        updated_by="tester",
    )
    parsed = parse_snapshot(row)
    assert isinstance(parsed, TimelineSnapshot)
    assert parsed.version_for(("K01",)) == VER_SINGLE
    assert parsed.version_for(("K02", "K01")) == VER_PAIR
    assert parsed.version_for(("K02",)) == VER_ROOM


def test_episode_key_normalizes_running_set_order() -> None:
    assert episode_key(_episode(0, ("K02", "K01"))) == (BASE, ("K01", "K02"))


async def test_sync_room_model_history_skips_unchanged_and_records_change(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = AsyncMock(spec=AsyncSession)
    snapshot = snapshot_bindings({(): VER_ROOM})
    state: tuple[uuid.UUID | None, list[dict[str, object]]] = (
        MODEL_A,
        snapshot,
    )
    latest_row: RoomStartupModelHistory | None = None
    monkeypatch.setattr(
        timeline_service,
        "_current_state",
        AsyncMock(side_effect=lambda *_a: state),
    )
    monkeypatch.setattr(
        room_model_history_crud,
        "latest",
        AsyncMock(side_effect=lambda *_a: latest_row),
    )
    first = await sync_room_model_history(
        session, ROOM_ID, actor="alice", timezone="Asia/Shanghai"
    )
    assert first is not None
    assert first.model_id == MODEL_A
    latest_row = first
    assert (
        await sync_room_model_history(
            session, ROOM_ID, actor="alice", timezone="Asia/Shanghai"
        )
        is None
    )
    state = (None, [])
    cleared = await sync_room_model_history(
        session, ROOM_ID, actor="alice", timezone="Asia/Shanghai"
    )
    assert cleared is not None
    assert cleared.model_id is None


async def test_resolve_for_extraction_reuses_durable_and_scores_timeline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_saved, ep_before = _episode(10, ("K01",)), _episode(0, ("K01",))
    ep_t1, ep_t2_zero = _episode(20, ("K01",)), _episode(40, ("K02",))
    saved_row = AcStartupPrediction(
        room_id=ROOM_ID,
        started_at=ep_saved.started_at,
        running_set=["K01"],
        predicted_duration_minutes=18.5,
        predicted_model_id=MODEL_A,
        predicted_model_version_id=VER_SINGLE,
        prediction_source=PREDICTION_SOURCE_RECORDED,
        predicted_at=BASE,
    )
    history = [
        RoomStartupModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE + timedelta(minutes=15),
            model_id=MODEL_A,
            bindings_json=snapshot_bindings({("K01",): VER_SINGLE}),
            updated_by="u",
        ),
        RoomStartupModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE + timedelta(minutes=30),
            model_id=MODEL_A,
            bindings_json=snapshot_bindings({(): VER_ROOM}),
            updated_by="u",
        ),
    ]
    _patch_timeline(
        monkeypatch,
        saved={episode_key(ep_saved): saved_row},
        history=history,
        versions={VER_SINGLE: _frozen(VER_SINGLE), VER_ROOM: _frozen(VER_ROOM)},
    )
    monkeypatch.setattr(recorder, "load_prestart_samples", _make_prestart())
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    context = _context(_FakeInference({VER_SINGLE: 22.0, VER_ROOM: 0.0}))

    resolved = await resolve_for_extraction(
        sessions, context, [ep_saved, ep_before, ep_t1, ep_t2_zero]
    )
    assert episode_key(ep_before) not in resolved
    assert resolved[episode_key(ep_saved)].predicted_duration_minutes == 18.5
    assert resolved[episode_key(ep_saved)].is_new is False
    assert resolved[episode_key(ep_t1)].predicted_duration_minutes == 22.0
    assert resolved[episode_key(ep_t1)].is_new is True
    assert resolved[episode_key(ep_t2_zero)].predicted_duration_minutes == 0.0


async def test_missing_observations_never_zero_and_inference_errors_degrade(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_missing, ep_valid = _episode(20, ("K01",)), _episode(25, ("K01",))
    history = [
        RoomStartupModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE,
            model_id=MODEL_A,
            bindings_json=snapshot_bindings({(): VER_ROOM}),
            updated_by="u",
        )
    ]
    _patch_timeline(
        monkeypatch,
        saved={},
        history=history,
        versions={VER_ROOM: _frozen(VER_ROOM)},
    )
    monkeypatch.setattr(
        recorder,
        "load_prestart_samples",
        _make_prestart(
            {
                ep_missing.started_at: {"K01": {METRIC_WORKSHOP_TEMP: None}},
                ep_valid.started_at: {"K01": {METRIC_WORKSHOP_HUMIDITY: 55.0}},
            }
        ),
    )
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))

    resolved = await resolve_for_extraction(
        sessions,
        _context(_FakeInference({VER_ROOM: 14.0})),
        [ep_missing, ep_valid],
    )
    assert episode_key(ep_missing) not in resolved
    assert resolved[episode_key(ep_valid)].predicted_duration_minutes == 14.0

    degraded = await resolve_for_extraction(
        sessions,
        _context(_FakeInference({}, should_raise=True)),
        [ep_valid],
    )
    assert degraded == {}


async def test_score_with_active_versions_and_persist_only_new(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_row = AcStartupEpisode(
        batch_id=uuid.uuid4(),
        room_id=ROOM_ID,
        started_at=BASE,
        running_set=["K01"],
        outcome=OUTCOME_USABLE,
        duration_minutes=12,
        readings={},
        idle_minutes=15,
    )
    active = ActiveStartupModel(
        model_id=MODEL_A,
        targets=WorkflowTargets(
            configuration=_configuration(),
            targets={(STARTUP_KIND, ()): _frozen(VER_ROOM)},
        ),
        bindings_snapshot=snapshot_bindings({(): VER_ROOM}),
    )
    monkeypatch.setattr(recorder, "load_prestart_samples", _make_prestart())
    scored = await score_with_active_versions(
        reader=_reader(),
        inference=cast(WorkflowInference, _FakeInference({VER_ROOM: 11.5})),
        active=active,
        episodes=[ep_row],
    )
    key = episode_key(ep_row)
    assert scored[key].prediction_source == PREDICTION_SOURCE_BACKFILLED
    assert scored[key].predicted_duration_minutes == 11.5

    upsert_mock = AsyncMock()
    monkeypatch.setattr(ac_startup_prediction_crud, "upsert_many", upsert_mock)
    old_key = (BASE + timedelta(minutes=5), ("K01",))
    old = ResolvedPrediction(
        9.0, MODEL_A, VER_ROOM, PREDICTION_SOURCE_RECORDED, BASE, is_new=False
    )
    await persist_new_predictions(
        AsyncMock(spec=AsyncSession), ROOM_ID, {key: scored[key], old_key: old}
    )
    assert len(upsert_mock.await_args.args[1]) == 1


def test_hvac_event_filter_strips_prediction_audit_columns() -> None:
    columns = (
        *AUDIT_COLUMNS,
        FrameColumn("worst_temp_over", "worst_temp_over", "number"),
        FrameColumn(STARTUP_TARGET, STARTUP_TARGET, "number"),
    )
    row = {
        "event_id": str(uuid.uuid4()),
        "batch_id": str(uuid.uuid4()),
        "room_id": str(ROOM_ID),
        "started_at": BASE.isoformat(),
        "complied_at": (BASE + timedelta(minutes=10)).isoformat(),
        "running_set": "K01",
        "outcome": OUTCOME_USABLE,
        "is_excluded": False,
        "exclusion_reason": None,
        "is_assessed": True,
        "is_label_consistent": True,
        "event_readings": "{}",
        "created_at": BASE.isoformat(),
        "updated_at": BASE.isoformat(),
        "predicted_duration_minutes": 11.2,
        "prediction_source": PREDICTION_SOURCE_RECORDED,
        "predicted_model_version_id": str(VER_ROOM),
        "worst_temp_over": 3.0,
        STARTUP_TARGET: 10.0,
    }
    source = HvacSourceContract("hvac_startup", str(ROOM_ID), None, "fp", 4)
    frame = HvacFrame(
        columns=columns,
        rows=(tuple(row[col.key] for col in columns),),
        source=source,
    )
    filtered = HvacEventFilter(HvacEventFilter.CONFIG_MODEL()).run(
        {"frame": frame}
    )["frame"]
    assert "predicted_duration_minutes" not in filtered.keys
    assert "prediction_source" not in filtered.keys
    assert "predicted_model_version_id" not in filtered.keys
    assert filtered.values_of(STARTUP_TARGET) == [10.0]
