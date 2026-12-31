"""验证 HVAC 达标范围、季节配置、补全入队与定时训练保存的去重与锁序契约。"""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors import PermissionDenied, ValidationFailed
from platform_server.apps.hvac.api.ac_model_maintenance import (
    put_training_schedule,
)
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.crud import (
    ac_metric_limit_crud,
    ac_model_crud,
    ac_shutdown_backfill_crud,
    ac_shutdown_batch_crud,
    ac_startup_backfill_crud,
    ac_startup_batch_crud,
    room_crud,
    room_model_history_crud,
    room_shutdown_model_history_crud,
)
from platform_server.apps.hvac.errors import (
    ModelConfigInvalid,
    ModelNotFound,
    RoomNotFound,
)
from platform_server.apps.hvac.models import (
    AcMetricLimit,
    AcModel,
    AcShutdownBatch,
    AcStartupBatch,
    AcTrainingSchedule,
    AcUnit,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.schemas.ac_compliance import (
    CompliancePolicyIn,
    WinterPeriodIn,
)
from platform_server.apps.hvac.schemas.ac_data import (
    MetricLimitIn,
    MetricLimitOut,
    MetricLimitsPutIn,
)
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    AcTrainingScheduleIn,
)
from platform_server.apps.hvac.services import (
    ac_compliance_service,
    ac_data_service,
    ac_training_schedule,
)
from platform_server.apps.hvac.services import (
    ac_room_model_timeline as startup_timeline,
)
from platform_server.apps.hvac.services import (
    ac_room_shutdown_model_timeline as shutdown_timeline,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_backfill as shutdown_backfill,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_backfill as startup_backfill,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    STARTUP_KIND,
    ActiveStartupModel,
    sync_room_model_history,
)
from platform_server.apps.hvac.services.ac_room_shutdown_model_timeline import (
    SHUTDOWN_LOSS_KIND,
    ActiveShutdownModel,
    sync_room_shutdown_model_history,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import WorkflowTargets
from platform_server.apps.hvac.startups import BATCH_STATUS_READY
from platform_server.apps.modeling.catalog import (
    MODELING_PUBLISH,
    MODELING_RUN,
    MODELING_VIEW,
)
from platform_server.apps.modeling.operators.hvac_source import (
    LOSS_TARGET,
    STARTUP_TARGET,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

BASE = datetime(2026, 1, 15, 8, 0, tzinfo=UTC)  # 冬季测试基准时刻
ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000901")  # 测试房间标识
UNIT_ID = uuid.UUID("01960000-0000-7000-8000-000000000902")  # 测试机组标识
MODEL_ID = uuid.UUID("01960000-0000-7000-8000-000000000903")  # 测试模型标识
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000000904")  # 测试批次标识
VER_ID = uuid.UUID("01960000-0000-7000-8000-000000000905")  # 测试版本标识
TZ = "Asia/Shanghai"  # 测试业务时区


def _caller(permissions: frozenset[str]) -> CallerContext:
    """构造带指定权限集合的调用方身份上下文。Args: permissions。"""
    return CallerContext(
        user_id=uuid.UUID("01960000-0000-7000-8000-000000000999"),
        username="tester",
        role="operator",
        permissions=permissions,
    )


def _room_config() -> RoomConfiguration:
    """构造单机组房间配置对象。"""
    rules = ExtractionRules()
    band = {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal("25.00"))}
    return RoomConfiguration(
        units=(BoundUnit(RoomUnit("K01", band), "KT_K01"),),
        members=("K01",),
        timezone=TZ,
        rules_fingerprint=rules.fingerprint(),
        rules=rules,
    )


def _frozen(target_key: str) -> FrozenRegression:
    """构造指定目标列的冻结回归版本对象。Args: target_key。"""
    return FrozenRegression(
        id=VER_ID,
        name="回归流程",
        version=1,
        target_key=target_key,
        columns=("worst_temp_over",),
        serving={},
        artifact=None,
        pipeline_id=uuid.uuid4(),
        evaluation_mae=1.5,
        evaluation_rmse=2.0,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )


def _startup_active() -> ActiveStartupModel:
    """构造测试用生效开机模型快照。"""
    return ActiveStartupModel(
        model_id=MODEL_ID,
        targets=WorkflowTargets(
            configuration=_room_config(),
            targets={(STARTUP_KIND, ()): _frozen(STARTUP_TARGET)},
        ),
        bindings_snapshot=snapshot_bindings({(): VER_ID}),
    )


def _shutdown_active() -> ActiveShutdownModel:
    """构造测试用生效关机模型快照。"""
    return ActiveShutdownModel(
        model_id=MODEL_ID,
        targets=WorkflowTargets(
            configuration=_room_config(),
            targets={(SHUTDOWN_LOSS_KIND, ()): _frozen(LOSS_TARGET)},
        ),
        bindings_snapshot=snapshot_bindings({(): VER_ID}),
    )


def _item(
    metric: str,
    lower: str | None = None,
    upper: str | None = None,
) -> dict[str, str | None]:
    """构造达标范围请求条目字典。Args: metric, lower, upper。"""
    return {"metric": metric, "lower_limit": lower, "upper_limit": upper}


def test_compliance_policy_schema_enforces_precision_order_and_period() -> None:
    """验证季节达标配置入参校验精度、上下限顺序及冬季月日格式。"""
    with pytest.raises(ValidationError, match="最多六位整数、两位小数"):
        CompliancePolicyIn.model_validate(
            {"non_winter": [_item(METRIC_WORKSHOP_TEMP, "20.123", "26")]}
        )
    with pytest.raises(ValidationError):
        WinterPeriodIn.model_validate({"start": "1-15", "end": "03-15"})
    with pytest.raises(ValidationError):
        WinterPeriodIn.model_validate({"start": "02-30", "end": "03-15"})
    with pytest.raises(ValidationError, match="下限不能高于上限"):
        CompliancePolicyIn.model_validate(
            {"non_winter": [_item(METRIC_WORKSHOP_TEMP, "28", "20")]}
        )


async def test_put_metric_limits_locks_once_skips_requery_and_quantizes_sorted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非季节达标范围保存单次加锁、免写后重查且按指标升序量化输出。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    unit = AcUnit(id=UNIT_ID, room_id=ROOM_ID, serial="K01", winter_policy=None)
    existing_temp = AcMetricLimit(
        ac_unit_id=UNIT_ID,
        metric=METRIC_WORKSHOP_TEMP,
        lower_limit=Decimal("18.00"),
        upper_limit=Decimal("24.00"),
    )
    obsolete = AcMetricLimit(
        ac_unit_id=UNIT_ID,
        metric="obsolete_metric",
        lower_limit=Decimal("1.00"),
        upper_limit=Decimal("2.00"),
    )
    lock_mock = AsyncMock(return_value=unit)
    delete_mock = AsyncMock()
    list_out_mock = AsyncMock(side_effect=AssertionError("unexpected requery"))
    monkeypatch.setattr(ac_data_service, "lock_unit", lock_mock)
    monkeypatch.setattr(
        ac_metric_limit_crud,
        "list_by_ac_unit",
        AsyncMock(return_value=[existing_temp, obsolete]),
    )
    monkeypatch.setattr(ac_metric_limit_crud, "delete", delete_mock)
    monkeypatch.setattr(ac_data_service, "list_metric_limits", list_out_mock)

    payload = MetricLimitsPutIn.model_validate(
        {
            "items": [
                _item(METRIC_WORKSHOP_TEMP, "20", "26.5"),
                _item(METRIC_WORKSHOP_HUMIDITY, "-0", None),
            ]
        }
    )
    result = await ac_data_service.put_metric_limits(
        session, ac_unit_id=UNIT_ID, payload=payload
    )

    lock_mock.assert_awaited_once_with(session, UNIT_ID)
    list_out_mock.assert_not_awaited()
    delete_mock.assert_awaited_once_with(session, obsolete)
    session.add.assert_called_once()
    session.flush.assert_awaited_once()
    assert (existing_temp.lower_limit, existing_temp.upper_limit) == (
        Decimal("20.00"),
        Decimal("26.50"),
    )
    assert result.model_dump(mode="json") == {
        "items": [
            _item(METRIC_WORKSHOP_HUMIDITY, "0.00", None),
            _item(METRIC_WORKSHOP_TEMP, "20.00", "26.50"),
        ]
    }


async def test_put_metric_limits_handles_double_null_and_winter_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证双空条目触发删除及已启冬季机组被非季节接口拒绝。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    unit = AcUnit(id=UNIT_ID, room_id=ROOM_ID, serial="K01", winter_policy=None)
    existing = AcMetricLimit(
        ac_unit_id=UNIT_ID,
        metric=METRIC_WORKSHOP_TEMP,
        lower_limit=Decimal("20.00"),
        upper_limit=Decimal("25.00"),
    )
    delete_mock = AsyncMock()
    monkeypatch.setattr(
        ac_data_service, "lock_unit", AsyncMock(return_value=unit)
    )
    monkeypatch.setattr(
        ac_metric_limit_crud,
        "list_by_ac_unit",
        AsyncMock(return_value=[existing]),
    )
    monkeypatch.setattr(ac_metric_limit_crud, "delete", delete_mock)

    cleared = await ac_data_service.put_metric_limits(
        session,
        ac_unit_id=UNIT_ID,
        payload=MetricLimitsPutIn(
            items=[MetricLimitIn(metric=METRIC_WORKSHOP_TEMP)]
        ),
    )
    assert cleared.items == []
    delete_mock.assert_awaited_once_with(session, existing)

    winter_unit = AcUnit(
        id=UNIT_ID,
        room_id=ROOM_ID,
        serial="K01",
        winter_policy={"period": {"start": "11-15", "end": "03-15"}},
    )
    monkeypatch.setattr(
        ac_data_service, "lock_unit", AsyncMock(return_value=winter_unit)
    )
    with pytest.raises(ValidationFailed, match="已启用冬季"):
        await ac_data_service.put_metric_limits(
            session, ac_unit_id=UNIT_ID, payload=MetricLimitsPutIn(items=[])
        )


async def test_replace_metric_limits_public_boundary_preserves_lock_and_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证公开 replace_metric_limits 保持单次加锁与规范化返回。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    lock_mock = AsyncMock()
    monkeypatch.setattr(ac_data_service, "lock_unit", lock_mock)
    monkeypatch.setattr(
        ac_metric_limit_crud, "list_by_ac_unit", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        ac_data_service,
        "list_metric_limits",
        AsyncMock(side_effect=AssertionError("unexpected requery")),
    )

    out = await ac_data_service.replace_metric_limits(
        session,
        ac_unit_id=UNIT_ID,
        payload=MetricLimitsPutIn.model_validate(
            {"items": [_item(METRIC_WORKSHOP_TEMP, "21", "25.5")]}
        ),
    )
    lock_mock.assert_awaited_once_with(session, UNIT_ID)
    assert out.model_dump(mode="json") == {
        "items": [_item(METRIC_WORKSHOP_TEMP, "21.00", "25.50")]
    }


async def test_put_policy_locks_once_skips_read_policy_and_matches_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证季节达标配置保存单次加锁、免重查并与 read_policy 输出等价。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    unit = AcUnit(id=UNIT_ID, room_id=ROOM_ID, serial="K01", winter_policy=None)
    compliance_lock = AsyncMock(return_value=unit)
    data_lock = AsyncMock(side_effect=AssertionError("duplicate lock_unit"))
    stored_mock = AsyncMock(side_effect=AssertionError("unexpected requery"))
    monkeypatch.setattr(ac_compliance_service, "lock_unit", compliance_lock)
    monkeypatch.setattr(ac_data_service, "lock_unit", data_lock)
    monkeypatch.setattr(ac_compliance_service, "_stored_policy", stored_mock)
    monkeypatch.setattr(ac_compliance_service, "utcnow", lambda: BASE)
    monkeypatch.setattr(
        ac_metric_limit_crud, "list_by_ac_unit", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        ac_data_service,
        "list_metric_limits",
        AsyncMock(side_effect=AssertionError("unexpected list_metric_limits")),
    )

    payload = CompliancePolicyIn.model_validate(
        {
            "winter_period": {"start": "11-15", "end": "03-15"},
            "non_winter": [
                _item(METRIC_WORKSHOP_TEMP, "24", "28"),
                _item(METRIC_WORKSHOP_HUMIDITY, "55", "65"),
            ],
            "winter": [
                _item(METRIC_WORKSHOP_TEMP, "20", "24"),
                _item(METRIC_WORKSHOP_HUMIDITY, "-0", "55.5"),
            ],
        }
    )
    written = await ac_compliance_service.put_policy(
        session, UNIT_ID, payload, timezone=TZ
    )

    compliance_lock.assert_awaited_once_with(session, UNIT_ID)
    data_lock.assert_not_awaited()
    stored_mock.assert_not_awaited()
    assert written.model_dump(mode="json") == {
        "winter_period": {"start": "11-15", "end": "03-15"},
        "non_winter": [
            _item(METRIC_WORKSHOP_HUMIDITY, "55.00", "65.00"),
            _item(METRIC_WORKSHOP_TEMP, "24.00", "28.00"),
        ],
        "winter": [
            _item(METRIC_WORKSHOP_TEMP, "20.00", "24.00"),
            _item(METRIC_WORKSHOP_HUMIDITY, "0.00", "55.50"),
        ],
        "effective_season": "winter",
        "effective_at": "2026-01-15T08:00:00.000Z",
        "timezone": TZ,
    }

    stored_limits = [
        MetricLimitOut(
            metric=METRIC_WORKSHOP_HUMIDITY,
            lower_limit=Decimal("55.00"),
            upper_limit=Decimal("65.00"),
        ),
        MetricLimitOut(
            metric=METRIC_WORKSHOP_TEMP,
            lower_limit=Decimal("24.00"),
            upper_limit=Decimal("28.00"),
        ),
    ]
    monkeypatch.setattr(
        ac_compliance_service,
        "_stored_policy",
        AsyncMock(return_value=(unit, stored_limits)),
    )
    reread = await ac_compliance_service.read_policy(
        session, UNIT_ID, timezone=TZ
    )
    assert reread.model_dump(mode="json") == written.model_dump(mode="json")


async def test_put_policy_without_winter_clears_policy_and_double_null_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证清空冬季区间时重置 winter_policy 并忽略双空非冬季条目。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    unit = AcUnit(
        id=UNIT_ID,
        room_id=ROOM_ID,
        serial="K01",
        winter_policy={"period": {"start": "11-15", "end": "03-15"}},
    )
    monkeypatch.setattr(
        ac_compliance_service, "lock_unit", AsyncMock(return_value=unit)
    )
    monkeypatch.setattr(ac_compliance_service, "utcnow", lambda: BASE)
    monkeypatch.setattr(
        ac_metric_limit_crud, "list_by_ac_unit", AsyncMock(return_value=[])
    )

    payload = CompliancePolicyIn.model_validate(
        {
            "winter_period": None,
            "non_winter": [
                _item(METRIC_WORKSHOP_TEMP, None, None),
                _item(METRIC_WORKSHOP_HUMIDITY, "40", None),
            ],
            "winter": [],
        }
    )
    result = await ac_compliance_service.put_policy(
        session, UNIT_ID, payload, timezone=TZ
    )
    assert unit.winter_policy is None
    assert (result.winter_period, result.winter, result.effective_season) == (
        None,
        [],
        "non_winter",
    )
    assert result.model_dump(mode="json")["non_winter"] == [
        _item(METRIC_WORKSHOP_HUMIDITY, "40.00", None)
    ]

    monkeypatch.setattr(
        ac_compliance_service,
        "_stored_policy",
        AsyncMock(return_value=(unit, result.non_winter)),
    )
    reread = await ac_compliance_service.read_policy(
        session, UNIT_ID, timezone=TZ
    )
    assert reread.model_dump(mode="json") == result.model_dump(mode="json")


def test_compliance_bound_handles_none_zero_and_value() -> None:
    """验证季节边界量化辅助函数处理空值、零值与常规小数。"""
    assert ac_compliance_service._bound(None) is None
    assert ac_compliance_service._bound(Decimal("-0")) == Decimal("0.00")
    assert ac_compliance_service._bound(Decimal("23.5")) == Decimal("23.50")


async def test_room_crud_require_and_lock_queries_for_update_and_raises() -> (
    None
):
    """验证 RoomCrud.require_and_lock 单语句加行锁并在缺失时抛 RoomNotFound。"""
    session = AsyncMock(spec=AsyncSession)
    found_result = MagicMock()
    found_result.scalar_one_or_none.return_value = ROOM_ID
    session.execute.return_value = found_result

    assert await room_crud.require_and_lock(session, ROOM_ID) == ROOM_ID
    session.execute.assert_awaited_once()
    compiled = str(
        session.execute.await_args.args[0].compile(dialect=postgresql.dialect())
    )
    assert "FOR UPDATE" in compiled
    assert "hvac_rooms" in compiled

    missing_result = MagicMock()
    missing_result.scalar_one_or_none.return_value = None
    session.execute.return_value = missing_result
    with pytest.raises(RoomNotFound, match="房间不存在"):
        await room_crud.require_and_lock(session, ROOM_ID)


async def test_sync_room_timelines_reuse_resolved_without_calling_current_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证传入已解析生效模型时开机与关机时间线同步均跳过重复解析。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    startup_active = _startup_active()
    shutdown_active = _shutdown_active()
    monkeypatch.setattr(
        startup_timeline,
        "_current_state",
        AsyncMock(side_effect=AssertionError("should skip _current_state")),
    )
    monkeypatch.setattr(
        shutdown_timeline,
        "_current_state",
        AsyncMock(side_effect=AssertionError("should skip _current_state")),
    )
    monkeypatch.setattr(
        room_model_history_crud, "latest", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(return_value=None),
    )

    startup_row = await sync_room_model_history(
        session, ROOM_ID, actor="alice", timezone=TZ, resolved=startup_active
    )
    shutdown_row = await sync_room_shutdown_model_history(
        session, ROOM_ID, actor="alice", timezone=TZ, resolved=shutdown_active
    )
    assert isinstance(startup_row, RoomStartupModelHistory)
    assert startup_row.model_id == MODEL_ID
    assert startup_row.bindings_json == startup_active.bindings_snapshot
    assert isinstance(shutdown_row, RoomShutdownModelHistory)
    assert shutdown_row.model_id == MODEL_ID
    assert shutdown_row.bindings_json == shutdown_active.bindings_snapshot

    monkeypatch.setattr(
        room_model_history_crud, "latest", AsyncMock(return_value=startup_row)
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(return_value=shutdown_row),
    )
    assert (
        await sync_room_model_history(
            session,
            ROOM_ID,
            actor="alice",
            timezone=TZ,
            resolved=startup_active,
        )
        is None
    )
    assert (
        await sync_room_shutdown_model_history(
            session,
            ROOM_ID,
            actor="alice",
            timezone=TZ,
            resolved=shutdown_active,
        )
        is None
    )


async def test_backfill_enqueues_avoid_duplicate_room_queries_and_re_resolve(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开机与关机补全入队单次锁房并向时间线透传已解析生效模型。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    require_lock = AsyncMock(return_value=ROOM_ID)
    monkeypatch.setattr(room_crud, "require_and_lock", require_lock)
    monkeypatch.setattr(
        room_crud,
        "get",
        AsyncMock(side_effect=AssertionError("unexpected room_crud.get")),
    )
    monkeypatch.setattr(
        room_crud,
        "lock_configuration",
        AsyncMock(side_effect=AssertionError("unexpected lock_configuration")),
    )

    batch_kwargs = {
        "id": BATCH_ID,
        "room_id": ROOM_ID,
        "params_fingerprint": "fp",
        "logic_version": 1,
        "window_start": BASE,
        "window_end": BASE + timedelta(days=1),
        "status": BATCH_STATUS_READY,
        "is_current": True,
    }
    startup_active = _startup_active()
    monkeypatch.setattr(
        ac_startup_backfill_crud, "find_active", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_startup_batch_crud,
        "find_current",
        AsyncMock(return_value=AcStartupBatch(**batch_kwargs)),
    )
    monkeypatch.setattr(
        startup_backfill,
        "resolve_active_startup_model",
        AsyncMock(return_value=startup_active),
    )
    startup_sync = AsyncMock()
    monkeypatch.setattr(
        startup_backfill, "sync_room_model_history", startup_sync
    )
    monkeypatch.setattr(startup_backfill, "commit_before_receipt", AsyncMock())
    await startup_backfill.enqueue_backfill(
        session,
        room_id=ROOM_ID,
        should_recompute_backfilled=False,
        requested_by="alice",
        timezone=TZ,
    )
    startup_sync.assert_awaited_once_with(
        session, ROOM_ID, actor="alice", timezone=TZ, resolved=startup_active
    )

    shutdown_active = _shutdown_active()
    monkeypatch.setattr(
        ac_shutdown_backfill_crud, "find_active", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        ac_shutdown_batch_crud,
        "find_current",
        AsyncMock(return_value=AcShutdownBatch(**batch_kwargs)),
    )
    monkeypatch.setattr(
        shutdown_backfill,
        "resolve_active_shutdown_model",
        AsyncMock(return_value=shutdown_active),
    )
    shutdown_sync = AsyncMock()
    monkeypatch.setattr(
        shutdown_backfill, "sync_room_shutdown_model_history", shutdown_sync
    )
    monkeypatch.setattr(shutdown_backfill, "commit_before_receipt", AsyncMock())
    await shutdown_backfill.enqueue_shutdown_backfill(
        session,
        room_id=ROOM_ID,
        should_recompute_backfilled=False,
        requested_by="alice",
        timezone=TZ,
    )
    shutdown_sync.assert_awaited_once_with(
        session, ROOM_ID, actor="alice", timezone=TZ, resolved=shutdown_active
    )
    assert require_lock.await_count == 2


async def test_put_training_schedule_enforces_locked_error_precedence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证定时训练保存单次锁模型并严格按 404、403、422 顺序校验。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    session.get.return_value = None
    get_mock = AsyncMock(side_effect=AssertionError("unexpected pre-lock get"))
    monkeypatch.setattr(ac_model_crud, "get", get_mock)

    enabled = AcTrainingScheduleIn(
        is_enabled=True, interval_minutes=60, expected_revision=0
    )
    disabled = AcTrainingScheduleIn(
        is_enabled=False, interval_minutes=60, expected_revision=0
    )
    manage_only = _caller(frozenset({AC_MANAGE}))
    full_perms = _caller(
        frozenset(
            {
                AC_MANAGE,
                AC_VIEW,
                MODELING_VIEW,
                MODELING_RUN,
                MODELING_PUBLISH,
            }
        )
    )

    monkeypatch.setattr(ac_model_crud, "lock", AsyncMock(return_value=None))
    with pytest.raises(ModelNotFound):
        await put_training_schedule(MODEL_ID, enabled, session, manage_only)

    pipeline_model = AcModel(
        id=MODEL_ID,
        room_id=ROOM_ID,
        name="m1",
        training_pipeline_id=uuid.uuid4(),
        created_by="alice",
    )
    lock_mock = AsyncMock(return_value=pipeline_model)
    monkeypatch.setattr(ac_model_crud, "lock", lock_mock)
    with pytest.raises(PermissionDenied):
        await put_training_schedule(MODEL_ID, enabled, session, manage_only)
    lock_mock.assert_awaited_once_with(session, MODEL_ID)
    session.get.assert_not_awaited()

    unbound_model = AcModel(
        id=MODEL_ID,
        room_id=ROOM_ID,
        name="m2",
        training_pipeline_id=None,
        created_by="alice",
    )
    monkeypatch.setattr(
        ac_model_crud, "lock", AsyncMock(return_value=unbound_model)
    )
    with pytest.raises(ModelConfigInvalid):
        await put_training_schedule(MODEL_ID, enabled, session, manage_only)

    lock_for_disable = AsyncMock(return_value=pipeline_model)
    monkeypatch.setattr(ac_model_crud, "lock", lock_for_disable)
    disabled_resp = await put_training_schedule(
        MODEL_ID, disabled, session, manage_only
    )
    assert disabled_resp.data is not None
    assert (disabled_resp.data.is_enabled, disabled_resp.data.revision) == (
        False,
        1,
    )
    lock_for_disable.assert_awaited_once_with(session, MODEL_ID)

    session.get.return_value = AcTrainingSchedule(
        model_id=MODEL_ID, is_enabled=False, interval_minutes=60, revision=1
    )
    lock_for_enable = AsyncMock(return_value=pipeline_model)
    monkeypatch.setattr(ac_model_crud, "lock", lock_for_enable)
    enabled_resp = await put_training_schedule(
        MODEL_ID,
        AcTrainingScheduleIn(
            is_enabled=True, interval_minutes=30, expected_revision=1
        ),
        session,
        full_perms,
    )
    assert enabled_resp.data is not None
    assert (enabled_resp.data.is_enabled, enabled_resp.data.revision) == (
        True,
        2,
    )
    lock_for_enable.assert_awaited_once_with(session, MODEL_ID)

    direct_out = await ac_training_schedule.save_schedule(
        session,
        MODEL_ID,
        AcTrainingScheduleIn(
            is_enabled=True, interval_minutes=30, expected_revision=2
        ),
    )
    assert (direct_out.is_enabled, direct_out.revision) == (True, 3)
    get_mock.assert_not_awaited()
