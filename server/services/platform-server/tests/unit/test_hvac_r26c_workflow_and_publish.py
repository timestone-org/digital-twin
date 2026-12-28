"""验证 R26c（F-146）工作流绑定、单趟时间线、写前视图与重名刷新契约。"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from platform_server.apps.hvac import deps as hvac_deps
from platform_server.apps.hvac.api import ac_models
from platform_server.apps.hvac.catalog import AC_MANAGE
from platform_server.apps.hvac.crud import (
    room_model_history_crud,
    room_shutdown_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.errors import (
    ModelConfigInvalid,
    ModelNotFound,
)
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    feature_names,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcWorkflowBinding,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.schemas import (
    AcModelCreateIn,
    AcModelOut,
    AcModelRetrainIn,
)
from platform_server.apps.hvac.schemas.ac_model import AcVersionAdoptIn
from platform_server.apps.hvac.schemas.ac_workflow_binding import (
    AcWorkflowBindingAssessmentOut,
    AcWorkflowBindingIn,
    AcWorkflowBindingOut,
    AcWorkflowBindingsIn,
    WorkflowKind,
)
from platform_server.apps.hvac.schemas.common import RoomRef, WorkshopRef
from platform_server.apps.hvac.services import (
    ac_model_query,
    ac_model_service,
    ac_room_model_timeline,
    ac_workflow,
    ac_workflow_adoption,
    ac_workflow_training,
)
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    parse_snapshot,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import WorkflowTargets
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from unit.source_fakes import InMemoryStream

BASE = datetime(2026, 7, 1, 8, 0, tzinfo=UTC)  # 固定测试时间基准
TZ = "Asia/Shanghai"  # 测试业务时区
ROOM_ID = uuid.UUID("0199a000-0000-7000-8000-000000000001")  # 房间 A 标识
ROOM_B = uuid.UUID("0199a000-0000-7000-8000-000000000002")  # 房间 B 标识
MODEL_A = uuid.UUID("0199a000-0000-7000-8000-000000000011")  # 模型 A 标识
MODEL_B = uuid.UUID("0199a000-0000-7000-8000-000000000012")  # 模型 B 标识
VER_START = uuid.UUID("0199a000-0000-7000-8000-000000000101")  # 开机版本
VER_STOP = uuid.UUID("0199a000-0000-7000-8000-000000000102")  # 关机版本
PIPE_ID = uuid.UUID("0199a000-0000-7000-8000-000000000201")  # 工作流标识


class _SingleSession:
    """将单个会话包装为 Sessions 协议。"""

    def __init__(self, session: AsyncSession) -> None:
        """初始化测试会话容器。Args: session。"""
        self._session = session

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """产出固定测试会话。"""
        yield self._session


def _config(serials: tuple[str, ...] = ("K01",)) -> RoomConfiguration:
    """构造测试房间配置。Args: serials。"""
    bands = {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal("26.00"))}
    units = tuple(BoundUnit(RoomUnit(s, bands), f"KT_{s}") for s in serials)
    rules = ExtractionRules()
    return RoomConfiguration(units, serials, TZ, rules.fingerprint(), rules)


def _model(
    model_id: uuid.UUID = MODEL_A,
    *,
    room_id: uuid.UUID = ROOM_ID,
    mode: str = "both",
    sets: list[list[str]] | None = None,
    trained_at: datetime | None = BASE,
    updated_at: datetime = BASE,
    config: RoomConfiguration | None = None,
) -> AcModel:
    """构造测试空调预测模型行。

    Args: model_id, room_id, mode, sets, trained_at, updated_at, config。
    """
    row = AcModel(
        id=model_id,
        room_id=room_id,
        name=f"模型-{model_id.hex[:6]}",
        prediction_mode=cast("ac_model_service.PredictionMode", mode),
        serving_sets=[["K01"]] if sets is None else list(sets),
        half_life_days=180.0,
        status="ready",
        trained_at=trained_at,
        configuration_snapshot=config.snapshot() if config else None,
        batch_fingerprint=config.fingerprint() if config else None,
        created_by="alice",
    )
    row.created_at = BASE
    row.updated_at = updated_at
    return row


def _ver(
    version_id: uuid.UUID, kind: WorkflowKind, config: RoomConfiguration
) -> FrozenRegression:
    """构造测试冻结回归版本。Args: version_id, kind, config。"""
    col = feature_names([bound.unit for bound in config.units])[0]
    key = "duration_minutes" if kind == "hvac_startup" else "loss_minutes"
    return FrozenRegression(
        id=version_id,
        name=f"v-{version_id.hex[:4]}",
        version=1,
        target_key=key,
        columns=(col,),
        serving={
            "steps": [],
            "hvac_source": {
                "kind": kind,
                "room_id": str(ROOM_ID),
                "serial": None,
                "running_set": None,
                "configuration_fingerprint": config.fingerprint(),
                "feature_version": FEATURE_VERSION,
            },
        },
        artifact=None,
        pipeline_id=PIPE_ID,
        evaluation_mae=1.0,
        evaluation_rmse=1.5,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )


def _caller() -> CallerContext:
    """构造具备空调与建模权限的测试调用方。"""
    perms = frozenset(
        {
            "ac:view",
            AC_MANAGE,
            "modeling:run",
            "modeling:publish",
            "modeling:view",
        }
    )
    return CallerContext(uuid.uuid4(), "alice", "admin", perms)


def _out_model() -> AcModelOut:
    """构造测试用模型对外响应对象。"""
    return AcModelOut(
        id=MODEL_A,
        name="早班",
        description=None,
        room=RoomRef(id=ROOM_ID, name="房"),
        workshop=WorkshopRef(id=uuid.uuid4(), name="车间"),
        prediction_mode="startup",
        serving_sets=[["K01"]],
        half_life_days=180.0,
        status="queued",
        error=None,
        training_pipeline_id=PIPE_ID,
        workflow_run_id=None,
        feature_version=None,
        trained_at=None,
        sample_count=None,
        window_start=None,
        window_end=None,
        precomputed_batch_id=None,
        metrics=None,
        is_batch_stale=False,
        is_feature_stale=False,
        created_by="alice",
        created_at=BASE,
        updated_at=BASE,
    )


async def test_save_bindings_fail_fast_scope_and_no_third_pass(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证加锁前作用域快速失败且返回免第三遍评估。Args: monkeypatch。"""
    config = _config()
    lock_reg = AsyncMock()
    monkeypatch.setattr(
        ac_workflow.ac_model_crud,
        "lock",
        AsyncMock(return_value=_model(mode="startup")),
    )
    monkeypatch.setattr(
        ac_workflow, "load_configuration", AsyncMock(return_value=config)
    )
    monkeypatch.setattr(ac_workflow, "lock_regressions", lock_reg)
    session = cast(AsyncSession, MagicMock())
    bad = AcWorkflowBindingsIn(
        bindings=[
            AcWorkflowBindingIn(
                kind="hvac_shutdown_loss", model_version_id=VER_STOP
            )
        ]
    )
    with pytest.raises(ModelConfigInvalid):
        await ac_workflow.save_bindings(
            session, MODEL_A, bad, timezone=TZ, actor="alice"
        )
    lock_reg.assert_not_awaited()

    v_start = _ver(VER_START, "hvac_startup", config)
    v_stop = _ver(VER_STOP, "hvac_shutdown_loss", config)
    monkeypatch.setattr(
        ac_workflow.ac_model_crud,
        "lock",
        AsyncMock(return_value=_model(mode="both")),
    )
    monkeypatch.setattr(
        ac_workflow,
        "regressions_by_id",
        AsyncMock(return_value={VER_START: v_start, VER_STOP: v_stop}),
    )
    monkeypatch.setattr(ac_workflow.workflow_binding, "replace", AsyncMock())
    scope_spy = MagicMock(wraps=ac_workflow._check_binding_scope)
    source_spy = MagicMock(wraps=ac_workflow._validate_source)
    assessed_fail = MagicMock(side_effect=AssertionError("不应第三遍评估"))
    monkeypatch.setattr(ac_workflow, "_check_binding_scope", scope_spy)
    monkeypatch.setattr(ac_workflow, "_validate_source", source_spy)
    monkeypatch.setattr(ac_workflow, "_assessed_binding", assessed_fail)

    payload = AcWorkflowBindingsIn(
        bindings=[
            AcWorkflowBindingIn(
                kind="hvac_startup", model_version_id=VER_START
            ),
            AcWorkflowBindingIn(
                kind="hvac_shutdown_loss", model_version_id=VER_STOP
            ),
        ]
    )
    saved = await ac_workflow.save_bindings(
        session, MODEL_A, payload, timezone=TZ, actor="alice"
    )
    assert lock_reg.await_count == 1
    assert scope_spy.call_count == 2
    assert source_spy.call_count == 2
    assessed_fail.assert_not_called()
    ok_assess = AcWorkflowBindingAssessmentOut(
        is_eligible=True, reason=None, name=None, version=None, pipeline_id=None
    )
    assert saved == [
        AcWorkflowBindingOut(
            kind="hvac_shutdown_loss",
            serial=None,
            running_set=None,
            model_version_id=VER_STOP,
            assessment=ok_assess,
        ),
        AcWorkflowBindingOut(
            kind="hvac_startup",
            serial=None,
            running_set=None,
            model_version_id=VER_START,
            assessment=ok_assess,
        ),
    ]


async def test_save_bindings_errors_and_load_targets_reuse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证保存绑定异常分支与预加载模型配置复用。Args: monkeypatch。"""
    session = cast(AsyncSession, MagicMock())
    monkeypatch.setattr(
        ac_workflow.ac_model_crud, "lock", AsyncMock(return_value=None)
    )
    with pytest.raises(ModelNotFound):
        await ac_workflow.save_bindings(
            session,
            MODEL_A,
            AcWorkflowBindingsIn(bindings=[]),
            timezone=TZ,
            actor="alice",
        )

    config, model = _config(), _model(mode="both")
    monkeypatch.setattr(
        ac_workflow.ac_model_crud, "lock", AsyncMock(return_value=model)
    )
    monkeypatch.setattr(
        ac_workflow, "load_configuration", AsyncMock(return_value=config)
    )
    dup = AcWorkflowBindingsIn(
        bindings=[
            AcWorkflowBindingIn(
                kind="hvac_startup", model_version_id=VER_START
            ),
            AcWorkflowBindingIn(kind="hvac_startup", model_version_id=VER_STOP),
        ]
    )
    with pytest.raises(ModelConfigInvalid, match="只能绑定一个"):
        await ac_workflow.save_bindings(
            session, MODEL_A, dup, timezone=TZ, actor="alice"
        )

    monkeypatch.setattr(ac_workflow, "lock_regressions", AsyncMock())
    monkeypatch.setattr(
        ac_workflow, "regressions_by_id", AsyncMock(return_value={})
    )
    one = AcWorkflowBindingsIn(
        bindings=[
            AcWorkflowBindingIn(kind="hvac_startup", model_version_id=VER_START)
        ]
    )
    with pytest.raises(ModelConfigInvalid, match="已归档"):
        await ac_workflow.save_bindings(
            session, MODEL_A, one, timezone=TZ, actor="alice"
        )

    ver = _ver(VER_START, "hvac_startup", config)
    row = AcWorkflowBinding(
        model_id=MODEL_A,
        kind="hvac_startup",
        serial="",
        model_version_id=VER_START,
        updated_by="alice",
    )
    monkeypatch.setattr(
        ac_workflow.workflow_binding,
        "list_for_model",
        AsyncMock(return_value=[row]),
    )
    monkeypatch.setattr(
        ac_workflow,
        "regressions_by_id",
        AsyncMock(return_value={VER_START: ver}),
    )
    no_get = AsyncMock(side_effect=AssertionError("不应查模型"))
    no_config = AsyncMock(side_effect=AssertionError("不应查配置"))
    monkeypatch.setattr(ac_workflow.ac_model_crud, "get", no_get)
    monkeypatch.setattr(ac_workflow, "load_configuration", no_config)
    targets = await ac_workflow.load_targets(
        session, MODEL_A, TZ, model=model, configuration=config
    )
    assert targets is not None
    assert targets.configuration is config
    assert targets.for_group("hvac_startup", ["K01"]) == ver
    no_get.assert_not_awaited()
    no_config.assert_not_awaited()


async def test_sync_all_room_histories_single_pass_and_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单趟同步查一次模型与发布态并缓存目标。Args: monkeypatch。"""
    config = _config()
    model_a = _model(MODEL_A, mode="both", updated_at=BASE)
    model_b = _model(
        MODEL_B,
        mode="shutdown",
        sets=[],
        updated_at=BASE + timedelta(minutes=5),
    )
    v_start = _ver(VER_START, "hvac_startup", config)
    v_stop = _ver(VER_STOP, "hvac_shutdown_loss", config)
    start_rows: list[RoomStartupModelHistory] = []
    stop_rows: list[RoomShutdownModelHistory] = []

    class _Session:
        """记录单趟同步查询次数与追加时间线行。"""

        def __init__(self) -> None:
            """初始化计数。"""
            self.calls = 0

        async def scalars(self, _stmt: object) -> SimpleNamespace:
            """按顺序返回房间模型与启用发布集合。Args: _stmt。"""
            self.calls += 1
            items = [model_a, model_b] if self.calls == 1 else [MODEL_B]
            return SimpleNamespace(all=lambda: items)

        def add(self, row: object) -> None:
            """收集时间线写入记录。Args: row。"""
            if isinstance(row, RoomStartupModelHistory):
                start_rows.append(row)
            elif isinstance(row, RoomShutdownModelHistory):
                stop_rows.append(row)

        async def flush(self) -> None:
            """模拟刷新缓冲。"""

    by_id = {
        MODEL_A: WorkflowTargets(config, {("hvac_startup", ()): v_start}),
        MODEL_B: WorkflowTargets(config, {("hvac_shutdown_loss", ()): v_stop}),
    }
    load_t = AsyncMock(side_effect=lambda _s, mid, _tz, **_k: by_id.get(mid))
    monkeypatch.setattr(ac_room_model_timeline, "load_targets", load_t)
    monkeypatch.setattr(
        room_model_history_crud, "latest", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud, "latest", AsyncMock(return_value=None)
    )

    fake = _Session()
    await ac_room_model_timeline.sync_all_room_model_histories(
        cast(AsyncSession, fake),
        ROOM_ID,
        actor="alice",
        timezone=TZ,
        configuration=config,
    )
    assert fake.calls == 2
    assert load_t.await_count == 2
    assert all(
        c.kwargs["configuration"] is config for c in load_t.await_args_list
    )
    assert start_rows[0].model_id == MODEL_A
    assert parse_snapshot(start_rows[0]).version_for(()) == VER_START
    assert stop_rows[0].model_id == MODEL_B
    assert parse_snapshot(stop_rows[0]).version_for(()) == VER_STOP

    both_t = WorkflowTargets(
        config,
        {("hvac_startup", ()): v_start, ("hvac_shutdown_loss", ()): v_stop},
    )
    load_once = AsyncMock(return_value=both_t)
    monkeypatch.setattr(
        ac_room_model_timeline,
        "_room_models_and_publications",
        AsyncMock(return_value=([model_a], set())),
    )
    monkeypatch.setattr(ac_room_model_timeline, "load_targets", load_once)
    monkeypatch.setattr(
        room_model_history_crud,
        "latest",
        AsyncMock(
            return_value=RoomStartupModelHistory(
                room_id=ROOM_ID,
                effective_at=BASE,
                model_id=MODEL_A,
                bindings_json=snapshot_bindings({(): VER_START}),
                updated_by="alice",
            )
        ),
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(
            return_value=RoomShutdownModelHistory(
                room_id=ROOM_ID,
                effective_at=BASE,
                model_id=MODEL_A,
                bindings_json=snapshot_bindings({(): VER_STOP}),
                updated_by="alice",
            )
        ),
    )
    sess = MagicMock(flush=AsyncMock())
    await ac_room_model_timeline.sync_all_room_model_histories(
        cast(AsyncSession, sess), ROOM_ID, actor="alice", timezone=TZ
    )
    assert load_once.await_count == 1
    sess.add.assert_not_called()


async def test_sync_empty_room_save_passthrough_and_stale_flags(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证空房间跳过、保存透传配置与未训练跳过配置查询。Args: monkeypatch。"""
    sess = MagicMock(flush=AsyncMock())
    sess.scalars = AsyncMock(return_value=SimpleNamespace(all=list))
    monkeypatch.setattr(
        room_model_history_crud, "latest", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud, "latest", AsyncMock(return_value=None)
    )
    await ac_room_model_timeline.sync_all_room_model_histories(
        cast(AsyncSession, sess), ROOM_ID, actor="alice", timezone=TZ
    )
    assert sess.scalars.await_count == 1

    config, model = _config(), _model(mode="both")
    monkeypatch.setattr(
        ac_room_model_timeline,
        "_room_models_and_publications",
        AsyncMock(return_value=([model], set())),
    )
    monkeypatch.setattr(
        ac_room_model_timeline, "load_targets", AsyncMock(return_value=None)
    )
    await ac_room_model_timeline.sync_all_room_model_histories(
        cast(AsyncSession, sess), ROOM_ID, actor="alice", timezone=TZ
    )
    monkeypatch.setattr(
        workflow_binding, "list_for_model", AsyncMock(return_value=[])
    )
    await ac_room_model_timeline.sync_all_room_model_histories(
        cast(AsyncSession, sess), ROOM_ID, actor="alice", timezone=None
    )

    sync_mock = AsyncMock()
    monkeypatch.setattr(
        ac_room_model_timeline,
        "save_bindings_with_context",
        AsyncMock(return_value=(model, config, [])),
    )
    monkeypatch.setattr(
        ac_room_model_timeline, "sync_all_room_model_histories", sync_mock
    )
    assert (
        await ac_room_model_timeline.save_bindings_and_record(
            cast(AsyncSession, sess),
            MODEL_A,
            AcWorkflowBindingsIn(bindings=[]),
            timezone=TZ,
            actor="alice",
        )
        == []
    )
    sync_mock.assert_awaited_once_with(
        cast(AsyncSession, sess),
        ROOM_ID,
        actor="alice",
        timezone=TZ,
        configuration=config,
    )

    config_b = _config(("K02",))
    untrained = _model(MODEL_A, trained_at=None)
    trained_a = _model(MODEL_A, room_id=ROOM_ID, trained_at=BASE, config=config)
    trained_b = _model(
        MODEL_B, room_id=ROOM_B, trained_at=BASE, config=config_b
    )
    monkeypatch.setattr(
        ac_model_service, "current_batch_identities", AsyncMock(return_value={})
    )
    load_configs = AsyncMock(return_value={ROOM_B: config_b})
    monkeypatch.setattr(ac_model_query, "load_configurations", load_configs)

    assert await ac_model_query.stale_flags(
        cast(AsyncSession, sess), [untrained], timezone=TZ
    ) == {MODEL_A: False}
    load_configs.assert_not_awaited()
    assert await ac_model_query.stale_flags(
        cast(AsyncSession, sess),
        [trained_a],
        timezone=TZ,
        configurations={ROOM_ID: config},
    ) == {MODEL_A: False}
    load_configs.assert_not_awaited()
    assert await ac_model_query.stale_flags(
        cast(AsyncSession, sess),
        [trained_a, trained_b],
        timezone=TZ,
        configurations={ROOM_ID: config},
    ) == {MODEL_A: False, MODEL_B: False}
    load_configs.assert_awaited_once()
    assert load_configs.await_args is not None
    assert load_configs.await_args.args[1] == [ROOM_B]


async def test_adoption_trainer_and_routes_present_before_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证采用、训练、创建与重训均在提交前装配视图且提交后投递。

    Args: monkeypatch。
    """
    config, model = _config(), _model(mode="both")
    session = cast(
        AsyncSession,
        MagicMock(flush=AsyncMock(), get=AsyncMock(return_value=None)),
    )
    sync_mock, commit_mock = AsyncMock(), AsyncMock()
    monkeypatch.setattr(
        ac_workflow_adoption,
        "load_configuration",
        AsyncMock(return_value=config),
    )
    monkeypatch.setattr(
        ac_workflow_adoption,
        "adopt_version",
        AsyncMock(
            return_value=AcWorkflowBindingIn(
                kind="hvac_startup", model_version_id=VER_START
            )
        ),
    )
    monkeypatch.setattr(
        ac_workflow_adoption, "sync_all_room_model_histories", sync_mock
    )
    monkeypatch.setattr(
        ac_workflow_adoption, "commit_before_receipt", commit_mock
    )
    monkeypatch.setattr(
        ac_workflow_adoption.ac_model_crud,
        "lock",
        AsyncMock(return_value=model),
    )
    no_ver = AcModelCreateIn(
        room_id=ROOM_ID,
        name="m1",
        prediction_mode="startup",
        serving_sets=[["K01"]],
        training_pipeline_id=PIPE_ID,
    )
    assert (
        await ac_workflow_adoption.apply_versions(session, model, no_ver, TZ)
        is None
    )
    with_ver = AcModelCreateIn(
        room_id=ROOM_ID,
        name="m2",
        prediction_mode="startup",
        serving_sets=[["K01"]],
        startup_workflow_version_id=VER_START,
    )
    assert (
        await ac_workflow_adoption.apply_versions(session, model, with_ver, TZ)
        is config
    )
    assert (
        await ac_workflow_adoption.update_version(
            session, MODEL_A, VER_START, TZ, "alice", should_commit=False
        )
        is config
    )
    commit_mock.assert_not_awaited()
    assert (
        await ac_workflow_adoption.update_version(
            session, MODEL_A, VER_START, TZ, "alice"
        )
        is config
    )
    commit_mock.assert_awaited_once_with(session)

    did = uuid.uuid4()
    model.training_dispatch_id = did
    model.workflow_dispatch_id = did
    model.workflow_run_id = uuid.uuid4()
    t_sync = AsyncMock()
    monkeypatch.setattr(
        ac_workflow_training.ac_model_crud,
        "lock",
        AsyncMock(return_value=model),
    )
    monkeypatch.setattr(
        ac_workflow_training,
        "trained_version_id",
        AsyncMock(return_value=VER_START),
    )
    monkeypatch.setattr(
        ac_workflow_training,
        "load_configuration",
        AsyncMock(return_value=config),
    )
    monkeypatch.setattr(ac_workflow_training, "adopt_version", AsyncMock())
    monkeypatch.setattr(
        ac_workflow_training, "sync_all_room_model_histories", t_sync
    )
    monkeypatch.setattr(
        ac_workflow_training.WorkflowTrainer,
        "prepare",
        AsyncMock(return_value=None),
    )
    trainer = ac_workflow_training.WorkflowTrainer(
        _SingleSession(session),
        InMemoryStream(),
        hvac_deps.StreamGroup("s", "g", "c"),
    )
    await trainer.train(TrainMessage(MODEL_A, "", did), TZ)
    t_sync.assert_awaited_once_with(
        session, ROOM_ID, actor="alice", timezone=TZ, configuration=config
    )

    events: list[str] = []
    expected = _out_model()

    async def fake_present(
        _s: AsyncSession,
        _mid: uuid.UUID,
        *,
        timezone: str,
        configuration: RoomConfiguration | None = None,
    ) -> AcModelOut:
        """记录视图装配阶段。Args: _s, _mid, timezone, configuration。"""
        assert timezone == TZ
        events.append("present_cfg" if configuration is config else "present")
        return expected

    async def fake_commit(_s: AsyncSession) -> None:
        """记录提交阶段。Args: _s。"""
        events.append("commit")

    disp = MagicMock()
    disp.after_commit_training.side_effect = lambda _m: events.append(
        "dispatch"
    )
    gate = hvac_deps.WriteGate(
        idempotency=IdempotencyStore(cache=InMemoryCache(), namespace="t"),
        idempotency_key=None,
        caller=_caller(),
        receipt_session=session,
    )
    deps = ac_models.TrainingDeps(session, TZ, disp, gate)
    msg = TrainMessage(MODEL_A, "", uuid.uuid4())
    monkeypatch.setattr(ac_models, "_present", fake_present)
    monkeypatch.setattr(ac_models, "commit_before_receipt", fake_commit)
    monkeypatch.setattr(
        ac_model_service, "create_model", AsyncMock(return_value=(model, msg))
    )
    monkeypatch.setattr(
        ac_workflow_adoption, "apply_versions", AsyncMock(return_value=config)
    )
    assert await ac_models._create(no_ver, deps) == expected
    assert events == ["present_cfg", "commit", "dispatch"]

    events.clear()
    monkeypatch.setattr(
        ac_workflow_adoption, "update_version", AsyncMock(return_value=config)
    )
    assert (
        await ac_models._adopt_version(
            deps, MODEL_A, AcVersionAdoptIn(version_id=VER_START)
        )
        == expected
    )
    assert events == ["present_cfg", "commit"]

    events.clear()
    monkeypatch.setattr(
        ac_model_service,
        "request_retrain",
        AsyncMock(return_value=(model, msg)),
    )
    assert (
        await ac_models._retrain(deps, MODEL_A, AcModelRetrainIn()) == expected
    )
    assert events == ["present", "commit", "dispatch"]

    events.clear()
    monkeypatch.setattr(
        ac_models,
        "commit_before_receipt",
        AsyncMock(side_effect=RuntimeError("boom")),
    )
    with pytest.raises(RuntimeError, match="boom"):
        await ac_models._retrain(deps, MODEL_A, AcModelRetrainIn())
    assert events == ["present"]
