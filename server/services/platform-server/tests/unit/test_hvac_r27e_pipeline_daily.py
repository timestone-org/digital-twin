"""验证 R27e 共享时间线、预测记录器与日增量外壳的边界与锁序契约。"""

import math
import uuid
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_shutdown_batch_crud,
    ac_shutdown_prediction_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_prediction_crud,
    room_model_history_crud,
    room_shutdown_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcShutdownBatch,
    AcStartupBatch,
    AcWorkflowBinding,
    AcWorkflowCombinationBinding,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
)
from platform_server.apps.hvac.services import (
    ac_room_model_timeline as startup_timeline,
)
from platform_server.apps.hvac.services import (
    ac_room_shutdown_model_timeline as shutdown_timeline,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_daily,
    ac_startup_daily,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_recorder as shutdown_recorder,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_recorder as startup_recorder,
)
from platform_server.apps.hvac.services._prediction_pipeline_base import (
    enabled_publications,
    mapping_from_binding_rows,
    ordered_room_models,
    room_models_and_publications,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
    ShutdownEpisode,
    ShutdownExtractionRules,
    shutdown_fingerprint,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    Episode,
    ExtractionRules,
)
from platform_server.apps.hvac.services.ac_startup_windows import WINDOW_COLUMNS
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
)
from platform_server.apps.modeling.operators.hvac_source import LOSS_TARGET
from unit.source_fakes import FakeAcSource
from unit.test_ac_startup_worker import BATCH_ID, ROOM_ID
from unit.test_hvac_r27e_worker_shells import (
    _frozen,
    _room_config,
    _StubSessions,
)

BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)  # 固定测试基准时刻
TZ = "Asia/Shanghai"  # 固定业务时区
MODEL_A = uuid.UUID("0198e200-0000-7000-8000-000000000021")  # 测试模型 A
MODEL_B = uuid.UUID("0198e200-0000-7000-8000-000000000022")  # 测试模型 B
VER_A = uuid.UUID("0198e200-0000-7000-8000-000000000201")  # 测试版本 A
VER_B = uuid.UUID("0198e200-0000-7000-8000-000000000202")  # 测试版本 B


def _model_row(
    model_id: uuid.UUID, name: str, *, trained_at: datetime | None
) -> AcModel:
    """构造测试用房间预测模型实体。Args: model_id, name, trained_at。"""
    row = AcModel(
        id=model_id,
        room_id=ROOM_ID,
        name=name,
        prediction_mode="both",
        serving_sets=[["K01"]],
        half_life_days=180.0,
        status="ready",
        created_by="a",
    )
    row.created_at = row.updated_at = BASE
    row.trained_at = trained_at
    return row


async def test_pipeline_timeline_helpers_and_seeding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证共享时间线查询排序、解析、绑定映射与幂等补基线逻辑。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    assert await enabled_publications(session, []) == set()
    session.scalars = AsyncMock(
        side_effect=[SimpleNamespace(all=list) for _ in range(3)]
    )
    assert await room_models_and_publications(session, ROOM_ID) == ([], set())
    assert (
        await ordered_room_models(
            session, ROOM_ID, includes_mode=lambda _mode: True
        )
        == []
    )

    model_old = _model_row(MODEL_A, "m1", trained_at=None)
    model_pub = _model_row(MODEL_B, "m2", trained_at=BASE)
    session.scalars = AsyncMock(
        side_effect=[
            SimpleNamespace(all=lambda: [model_old, model_pub]),
            SimpleNamespace(all=lambda: [MODEL_B]),
            SimpleNamespace(all=lambda: [model_old, model_pub]),
            SimpleNamespace(all=lambda: [MODEL_B]),
        ]
    )
    assert [
        item.id
        for item in await startup_timeline._ordered_startup_models(
            session, ROOM_ID
        )
    ] == [MODEL_B, MODEL_A]
    assert [
        item.id
        for item in await shutdown_timeline._ordered_shutdown_models(
            session, ROOM_ID
        )
    ] == [MODEL_B, MODEL_A]

    other_room = uuid.UUID("0198e200-0000-7000-8000-000000000099")
    session.execute = AsyncMock(
        return_value=SimpleNamespace(
            all=lambda: [(ROOM_ID, "startup"), (other_room, "shutdown")]
        )
    )
    assert await startup_timeline._rooms_with_startup_models(session) == {
        ROOM_ID
    }
    assert await shutdown_timeline._rooms_with_shutdown_models(session) == {
        other_room
    }

    bindings = [
        AcWorkflowBinding(
            model_id=MODEL_A,
            kind="hvac_startup",
            serial="",
            model_version_id=VER_A,
            updated_by="a",
        ),
        AcWorkflowBinding(
            model_id=MODEL_A,
            kind="hvac_startup",
            serial="K01",
            model_version_id=VER_B,
            updated_by="a",
        ),
        AcWorkflowCombinationBinding(
            model_id=MODEL_A,
            kind="hvac_startup",
            scope_digest=b"\x01" * 32,
            running_set=("K01", "K02"),
            model_version_id=VER_B,
            updated_by="a",
        ),
        AcWorkflowBinding(
            model_id=MODEL_A,
            kind="hvac_startup",
            serial="K02",
            model_version_id=uuid.uuid4(),
            updated_by="a",
        ),
    ]
    versions = {VER_A: _frozen(VER_A), VER_B: _frozen(VER_B)}
    assert mapping_from_binding_rows(bindings, versions, {("K01",)}) == {
        (): VER_A,
        ("K01",): VER_B,
    }
    assert shutdown_timeline.shutdown_mapping_from_rows(
        bindings, versions, None
    ) == {
        (): VER_A,
        ("K01",): VER_B,
        ("K01", "K02"): VER_B,
    }

    monkeypatch.setattr(
        startup_timeline,
        "_ordered_startup_models",
        AsyncMock(return_value=[model_old, model_pub]),
    )
    monkeypatch.setattr(
        startup_timeline,
        "load_targets",
        AsyncMock(
            side_effect=[
                None,
                WorkflowTargets(
                    _room_config(),
                    {
                        (shutdown_timeline.SHUTDOWN_LOSS_KIND, ()): _frozen(
                            VER_A
                        )
                    },
                ),
            ]
        ),
    )
    assert (
        await startup_timeline.resolve_active_startup_model(
            session, ROOM_ID, TZ
        )
        is None
    )
    monkeypatch.setattr(
        startup_timeline, "load_targets", AsyncMock(return_value=None)
    )
    assert await startup_timeline._current_state(session, ROOM_ID, TZ) == (
        None,
        [],
    )
    monkeypatch.setattr(
        startup_timeline,
        "load_targets",
        AsyncMock(
            return_value=WorkflowTargets(
                _room_config(),
                {(startup_timeline.STARTUP_KIND, ()): _frozen(VER_A)},
            )
        ),
    )
    assert await startup_timeline._current_state(session, ROOM_ID, TZ) == (
        MODEL_A,
        snapshot_bindings({(): VER_A}),
    )
    monkeypatch.setattr(
        workflow_binding, "list_for_model", AsyncMock(return_value=[])
    )
    assert await startup_timeline._current_state(session, ROOM_ID, None) == (
        None,
        [],
    )
    monkeypatch.setattr(
        shutdown_timeline,
        "_ordered_shutdown_models",
        AsyncMock(return_value=[model_pub]),
    )
    monkeypatch.setattr(
        shutdown_timeline, "load_targets", AsyncMock(return_value=None)
    )
    assert await shutdown_timeline._current_state(session, ROOM_ID, TZ) == (
        None,
        [],
    )
    monkeypatch.setattr(
        shutdown_timeline,
        "load_targets",
        AsyncMock(
            return_value=WorkflowTargets(
                _room_config(),
                {
                    (shutdown_timeline.SHUTDOWN_LOSS_KIND, ()): _frozen(
                        VER_B, target_key=LOSS_TARGET
                    )
                },
            )
        ),
    )
    assert await shutdown_timeline._current_state(session, ROOM_ID, TZ) == (
        MODEL_B,
        snapshot_bindings({(): VER_B}),
    )
    assert await shutdown_timeline._current_state(session, ROOM_ID, None) == (
        None,
        [],
    )

    sessions = cast(Sessions, _StubSessions(session))
    monkeypatch.setattr(
        room_model_history_crud,
        "rooms_with_history",
        AsyncMock(return_value={ROOM_ID}),
    )
    monkeypatch.setattr(
        startup_timeline,
        "_rooms_with_startup_models",
        AsyncMock(return_value={ROOM_ID, other_room}),
    )
    monkeypatch.setattr(
        startup_timeline,
        "sync_room_model_history",
        AsyncMock(
            return_value=RoomStartupModelHistory(
                room_id=other_room,
                effective_at=BASE,
                model_id=MODEL_A,
                bindings_json=[],
                updated_by="system:bootstrap",
            )
        ),
    )
    assert await startup_timeline.seed_missing_room_histories(sessions, TZ) == 1

    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "rooms_with_history",
        AsyncMock(return_value={ROOM_ID}),
    )
    monkeypatch.setattr(
        shutdown_timeline,
        "_rooms_with_shutdown_models",
        AsyncMock(return_value={ROOM_ID, other_room}),
    )
    monkeypatch.setattr(
        shutdown_timeline,
        "sync_room_shutdown_model_history",
        AsyncMock(
            return_value=RoomShutdownModelHistory(
                room_id=other_room,
                effective_at=BASE,
                model_id=MODEL_B,
                bindings_json=[],
                updated_by="system:bootstrap",
            )
        ),
    )
    assert (
        await shutdown_timeline.seed_missing_shutdown_room_histories(
            sessions, TZ
        )
        == 1
    )


async def test_recorder_empty_window_and_invalid_estimate_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开关机记录器在空输入、无推理器、时间窗特征与无效预测值下的边界行为。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    sessions = cast(Sessions, _StubSessions(session))
    config = _room_config()
    reader = AcSourceReader(source=FakeAcSource(), timezone=TZ)
    no_inf_startup = startup_recorder.PredictionContext(
        room_id=ROOM_ID, reader=reader, inference=None, configuration=config
    )
    assert (
        await startup_recorder.resolve_for_extraction(
            sessions, no_inf_startup, []
        )
        == {}
    )
    monkeypatch.setattr(
        ac_startup_prediction_crud,
        "map_by_room_moments",
        AsyncMock(return_value={}),
    )
    monkeypatch.setattr(
        room_model_history_crud, "list_by_room", AsyncMock(return_value=[])
    )
    ep_valid = Episode(
        started_at=BASE,
        running_set=("K01",),
        complied_at=BASE + timedelta(minutes=5),
        outcome=OUTCOME_USABLE,
        readings={"K01": {METRIC_WORKSHOP_TEMP: 28.0}},
        idle_minutes=10,
    )
    assert (
        await startup_recorder.resolve_for_extraction(
            sessions, no_inf_startup, [ep_valid]
        )
        == {}
    )
    no_inf_shutdown = shutdown_recorder.ShutdownPredictionContext(
        room_id=ROOM_ID, inference=None, configuration=config
    )
    assert (
        await shutdown_recorder.resolve_shutdown_for_extraction(
            sessions, no_inf_shutdown, []
        )
        == {}
    )

    upsert_startup = AsyncMock()
    upsert_shutdown = AsyncMock()
    monkeypatch.setattr(
        ac_startup_prediction_crud, "upsert_many", upsert_startup
    )
    monkeypatch.setattr(
        ac_shutdown_prediction_crud, "upsert_many", upsert_shutdown
    )
    await startup_recorder.persist_new_predictions(session, ROOM_ID, {})
    await shutdown_recorder.persist_new_shutdown_predictions(
        session, ROOM_ID, {}
    )
    upsert_startup.assert_not_awaited()
    upsert_shutdown.assert_not_awaited()

    win_col = next(iter(WINDOW_COLUMNS))
    ver_win = _frozen(VER_A, columns=(win_col,))
    active_startup = startup_timeline.ActiveStartupModel(
        model_id=MODEL_A,
        targets=WorkflowTargets(
            configuration=config,
            targets={(startup_timeline.STARTUP_KIND, ("K01",)): ver_win},
        ),
        bindings_snapshot=snapshot_bindings({("K01",): VER_A}),
    )
    ep_out_of_room = Episode(
        started_at=BASE,
        running_set=("K99",),
        complied_at=BASE + timedelta(minutes=5),
        outcome=OUTCOME_USABLE,
        readings={},
        idle_minutes=10,
    )
    assert (
        await startup_recorder.score_with_active_versions(
            reader=reader,
            inference=cast(WorkflowInference, object()),
            active=active_startup,
            episodes=[ep_out_of_room],
        )
        == {}
    )

    async def fake_prestart(
        _reader: object, _config: object, items: list[tuple[object, object]]
    ) -> list[tuple[object, object]]:
        """补齐有效温湿度实测。Args: _reader, _config, items。"""
        return [
            (
                SimpleNamespace(
                    started_at=BASE,
                    running_set=("K01",),
                    idle_minutes=10,
                    readings={"K01": {METRIC_WORKSHOP_TEMP: 28.0}},
                    minute_windows={},
                ),
                meta,
            )
            for _cond, meta in items
        ]

    win_mock = AsyncMock(return_value={BASE: {win_col: 1.5}})
    monkeypatch.setattr(
        startup_recorder, "load_prestart_samples", fake_prestart
    )
    monkeypatch.setattr(startup_recorder, "startup_windows", win_mock)
    monkeypatch.setattr(startup_recorder, "replace", lambda item, **_kw: item)

    class _BadStartupInf:
        """返回非有限预测值的推理替身。"""

        async def estimate(self, *_args: object) -> float:
            """返回 NaN。Args: _args。"""
            return math.nan

    assert (
        await startup_recorder.score_with_active_versions(
            reader=reader,
            inference=cast(WorkflowInference, _BadStartupInf()),
            active=active_startup,
            episodes=[ep_valid],
        )
        == {}
    )
    win_mock.assert_awaited_once()

    active_shutdown = shutdown_timeline.ActiveShutdownModel(
        model_id=MODEL_B,
        targets=WorkflowTargets(
            configuration=config,
            targets={
                (shutdown_timeline.SHUTDOWN_LOSS_KIND, ("K01",)): _frozen(
                    VER_B, target_key=LOSS_TARGET
                )
            },
        ),
        bindings_snapshot=snapshot_bindings({("K01",): VER_B}),
    )
    sd_ep = ShutdownEpisode(
        started_at=BASE,
        running_set=("K01",),
        lost_at=BASE + timedelta(minutes=10),
        loss_minutes=10,
        hold_minutes=10,
        outcome=SHUTDOWN_OUTCOME_USABLE,
        readings={
            serial: {
                METRIC_WORKSHOP_TEMP: 22.0,
                METRIC_WORKSHOP_HUMIDITY: 55.0,
            }
            for serial in ("K01", "K02")
        },
        temp_slope_5m=0.0,
        humidity_slope_5m=0.0,
    )

    class _OverCapInf:
        """返回超 14 天上限预测值的推理替身。"""

        async def estimate(self, *_args: object) -> float:
            """返回超上限时长。Args: _args。"""
            return 99_999.0

    assert (
        await shutdown_recorder.score_shutdown_with_active_versions(
            inference=cast(WorkflowInference, _OverCapInf()),
            active=active_shutdown,
            episodes=[sd_ep],
        )
        == {}
    )


async def test_daily_append_guards_locking_and_success_for_both_modes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开关机日增量外壳的缺失批次、缺快照、指纹失配、并发漂移与加锁追加。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    sessions = cast(Sessions, _StubSessions(session))
    config = _room_config()
    day = date(2026, 8, 12)
    reader = AcSourceReader(source=FakeAcSource(), timezone=TZ)
    startup_ctx = ExtractionContext(
        reader=reader, rules=ExtractionRules(), max_rows=100
    )
    shutdown_rules = ShutdownExtractionRules()
    shutdown_ctx = ShutdownExtractionContext(
        reader=reader, rules=shutdown_rules, max_rows=100
    )

    monkeypatch.setattr(
        ac_startup_batch_crud, "find_current", AsyncMock(return_value=None)
    )
    no_batch = await ac_startup_daily.append_day(
        sessions, startup_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert no_batch.outcome == ac_startup_daily.DAILY_RUN_SKIPPED
    assert "还没有当前批次" in (no_batch.reason or "")

    common_batch = {
        "id": BATCH_ID,
        "room_id": ROOM_ID,
        "status": BATCH_STATUS_READY,
        "is_current": True,
        "window_start": BASE,
        "window_end": BASE,
        "shard_total": 1,
        "episode_count": 0,
        "unmatched_exclusion_count": 0,
    }
    startup_batch = AcStartupBatch(
        **common_batch,
        params_fingerprint=config.fingerprint(),
        logic_version=LOGIC_VERSION,
        configuration_snapshot=None,
    )
    monkeypatch.setattr(
        ac_startup_batch_crud,
        "find_current",
        AsyncMock(return_value=startup_batch),
    )
    monkeypatch.setattr(
        ac_startup_daily, "load_configuration", AsyncMock(return_value=config)
    )
    no_snap = await ac_startup_daily.append_day(
        sessions, startup_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert no_snap.outcome == ac_startup_daily.DAILY_RUN_SKIPPED
    assert "缺少配置快照" in (no_snap.reason or "")

    startup_batch.configuration_snapshot = config.snapshot()
    startup_batch.params_fingerprint = "stale-fp"
    bad_fp = await ac_startup_daily.append_day(
        sessions, startup_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert bad_fp.outcome == ac_startup_daily.DAILY_RUN_SKIPPED
    assert "抽取参数" in (bad_fp.reason or "")

    startup_batch.params_fingerprint = config.fingerprint()
    lock_flags: list[bool] = []

    async def fake_startup_find(
        _session: AsyncSession,
        _room_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> AcStartupBatch | None:
        """记录加锁参数并在写事务模拟并发消失。

        Args: _session, _room_id, should_lock。
        """
        lock_flags.append(should_lock)
        return None if should_lock else startup_batch

    monkeypatch.setattr(
        ac_startup_batch_crud, "find_current", fake_startup_find
    )
    monkeypatch.setattr(
        ac_startup_daily, "extract_window", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        ac_startup_daily, "resolve_predictions", AsyncMock(return_value={})
    )
    drifted = await ac_startup_daily.append_day(
        sessions, startup_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert drifted.outcome == ac_startup_daily.DAILY_RUN_SKIPPED
    assert lock_flags == [False, True]

    ep = Episode(
        started_at=BASE,
        running_set=("K01",),
        complied_at=BASE + timedelta(minutes=8),
        outcome=OUTCOME_USABLE,
        readings={"K01": {METRIC_WORKSHOP_TEMP: 28.0}},
        idle_minutes=15,
    )
    monkeypatch.setattr(
        ac_startup_batch_crud,
        "find_current",
        AsyncMock(return_value=startup_batch),
    )
    monkeypatch.setattr(
        ac_startup_daily, "extract_window", AsyncMock(return_value=[ep])
    )
    monkeypatch.setattr(
        ac_startup_episode_crud, "replace_window", AsyncMock(return_value=1)
    )
    monkeypatch.setattr(
        ac_startup_episode_crud, "count_by_batch", AsyncMock(return_value=1)
    )
    monkeypatch.setattr(
        ac_startup_daily, "persist_new_predictions", AsyncMock()
    )
    appended = await ac_startup_daily.append_day(
        sessions, startup_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert (appended.outcome, appended.appended, appended.replaced) == (
        ac_startup_daily.DAILY_RUN_APPENDED,
        1,
        1,
    )
    assert startup_batch.episode_count == 1

    monkeypatch.setattr(
        ac_shutdown_batch_crud, "find_current", AsyncMock(return_value=None)
    )
    sd_missing = await ac_shutdown_daily.append_shutdown_day(
        sessions, shutdown_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert sd_missing.outcome == ac_shutdown_daily.DAILY_RUN_SKIPPED
    assert "关机事件当前批次" in (sd_missing.reason or "")

    sd_batch = AcShutdownBatch(
        **common_batch,
        params_fingerprint=shutdown_fingerprint(config, shutdown_rules),
        logic_version=SHUTDOWN_LOGIC_VERSION + 99,
        configuration_snapshot=config.snapshot(),
    )
    monkeypatch.setattr(
        ac_shutdown_batch_crud, "find_current", AsyncMock(return_value=sd_batch)
    )
    monkeypatch.setattr(
        ac_shutdown_daily, "load_configuration", AsyncMock(return_value=config)
    )
    sd_ver = await ac_shutdown_daily.append_shutdown_day(
        sessions, shutdown_ctx, room_id=ROOM_ID, day=day, timezone=TZ
    )
    assert sd_ver.outcome == ac_shutdown_daily.DAILY_RUN_SKIPPED
    assert "抽取逻辑" in (sd_ver.reason or "")

    sd_batch.logic_version = SHUTDOWN_LOGIC_VERSION
    assert (
        ac_shutdown_daily._fingerprint_mismatch(sd_batch, shutdown_ctx)
        == "房间配置不可用，请先全量重算"
    )
    sd_batch.params_fingerprint = "wrong-fp"
    assert (
        ac_shutdown_daily._fingerprint_mismatch(
            sd_batch,
            ShutdownExtractionContext(
                reader=reader,
                rules=shutdown_rules,
                max_rows=100,
                configuration=config,
            ),
        )
        == "当前关机批次的抽取参数或房间配置已变更，请先全量重算"
    )

    monkeypatch.setattr(
        ac_startup_batch_crud,
        "rooms_with_current",
        AsyncMock(return_value=[ROOM_ID]),
    )
    monkeypatch.setattr(
        ac_shutdown_batch_crud,
        "rooms_with_current",
        AsyncMock(return_value=[ROOM_ID]),
    )
    assert await ac_startup_daily.rooms_with_current_batch(session) == [ROOM_ID]
    assert await ac_shutdown_daily.rooms_with_current_shutdown_batch(
        session
    ) == [ROOM_ID]
