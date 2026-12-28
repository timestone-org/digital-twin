"""开机事件历史预测补全编排与对比统计的单元测试。"""

import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from platform_server.apps.hvac.crud import (
    ac_startup_backfill_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_prediction_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import (
    ModelBatchMissing,
    ModelNotReady,
    RoomNotFound,
    StartupPredictionBackfillInProgress,
)
from platform_server.apps.hvac.models import (
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupPredictionBackfill,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_backfill as backfill_service,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_query as prediction_query,
)
from platform_server.apps.hvac.services import ac_startup_query
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    STARTUP_KIND,
    ActiveStartupModel,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_backfill import (
    AcPredictionBackfillWorker,
    _partition_episodes,
    enqueue_backfill,
    run_backfill_job,
)
from platform_server.apps.hvac.services.ac_startup_prediction_query import (
    ComparisonFilters,
    _accuracy_block,
    _ComparableEpisode,
    get_prediction_summary,
)
from platform_server.apps.hvac.services.ac_startup_prediction_recorder import (
    ResolvedPrediction,
    episode_key,
)
from platform_server.apps.hvac.services.ac_startup_query import (
    EpisodeFilterQuery,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_FAILED,
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_SUCCEEDED,
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.operators.hvac_source import STARTUP_TARGET
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from unit.source_fakes import FakeAcSource

BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)
ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000002")
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000000020")
MODEL_ID = uuid.UUID("01960000-0000-7000-8000-000000000030")
VER_A = uuid.UUID("01960000-0000-7000-8000-000000000201")
VER_B = uuid.UUID("01960000-0000-7000-8000-000000000202")


@dataclass
class _StubSessions:
    current_session: AsyncSession

    @asynccontextmanager
    async def session(self):
        yield self.current_session


def _episode_row(
    minute: int,
    *,
    actual: int | None = 10,
    predicted: float | None = None,
    source: str | None = None,
    version_id: uuid.UUID | None = None,
) -> AcStartupEpisode:
    return AcStartupEpisode(
        id=uuid.uuid4(),
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        started_at=BASE + timedelta(minutes=minute),
        running_set=["K01"],
        duration_minutes=actual,
        outcome=OUTCOME_USABLE,
        readings={},
        predicted_duration_minutes=predicted,
        predicted_model_id=MODEL_ID if predicted is not None else None,
        predicted_model_version_id=version_id,
        prediction_source=source,
    )


def _batch() -> AcStartupBatch:
    return AcStartupBatch(
        id=BATCH_ID,
        room_id=ROOM_ID,
        params_fingerprint="fp",
        logic_version=1,
        window_start=BASE,
        window_end=BASE + timedelta(days=1),
        status=BATCH_STATUS_READY,
        is_current=True,
    )


def _active_model() -> ActiveStartupModel:
    rules = ExtractionRules()
    band = {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))}
    config = RoomConfiguration(
        units=(BoundUnit(RoomUnit("K01", band), "KT_K01"),),
        members=("K01",),
        timezone="Asia/Shanghai",
        rules_fingerprint=rules.fingerprint(),
        rules=rules,
    )
    frozen = FrozenRegression(
        id=VER_A,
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
    return ActiveStartupModel(
        model_id=MODEL_ID,
        targets=WorkflowTargets(
            configuration=config, targets={(STARTUP_KIND, ()): frozen}
        ),
        bindings_snapshot=snapshot_bindings({(): VER_A}),
    )


def _new_job() -> AcStartupPredictionBackfill:
    return AcStartupPredictionBackfill(
        id=uuid.uuid4(),
        room_id=ROOM_ID,
        batch_id=BATCH_ID,
        status=BACKFILL_STATUS_QUEUED,
        should_recompute_backfilled=False,
        total_count=0,
        processed_count=0,
        predicted_count=0,
        unavailable_count=0,
        skipped_count=0,
        requested_by="alice",
    )


def test_partition_episodes_never_overwrites_recorded() -> None:
    ep_null = _episode_row(0)
    ep_bf = _episode_row(
        10,
        predicted=12.0,
        source=PREDICTION_SOURCE_BACKFILLED,
        version_id=VER_A,
    )
    ep_rec = _episode_row(
        20, predicted=15.0, source=PREDICTION_SOURCE_RECORDED, version_id=VER_A
    )
    rows = [ep_null, ep_bf, ep_rec]

    assert _partition_episodes(rows, should_recompute_backfilled=False) == (
        [ep_null],
        2,
    )
    assert _partition_episodes(rows, should_recompute_backfilled=True) == (
        [ep_null, ep_bf],
        1,
    )


async def test_enqueue_backfill_rejects_missing_or_busy_preconditions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开机预测补全入队拒绝缺失房间、在途任务与缺失批次。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    args = {
        "room_id": ROOM_ID,
        "should_recompute_backfilled": False,
        "requested_by": "alice",
        "timezone": "Asia/Shanghai",
    }
    monkeypatch.setattr(
        room_crud,
        "require_and_lock",
        AsyncMock(side_effect=RoomNotFound("房间不存在")),
    )
    with pytest.raises(RoomNotFound):
        await enqueue_backfill(session, **args)

    monkeypatch.setattr(
        room_crud, "require_and_lock", AsyncMock(return_value=ROOM_ID)
    )
    monkeypatch.setattr(
        ac_startup_backfill_crud,
        "find_active",
        AsyncMock(return_value=object()),
    )
    with pytest.raises(StartupPredictionBackfillInProgress):
        await enqueue_backfill(session, **args)

    monkeypatch.setattr(
        ac_startup_backfill_crud, "find_active", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_startup_batch_crud, "find_current", AsyncMock(return_value=None)
    )
    with pytest.raises(ModelBatchMissing):
        await enqueue_backfill(session, **args)


async def test_enqueue_backfill_checks_model_and_creates_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开机预测补全入队检查生效模型、同步时间线并创建排队任务。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        room_crud, "require_and_lock", AsyncMock(return_value=ROOM_ID)
    )
    monkeypatch.setattr(
        ac_startup_backfill_crud, "find_active", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_startup_batch_crud, "find_current", AsyncMock(return_value=_batch())
    )
    monkeypatch.setattr(
        backfill_service,
        "resolve_active_startup_model",
        AsyncMock(return_value=None),
    )
    with pytest.raises(ModelNotReady):
        await enqueue_backfill(
            session,
            room_id=ROOM_ID,
            should_recompute_backfilled=False,
            requested_by="alice",
            timezone="Asia/Shanghai",
        )

    active = _active_model()
    monkeypatch.setattr(
        backfill_service,
        "resolve_active_startup_model",
        AsyncMock(return_value=active),
    )
    sync_mock = AsyncMock()
    monkeypatch.setattr(backfill_service, "sync_room_model_history", sync_mock)
    monkeypatch.setattr(backfill_service, "commit_before_receipt", AsyncMock())
    job = await enqueue_backfill(
        session,
        room_id=ROOM_ID,
        should_recompute_backfilled=True,
        requested_by="alice",
        timezone="Asia/Shanghai",
    )
    assert job.status == BACKFILL_STATUS_QUEUED
    assert job.should_recompute_backfilled is True
    sync_mock.assert_awaited_once_with(
        session,
        ROOM_ID,
        actor="alice",
        timezone="Asia/Shanghai",
        resolved=active,
    )


def _patch_job_mocks(
    monkeypatch: pytest.MonkeyPatch,
    job: AcStartupPredictionBackfill,
    rows: list[AcStartupEpisode],
    scored: dict[tuple[datetime, tuple[str, ...]], ResolvedPrediction],
) -> None:
    monkeypatch.setattr(
        ac_startup_backfill_crud, "get", AsyncMock(return_value=job)
    )
    monkeypatch.setattr(
        backfill_service,
        "resolve_active_startup_model",
        AsyncMock(return_value=_active_model()),
    )
    monkeypatch.setattr(
        ac_startup_episode_crud, "list_by_batch", AsyncMock(return_value=rows)
    )
    monkeypatch.setattr(
        backfill_service,
        "score_with_active_versions",
        AsyncMock(return_value=scored),
    )
    monkeypatch.setattr(
        ac_startup_backfill_crud,
        "update_episode_prediction",
        AsyncMock(return_value=True),
    )
    monkeypatch.setattr(ac_startup_prediction_crud, "upsert_many", AsyncMock())


async def test_run_backfill_job_processes_chunks_and_handles_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_ok, ep_miss = _episode_row(0), _episode_row(10)
    ep_rec = _episode_row(
        20, predicted=9.0, source=PREDICTION_SOURCE_RECORDED, version_id=VER_A
    )
    job = _new_job()
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    reader = AcSourceReader(source=FakeAcSource(), timezone="Asia/Shanghai")
    inference = cast(WorkflowInference, object())
    scored = {
        episode_key(ep_ok): ResolvedPrediction(
            14.0, MODEL_ID, VER_A, PREDICTION_SOURCE_BACKFILLED, BASE, True
        )
    }
    _patch_job_mocks(monkeypatch, job, [ep_ok, ep_miss, ep_rec], scored)

    finished = await run_backfill_job(sessions, reader, inference, job.id)
    assert finished is not None
    assert (
        finished.status,
        finished.total_count,
        finished.predicted_count,
    ) == (
        BACKFILL_STATUS_SUCCEEDED,
        2,
        1,
    )
    assert (finished.unavailable_count, finished.skipped_count) == (1, 1)

    monkeypatch.setattr(
        backfill_service,
        "resolve_active_startup_model",
        AsyncMock(return_value=None),
    )
    failed = await run_backfill_job(sessions, reader, inference, job.id)
    assert failed is not None
    assert failed.status == BACKFILL_STATUS_FAILED


async def test_backfill_worker_seeds_claims_and_drains(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    reader = AcSourceReader(source=FakeAcSource(), timezone="Asia/Shanghai")
    worker = AcPredictionBackfillWorker(
        sessions=sessions,
        reader=reader,
        inference=cast(WorkflowInference, object()),
    )
    seed_mock, run_mock = AsyncMock(return_value=2), AsyncMock()
    monkeypatch.setattr(
        backfill_service, "seed_missing_room_histories", seed_mock
    )
    monkeypatch.setattr(
        ac_startup_backfill_crud,
        "claim_next",
        AsyncMock(side_effect=[_new_job(), None]),
    )
    monkeypatch.setattr(backfill_service, "run_backfill_job", run_mock)

    await worker._seed_histories()
    seed_mock.assert_awaited_once()
    assert await worker._tick() is True
    run_mock.assert_awaited_once()
    assert await worker._tick() is False
    worker.stop()
    await worker.drain(1.0)


def test_accuracy_block_reports_zero_and_waiting_metrics() -> None:
    empty = _accuracy_block([])
    assert (empty.sample_count, empty.mae, empty.zero_count) == (0, None, 0)

    block = _accuracy_block(
        [
            _ComparableEpisode(
                BASE,
                ["K01"],
                0,
                2.0,
                PREDICTION_SOURCE_RECORDED,
                MODEL_ID,
                VER_A,
            ),
            _ComparableEpisode(
                BASE + timedelta(minutes=10),
                ["K01"],
                10,
                14.0,
                PREDICTION_SOURCE_RECORDED,
                MODEL_ID,
                VER_A,
            ),
            _ComparableEpisode(
                BASE + timedelta(minutes=20),
                ["K01"],
                20,
                18.0,
                PREDICTION_SOURCE_BACKFILLED,
                MODEL_ID,
                VER_B,
            ),
        ]
    )
    assert (block.sample_count, block.zero_count, block.waiting_count) == (
        3,
        1,
        2,
    )
    assert block.zero_mae == pytest.approx(2.0)
    assert block.waiting_mae == pytest.approx(3.0)
    assert block.mae == pytest.approx(8.0 / 3.0)
    assert block.bias == pytest.approx(4.0 / 3.0)
    assert block.rmse == pytest.approx((24.0 / 3.0) ** 0.5)


def _patch_summary_mocks(
    monkeypatch: pytest.MonkeyPatch, rows: list[AcStartupEpisode]
) -> None:
    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=object()))
    monkeypatch.setattr(
        ac_startup_backfill_crud, "latest_by_room", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_startup_batch_crud, "find_current", AsyncMock(return_value=_batch())
    )
    monkeypatch.setattr(
        ac_startup_episode_crud,
        "count_missing_predictions",
        AsyncMock(return_value=1),
    )
    monkeypatch.setattr(
        ac_startup_episode_crud,
        "list_filtered_by_batch",
        AsyncMock(return_value=rows),
    )
    monkeypatch.setattr(
        prediction_query,
        "version_labels_by_id",
        AsyncMock(
            return_value={VER_A: ("开机流程", 1), VER_B: ("开机流程", 2)}
        ),
    )


async def test_get_prediction_summary_splits_recorded_and_backfilled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = AsyncMock(spec=AsyncSession)
    ep_pair = _episode_row(
        30,
        actual=12,
        predicted=15.0,
        source=PREDICTION_SOURCE_BACKFILLED,
        version_id=VER_B,
    )
    ep_pair.running_set = ["K01", "K02"]
    rows = [
        _episode_row(
            0,
            actual=0,
            predicted=0.0,
            source=PREDICTION_SOURCE_RECORDED,
            version_id=VER_A,
        ),
        ep_pair,
        _episode_row(60, actual=18, predicted=None),
    ]
    _patch_summary_mocks(monkeypatch, rows)
    summary = await get_prediction_summary(
        session, room_id=ROOM_ID, filters=ComparisonFilters()
    )
    assert (summary.missing_predictions, summary.overall.sample_count) == (1, 2)
    assert (summary.recorded.sample_count, summary.backfilled.sample_count) == (
        1,
        1,
    )
    filtered = await get_prediction_summary(
        session,
        room_id=ROOM_ID,
        filters=ComparisonFilters(
            prediction_source=PREDICTION_SOURCE_RECORDED, running_set=("K01",)
        ),
    )
    assert (
        filtered.overall.sample_count,
        filtered.backfilled.sample_count,
    ) == (
        1,
        0,
    )


def test_parse_filters_validates_prediction_source_and_time_bounds() -> None:
    parsed = ac_startup_query.parse_filters(
        OUTCOME_USABLE,
        "K02,K01",
        extra=EpisodeFilterQuery(
            prediction_source=PREDICTION_SOURCE_RECORDED,
            model_version_id=VER_A,
            started_at_gte=BASE,
            started_at_lt=BASE + timedelta(hours=1),
            should_include_excluded=False,
            has_prediction=True,
        ),
    )
    assert parsed.running_set == ("K01", "K02")
    assert parsed.should_include_excluded is False
    assert parsed.has_prediction is True

    with pytest.raises(ValidationFailed):
        ac_startup_query.parse_filters(
            None, None, extra=EpisodeFilterQuery(prediction_source="unknown")
        )
    with pytest.raises(ValidationFailed):
        ac_startup_query.parse_filters(
            None,
            None,
            extra=EpisodeFilterQuery(started_at_gte=BASE, started_at_lt=BASE),
        )
