"""关机事件历史预测补全编排与对比统计的单元测试。"""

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
    ac_shutdown_backfill_crud,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_prediction_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import (
    ModelBatchMissing,
    ModelNotReady,
    RoomNotFound,
    ShutdownPredictionBackfillInProgress,
)
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcShutdownPredictionBackfill,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_backfill as backfill_service,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_query as prediction_query,
)
from platform_server.apps.hvac.services import ac_shutdown_query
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
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_backfill import (
    AcShutdownPredictionBackfillWorker,
    _partition_episodes,
    enqueue_shutdown_backfill,
    run_shutdown_backfill_job,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_query import (
    get_shutdown_prediction_summary,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_recorder import (
    ResolvedShutdownPrediction,
    shutdown_episode_key,
)
from platform_server.apps.hvac.services.ac_startup_prediction_query import (
    ComparisonFilters,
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
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_FAILED,
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_SUCCEEDED,
    BATCH_STATUS_READY,
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.operators.hvac_source import LOSS_TARGET
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)
ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000012")
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000000022")
MODEL_ID = uuid.UUID("01960000-0000-7000-8000-000000000032")
VER_A = uuid.UUID("01960000-0000-7000-8000-000000000211")
VER_B = uuid.UUID("01960000-0000-7000-8000-000000000212")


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
) -> AcShutdownEpisode:
    return AcShutdownEpisode(
        id=uuid.uuid4(),
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        started_at=BASE + timedelta(minutes=minute),
        running_set=["K01"],
        loss_minutes=actual,
        hold_minutes=actual,
        outcome=SHUTDOWN_OUTCOME_USABLE,
        readings={},
        predicted_loss_minutes=predicted,
        predicted_model_id=MODEL_ID if predicted is not None else None,
        predicted_model_version_id=version_id,
        prediction_source=source,
    )


def _batch() -> AcShutdownBatch:
    return AcShutdownBatch(
        id=BATCH_ID,
        room_id=ROOM_ID,
        params_fingerprint="fp",
        logic_version=1,
        window_start=BASE,
        window_end=BASE + timedelta(days=1),
        status=BATCH_STATUS_READY,
        is_current=True,
    )


def _active_model() -> ActiveShutdownModel:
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
        name="关机流程",
        version=1,
        target_key=LOSS_TARGET,
        columns=("mean_temp",),
        serving={},
        artifact=None,
        pipeline_id=uuid.uuid4(),
        evaluation_mae=2.0,
        evaluation_rmse=3.0,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )
    return ActiveShutdownModel(
        model_id=MODEL_ID,
        targets=WorkflowTargets(
            configuration=config, targets={(SHUTDOWN_LOSS_KIND, ()): frozen}
        ),
        bindings_snapshot=snapshot_bindings({(): VER_A}),
    )


def _new_job() -> AcShutdownPredictionBackfill:
    return AcShutdownPredictionBackfill(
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


def test_partition_shutdown_episodes_never_overwrites_recorded() -> None:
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


async def test_enqueue_shutdown_backfill_rejects_missing_or_busy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关机预测补全入队拒绝缺失房间、在途任务与缺失批次。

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
        await enqueue_shutdown_backfill(session, **args)

    monkeypatch.setattr(
        room_crud, "require_and_lock", AsyncMock(return_value=ROOM_ID)
    )
    monkeypatch.setattr(
        ac_shutdown_backfill_crud,
        "find_active",
        AsyncMock(return_value=object()),
    )
    with pytest.raises(ShutdownPredictionBackfillInProgress):
        await enqueue_shutdown_backfill(session, **args)

    monkeypatch.setattr(
        ac_shutdown_backfill_crud, "find_active", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_shutdown_batch_crud, "find_current", AsyncMock(return_value=None)
    )
    with pytest.raises(ModelBatchMissing):
        await enqueue_shutdown_backfill(session, **args)


async def test_enqueue_shutdown_backfill_checks_model_and_creates_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关机预测补全入队检查生效模型、同步时间线并创建排队任务。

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
        room_crud, "require_and_lock", AsyncMock(return_value=ROOM_ID)
    )
    monkeypatch.setattr(
        ac_shutdown_backfill_crud, "find_active", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_shutdown_batch_crud, "find_current", AsyncMock(return_value=_batch())
    )
    monkeypatch.setattr(
        backfill_service,
        "resolve_active_shutdown_model",
        AsyncMock(return_value=None),
    )
    with pytest.raises(ModelNotReady):
        await enqueue_shutdown_backfill(session, **args)

    active = _active_model()
    monkeypatch.setattr(
        backfill_service,
        "resolve_active_shutdown_model",
        AsyncMock(return_value=active),
    )
    sync_mock = AsyncMock()
    monkeypatch.setattr(
        backfill_service, "sync_room_shutdown_model_history", sync_mock
    )
    monkeypatch.setattr(backfill_service, "commit_before_receipt", AsyncMock())
    job = await enqueue_shutdown_backfill(session, **args)
    assert job.status == BACKFILL_STATUS_QUEUED
    sync_mock.assert_awaited_once_with(
        session,
        ROOM_ID,
        actor="alice",
        timezone="Asia/Shanghai",
        resolved=active,
    )


def _patch_job_mocks(
    monkeypatch: pytest.MonkeyPatch,
    job: AcShutdownPredictionBackfill,
    rows: list[AcShutdownEpisode],
    scored: dict[tuple[datetime, tuple[str, ...]], ResolvedShutdownPrediction],
) -> None:
    monkeypatch.setattr(
        ac_shutdown_backfill_crud, "get", AsyncMock(return_value=job)
    )
    monkeypatch.setattr(
        backfill_service,
        "resolve_active_shutdown_model",
        AsyncMock(return_value=_active_model()),
    )
    monkeypatch.setattr(
        ac_shutdown_episode_crud, "list_by_batch", AsyncMock(return_value=rows)
    )
    monkeypatch.setattr(
        backfill_service,
        "score_shutdown_with_active_versions",
        AsyncMock(return_value=scored),
    )
    monkeypatch.setattr(
        ac_shutdown_backfill_crud,
        "update_episode_prediction",
        AsyncMock(return_value=True),
    )
    monkeypatch.setattr(ac_shutdown_prediction_crud, "upsert_many", AsyncMock())


async def test_run_shutdown_backfill_job_processes_chunks_and_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ep_ok, ep_miss = _episode_row(0), _episode_row(10)
    ep_rec = _episode_row(
        20, predicted=9.0, source=PREDICTION_SOURCE_RECORDED, version_id=VER_A
    )
    job = _new_job()
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    inference = cast(WorkflowInference, object())
    scored = {
        shutdown_episode_key(ep_ok): ResolvedShutdownPrediction(
            14.0, MODEL_ID, VER_A, PREDICTION_SOURCE_BACKFILLED, BASE, True
        )
    }
    _patch_job_mocks(monkeypatch, job, [ep_ok, ep_miss, ep_rec], scored)

    finished = await run_shutdown_backfill_job(
        sessions, "Asia/Shanghai", inference, job.id
    )
    assert finished is not None
    assert (finished.status, finished.predicted_count) == (
        BACKFILL_STATUS_SUCCEEDED,
        1,
    )
    assert (finished.unavailable_count, finished.skipped_count) == (1, 1)

    monkeypatch.setattr(
        backfill_service,
        "resolve_active_shutdown_model",
        AsyncMock(return_value=None),
    )
    failed = await run_shutdown_backfill_job(
        sessions, "Asia/Shanghai", inference, job.id
    )
    assert failed is not None
    assert failed.status == BACKFILL_STATUS_FAILED


async def test_shutdown_backfill_worker_seeds_claims_and_drains(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    worker = AcShutdownPredictionBackfillWorker(
        sessions=sessions,
        timezone="Asia/Shanghai",
        inference=cast(WorkflowInference, object()),
    )
    monkeypatch.setattr(
        backfill_service,
        "seed_missing_shutdown_room_histories",
        AsyncMock(return_value=1),
    )
    monkeypatch.setattr(
        ac_shutdown_backfill_crud,
        "claim_next",
        AsyncMock(side_effect=[_new_job(), None]),
    )
    monkeypatch.setattr(
        backfill_service, "run_shutdown_backfill_job", AsyncMock()
    )
    await worker._seed_histories()
    assert await worker._tick() is True
    assert await worker._tick() is False
    worker.stop()
    await worker.drain(1.0)


def _patch_summary_mocks(
    monkeypatch: pytest.MonkeyPatch, rows: list[AcShutdownEpisode]
) -> None:
    monkeypatch.setattr(room_crud, "get", AsyncMock(return_value=object()))
    monkeypatch.setattr(
        ac_shutdown_backfill_crud,
        "latest_by_room",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        ac_shutdown_batch_crud, "find_current", AsyncMock(return_value=_batch())
    )
    monkeypatch.setattr(
        ac_shutdown_episode_crud,
        "count_missing_predictions",
        AsyncMock(return_value=1),
    )
    monkeypatch.setattr(
        ac_shutdown_episode_crud,
        "list_filtered_by_batch",
        AsyncMock(return_value=rows),
    )
    monkeypatch.setattr(
        prediction_query,
        "version_labels_by_id",
        AsyncMock(
            return_value={VER_A: ("关机流程", 1), VER_B: ("关机流程", 2)}
        ),
    )


async def test_shutdown_summary_and_filter_validation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [
        _episode_row(
            0,
            actual=0,
            predicted=0.0,
            source=PREDICTION_SOURCE_RECORDED,
            version_id=VER_A,
        ),
        _episode_row(
            30,
            actual=12,
            predicted=15.0,
            source=PREDICTION_SOURCE_BACKFILLED,
            version_id=VER_B,
        ),
        _episode_row(60, actual=18, predicted=None),
    ]
    _patch_summary_mocks(monkeypatch, rows)
    summary = await get_shutdown_prediction_summary(
        AsyncMock(spec=AsyncSession),
        room_id=ROOM_ID,
        filters=ComparisonFilters(),
    )
    assert (summary.missing_predictions, summary.overall.sample_count) == (1, 2)
    assert (summary.recorded.zero_count, summary.backfilled.waiting_count) == (
        1,
        1,
    )
    with pytest.raises(ValidationFailed):
        ac_shutdown_query.parse_shutdown_filters("bogus_outcome", None)
    with pytest.raises(ValidationFailed):
        ac_shutdown_query.parse_shutdown_filters(
            None, None, extra=EpisodeFilterQuery(prediction_source="bad")
        )
