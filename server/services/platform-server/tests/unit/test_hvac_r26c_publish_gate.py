"""验证 R26c（F-151）无会话发布门控、单事务预载与工作流目标复用契约。"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock, MagicMock, create_autospec

import pytest
from fastapi.routing import APIRoute
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors import Conflict, DependencyUnavailable
from lib.idempotency import RESULT_TTL_S, IdempotencyStore
from lib.testing import InMemoryCache
from platform_server.apps.hvac import deps as hvac_deps
from platform_server.apps.hvac.api import ac_models, ac_publications
from platform_server.apps.hvac.catalog import AC_MANAGE
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    ac_model_publication_crud,
    ac_model_set_binding_crud,
)
from platform_server.apps.hvac.errors import (
    ModelConfigInvalid,
    ModelNameTaken,
    ModelNotFound,
    ModelNotReady,
    PublicationBindingInvalid,
    PublicationNotFound,
)
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    feature_names,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcModelSetBinding,
    AcWorkflowBinding,
    Room,
    Workshop,
)
from platform_server.apps.hvac.publications import (
    ALL_STOPPED_SET,
    NO_PREDICTION,
    NO_PREDICTION_PREFIX,
    PUBLISH_STATUS_DEGRADED,
    PUBLISH_STATUS_OK,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.schemas import (
    AcModelCreateIn,
    AcModelPatchIn,
    LiveReadingsOut,
    LiveReadingValuesOut,
    LiveUnitReadingOut,
    PublicationPutIn,
    PublishOut,
    RecommendIn,
    SetBindingIn,
)
from platform_server.apps.hvac.schemas.ac_workflow_binding import WorkflowKind
from platform_server.apps.hvac.services import (
    ac_model_predictor,
    ac_model_query,
    ac_model_service,
    ac_publication_service,
    ac_publish_service,
    ac_room_model_timeline,
    ac_shutdown_loss,
    ac_workflow,
)
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_publication_service import (
    PublicationView,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from platform_server.container import Container
from platform_server.deps import REQUIRED_CODES_ATTR, get_session
from platform_server.opcua import ResolvedNode
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

BASE = datetime(2026, 7, 1, 8, 0, tzinfo=UTC)  # 固定测试时间基准
TZ = "Asia/Shanghai"  # 测试业务时区
ROOM_ID = uuid.UUID("0199a000-0000-7000-8000-000000000001")  # 测试房间标识
MODEL_A = uuid.UUID("0199a000-0000-7000-8000-000000000011")  # 测试模型标识
VER_START = uuid.UUID("0199a000-0000-7000-8000-000000000101")  # 开机版本
VER_STOP = uuid.UUID("0199a000-0000-7000-8000-000000000102")  # 关机版本
PIPE_ID = uuid.UUID("0199a000-0000-7000-8000-000000000201")  # 工作流标识
INSTANCE_ID = uuid.UUID("0199a000-0000-7000-8000-000000000301")  # 实例标识


class _CountingSessions:
    """统计短事务打开次数并跟踪并发活跃数。"""

    def __init__(self, session: AsyncSession) -> None:
        """初始化计数会话容器。Args: session。"""
        self._session = session
        self.opened = 0
        self.active = 0

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """开启短事务上下文并更新计数。"""
        self.opened += 1
        self.active += 1
        try:
            yield self._session
        finally:
            self.active -= 1


def _config() -> RoomConfiguration:
    """构造测试房间配置。"""
    bands = {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal("26.00"))}
    rules = ExtractionRules()
    return RoomConfiguration(
        (BoundUnit(RoomUnit("K01", bands), "KT_K01"),),
        ("K01",),
        TZ,
        rules.fingerprint(),
        rules,
    )


def _model(mode: str = "both") -> AcModel:
    """构造测试空调预测模型行。Args: mode。"""
    row = AcModel(
        id=MODEL_A,
        room_id=ROOM_ID,
        name="早班模型",
        prediction_mode=cast("ac_model_service.PredictionMode", mode),
        serving_sets=[["K01"]],
        half_life_days=180.0,
        status="ready",
        trained_at=BASE,
        created_by="alice",
    )
    row.created_at = BASE
    row.updated_at = BASE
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


def _live() -> LiveReadingsOut:
    """构造完整同步的实时房间工况读数。"""
    return LiveReadingsOut(
        as_of=BASE,
        prediction_at=BASE,
        idle_minutes=0,
        lookback_minutes=15,
        units=[
            LiveUnitReadingOut(
                serial="K01",
                sampled_at=BASE - timedelta(minutes=1),
                is_running=True,
                readings=LiveReadingValuesOut(
                    workshop_temp_avg=24.0,
                    workshop_humidity_avg=55.0,
                    fresh_air_temp=29.0,
                    fresh_air_humidity=60.0,
                    chilled_water_supply_temp=7.0,
                ),
            )
        ],
    )


def _pub_view(
    *, claim_until: datetime | None = None, has_shutdown: bool = True
) -> tuple[AcModelPublication, PublicationView]:
    """构造完整绑定的发布行与发布视图。Args: claim_until, has_shutdown。"""
    pub = AcModelPublication(
        model_id=MODEL_A,
        opcua_instance_id=INSTANCE_ID,
        recommendation_node_id=uuid.uuid4(),
        recommendation_identifier="N-reg",
        is_enabled=True,
        writing_until=claim_until,
    )
    set_row = AcModelSetBinding(
        model_id=MODEL_A,
        opcua_instance_id=INSTANCE_ID,
        set_key="K01",
        node_id=uuid.uuid4(),
        identifier="N-k01",
    )
    loss_row = (
        AcModelSetBinding(
            model_id=MODEL_A,
            opcua_instance_id=INSTANCE_ID,
            set_key=ALL_STOPPED_SET,
            node_id=uuid.uuid4(),
            identifier="N-loss",
        )
        if has_shutdown
        else None
    )
    return pub, PublicationView(pub, [set_row], ("K01",), ROOM_ID, loss_row)


def test_publish_gate_sessionless_and_manage_gate_unchanged() -> None:
    """验证发布门控无请求会话且保留全窗口，管理门控维持原会话。"""
    store = IdempotencyStore(cache=InMemoryCache(), namespace="hvac-test")
    container = cast(Container, SimpleNamespace(idempotency=store))
    caller = CallerContext(
        uuid.uuid4(), "alice", "admin", frozenset({AC_MANAGE})
    )
    fake_session = cast(AsyncSession, MagicMock())
    pub_gate = hvac_deps.get_publish_gate(container, caller, "pub-1")
    mgr_gate = hvac_deps.get_manage_gate(
        container, caller, "mgr-1", fake_session
    )
    assert pub_gate.receipt_session is None
    assert pub_gate.idempotency.should_reserve_full_window is True
    assert mgr_gate.receipt_session is fake_session
    assert mgr_gate.idempotency.should_reserve_full_window is False

    route = next(
        item
        for item in ac_publications.router.routes
        if isinstance(item, APIRoute)
        and item.path.endswith("/publication:publish")
    )
    calls: set[object] = set()
    codes: set[str] = set()
    pending = list(route.dependant.dependencies)
    while pending:
        dep = pending.pop()
        calls.add(dep.call)
        declared = getattr(dep.call, REQUIRED_CODES_ATTR, None)
        if declared is not None:
            codes |= set(declared)
        pending.extend(dep.dependencies)
    assert get_session not in calls
    assert hvac_deps.get_publish_gate in calls
    assert codes == {AC_MANAGE}


async def test_publish_once_single_tx_reuses_targets_and_degrades_unbound(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布单事务预载配置与目标、兼容无绑定降级且不显式提交。

    Args: monkeypatch。
    """
    config, model = _config(), _model("both")
    v_start = _ver(VER_START, "hvac_startup", config)
    v_stop = _ver(VER_STOP, "hvac_shutdown_loss", config)
    targets = WorkflowTargets(
        config,
        {("hvac_startup", ()): v_start, ("hvac_shutdown_loss", ()): v_stop},
    )
    claim_until = BASE + timedelta(seconds=60)
    pub, view = _pub_view(claim_until=claim_until)
    session = MagicMock(
        commit=AsyncMock(side_effect=AssertionError("不应显式 commit"))
    )
    sessions = _CountingSessions(cast(AsyncSession, session))
    active_seen: list[int] = []

    monkeypatch.setattr(
        ac_model_service, "get_model", AsyncMock(return_value=model)
    )
    monkeypatch.setattr(
        ac_publication_service, "get_view", AsyncMock(return_value=view)
    )
    load_config = AsyncMock(return_value=config)
    load_t = AsyncMock(return_value=targets)
    monkeypatch.setattr(ac_publish_service, "load_configuration", load_config)
    monkeypatch.setattr(ac_publish_service, "load_targets", load_t)
    monkeypatch.setattr(
        ac_shutdown_loss,
        "load_targets",
        AsyncMock(side_effect=AssertionError("不应重查目标")),
    )
    monkeypatch.setattr(
        ac_publish_service.ac_model_crud, "lock", AsyncMock(return_value=model)
    )
    monkeypatch.setattr(
        ac_publish_service.ac_model_publication_crud,
        "claim_write",
        AsyncMock(return_value=claim_until),
    )
    monkeypatch.setattr(
        ac_publish_service.ac_model_publication_crud,
        "find",
        AsyncMock(return_value=pub),
    )

    async def fake_fetch(_r: AcSourceReader, units: object) -> LiveReadingsOut:
        """断言外库读不在事务内。Args: _r, units。"""
        assert units == config.units
        active_seen.append(sessions.active)
        return _live()

    monkeypatch.setattr(ac_publish_service, "fetch_live", fake_fetch)
    inference = create_autospec(WorkflowInference, instance=True)
    inference.reader = None
    inference.estimate.side_effect = [12.5, 45.0]
    reader = AcSourceReader(source=FakeAcSource(), timezone=TZ)

    ok_out = await ac_publish_service.publish_once(
        sessions,
        reader,
        FakeNodeWriter(),
        model_id=MODEL_A,
        inference=inference,
    )
    assert ok_out.status == PUBLISH_STATUS_OK
    assert ok_out.written_count == 3
    assert active_seen == [0]
    assert sessions.opened == 3
    load_config.assert_awaited_once()
    load_t.assert_awaited_once_with(
        cast(AsyncSession, session),
        MODEL_A,
        TZ,
        model=model,
        configuration=config,
    )
    session.commit.assert_not_awaited()
    assert pub.writing_until is None
    assert pub.last_status == PUBLISH_STATUS_OK

    pub.writing_until = claim_until
    sessions_unbound = _CountingSessions(cast(AsyncSession, session))
    monkeypatch.setattr(
        ac_publish_service, "load_targets", AsyncMock(return_value=None)
    )
    no_predict = AsyncMock(side_effect=AssertionError("无目标不应调 predict"))
    monkeypatch.setattr(ac_shutdown_loss, "predict_live", no_predict)
    deg_out = await ac_publish_service.publish_once(
        sessions_unbound, reader, FakeNodeWriter(), model_id=MODEL_A
    )
    assert deg_out.status == PUBLISH_STATUS_DEGRADED
    assert deg_out.written_count == 3
    no_predict.assert_not_awaited()
    by_key = {item.set_key: item.value for item in deg_out.items}
    assert str(by_key[None]).startswith(NO_PREDICTION_PREFIX)
    assert by_key["K01"] == NO_PREDICTION
    assert by_key[ALL_STOPPED_SET] == NO_PREDICTION


async def test_predictor_shutdown_loss_and_get_view_compat(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证推荐守卫、预加载目标复用与 get_view 传参兼容。Args: monkeypatch。"""
    config = _config()
    with pytest.raises(ModelConfigInvalid):
        await ac_model_predictor.recommend_with_targets(
            WorkflowTargets(config, {}),
            [["K01"]],
            "shutdown",
            RecommendIn(readings={}),
            timezone=TZ,
            inference=None,
        )
    with pytest.raises(ModelNotReady):
        await ac_model_predictor.recommend_with_targets(
            None,
            [["K01"]],
            "startup",
            RecommendIn(readings={}),
            timezone=TZ,
            inference=None,
        )

    model = _model("startup")
    v_start = _ver(VER_START, "hvac_startup", config)
    v_stop = _ver(VER_STOP, "hvac_shutdown_loss", config)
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
        ac_workflow.ac_model_crud, "get", AsyncMock(return_value=model)
    )
    monkeypatch.setattr(
        ac_workflow, "load_configuration", AsyncMock(return_value=config)
    )
    monkeypatch.setattr(
        ac_workflow,
        "regressions_by_id",
        AsyncMock(return_value={VER_START: v_start}),
    )
    session = cast(AsyncSession, MagicMock())
    targets = await ac_workflow.load_targets(session, MODEL_A, TZ)
    assert targets is not None

    monkeypatch.setattr(
        ac_model_service, "get_model", AsyncMock(return_value=model)
    )
    load_t = AsyncMock(return_value=targets)
    monkeypatch.setattr(ac_model_predictor, "load_targets", load_t)
    inf = create_autospec(WorkflowInference, instance=True)
    inf.reader = None
    inf.estimate.return_value = 14.0
    sessions = _CountingSessions(session)
    rec = await ac_model_predictor.recommend_with_workflow(
        sessions,
        MODEL_A,
        RecommendIn(readings={}, at=BASE),
        timezone=TZ,
        inference=inf,
    )
    load_t.assert_awaited_once_with(session, MODEL_A, TZ, model=model)
    assert rec.entries[0].p50 == 14.0
    assert rec.entries[0].is_recommended

    monkeypatch.setattr(
        ac_shutdown_loss,
        "load_targets",
        AsyncMock(side_effect=AssertionError("不应重查目标")),
    )
    zero_sessions = _CountingSessions(session)
    reader = AcSourceReader(source=FakeAcSource(), timezone=TZ)
    inf.estimate.return_value = 9.0
    loss_val = await ac_shutdown_loss.predict_live(
        zero_sessions,
        MODEL_A,
        _live(),
        reader=reader,
        inference=inf,
        targets=WorkflowTargets(config, {("hvac_shutdown_loss", ()): v_stop}),
    )
    assert loss_val == 9.0
    assert zero_sessions.opened == 0

    pub = AcModelPublication(
        model_id=MODEL_A, opcua_instance_id=INSTANCE_ID, is_enabled=False
    )
    no_get = AsyncMock(side_effect=AssertionError("不应重查模型"))
    monkeypatch.setattr(ac_model_service, "get_model", no_get)
    monkeypatch.setattr(
        ac_model_publication_crud, "find", AsyncMock(return_value=pub)
    )
    monkeypatch.setattr(
        ac_model_set_binding_crud, "list_of_model", AsyncMock(return_value=[])
    )
    got_view = await ac_publication_service.get_view(
        session, MODEL_A, model=model
    )
    assert got_view.room_id == ROOM_ID
    no_get.assert_not_awaited()

    monkeypatch.setattr(
        ac_publish_service,
        "fetch_live",
        AsyncMock(side_effect=DependencyUnavailable("外库离线")),
    )
    _, bound_view = _pub_view(has_shutdown=False)
    plan = await ac_publish_service._plan(
        zero_sessions,
        reader,
        context=ac_publish_service._PublishContext(
            bound_view, (("K01",),), "startup", config, None
        ),
        inference=None,
    )
    assert str(plan[0].value).startswith(NO_PREDICTION_PREFIX)
    assert plan[1].value == NO_PREDICTION

    unbound = PublicationView(pub, [], ("K01",), ROOM_ID)
    monkeypatch.setattr(
        ac_model_service, "get_model", AsyncMock(return_value=model)
    )
    monkeypatch.setattr(
        ac_publication_service, "get_view", AsyncMock(return_value=unbound)
    )
    with pytest.raises(PublicationBindingInvalid):
        await ac_publish_service.publish_once(
            zero_sessions, reader, FakeNodeWriter(), model_id=MODEL_A
        )


def _resolved(node_id: uuid.UUID, name: str, dtype: str) -> ResolvedNode:
    """构造可写已存在的解析节点。Args: node_id, name, dtype。"""
    return ResolvedNode(
        id=node_id,
        identifier=name,
        data_type=dtype,
        is_writable=True,
        is_found=True,
    )


async def test_retrain_direct_publication_save_and_drop_get_by_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证直接重训提交、发布内存视图组装与免重名预检。Args: monkeypatch。"""
    config = _config()
    model = _model("both")
    model.serving_sets = [["K02"], ["K01"]]
    model.training_pipeline_id = PIPE_ID
    session = MagicMock(flush=AsyncMock(), add=MagicMock())
    commit_mock = AsyncMock()
    monkeypatch.setattr(
        ac_model_service.ac_model_crud, "lock", AsyncMock(return_value=model)
    )
    monkeypatch.setattr(
        ac_model_service, "_validate_pipeline", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(
        ac_model_service,
        "stage_training",
        MagicMock(return_value=TrainMessage(MODEL_A, "", uuid.uuid4())),
    )
    monkeypatch.setattr(ac_model_service, "commit_before_receipt", commit_mock)
    await ac_model_service.request_retrain(cast(AsyncSession, session), MODEL_A)
    commit_mock.assert_awaited_once()
    commit_mock.reset_mock()
    model.status = "ready"
    await ac_model_service.request_retrain(
        cast(AsyncSession, session), MODEL_A, should_commit=False
    )
    commit_mock.assert_not_awaited()

    room = Room(id=ROOM_ID, workshop_id=uuid.uuid4(), name="一号房")
    ws = Workshop(id=room.workshop_id, name="一车间")
    monkeypatch.setattr(
        ac_model_service,
        "get_with_refs",
        AsyncMock(return_value=(model, room, ws)),
    )
    stale_mock = AsyncMock(return_value={MODEL_A: False})
    monkeypatch.setattr(ac_model_query, "stale_flags", stale_mock)
    assert (
        await ac_models._present(
            cast(AsyncSession, session),
            MODEL_A,
            timezone=TZ,
            configuration=config,
        )
    ).id == MODEL_A
    assert stale_mock.await_args is not None
    assert stale_mock.await_args.kwargs["configurations"] == {ROOM_ID: config}

    reg, k1, k2, loss = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    found = {
        reg: _resolved(reg, "N-r", "string"),
        k1: _resolved(k1, "N-1", "double"),
        k2: _resolved(k2, "N-2", "double"),
        loss: _resolved(loss, "N-l", "double"),
    }
    pub = AcModelPublication(
        model_id=MODEL_A,
        opcua_instance_id=INSTANCE_ID,
        last_published_at=BASE,
        last_status=PUBLISH_STATUS_OK,
        last_error=None,
    )
    order: list[str] = []
    monkeypatch.setattr(
        ac_model_service, "require_no_active_write", AsyncMock()
    )
    monkeypatch.setattr(ac_model_set_binding_crud, "expire_claims", AsyncMock())
    monkeypatch.setattr(ac_model_set_binding_crud, "clear", AsyncMock())
    monkeypatch.setattr(ac_model_set_binding_crud, "add_all", AsyncMock())
    monkeypatch.setattr(
        ac_model_publication_crud, "find", AsyncMock(return_value=pub)
    )
    monkeypatch.setattr(
        ac_room_model_timeline,
        "sync_all_room_model_histories",
        AsyncMock(side_effect=lambda *_a, **_k: order.append("sync")),
    )
    monkeypatch.setattr(
        ac_publication_service,
        "commit_before_receipt",
        AsyncMock(side_effect=lambda *_a: order.append("commit")),
    )
    no_get_view = AsyncMock(side_effect=AssertionError("不应提交后重查视图"))
    monkeypatch.setattr(ac_publication_service, "get_view", no_get_view)
    view = await ac_publication_service._save(
        cast(AsyncSession, session),
        model=model,
        payload=PublicationPutIn(
            opcua_instance_id=INSTANCE_ID,
            recommendation_node_id=reg,
            shutdown_loss_node_id=loss,
            set_bindings=[
                SetBindingIn(set_key="K02", node_id=k2),
                SetBindingIn(set_key="K01", node_id=k1),
            ],
            is_enabled=True,
        ),
        found=found,
        actor="alice",
        timezone=TZ,
    )
    assert order == ["sync", "commit"]
    no_get_view.assert_not_awaited()
    assert [b.set_key for b in view.bindings] == ["K01", "K02"]
    assert view.shutdown_binding is not None
    assert view.shutdown_binding.node_id == loss
    assert view.publication.last_status == PUBLISH_STATUS_OK
    assert view.is_fully_bound

    precheck = AsyncMock(side_effect=AssertionError("不应调用 get_by_name"))
    monkeypatch.setattr(ac_model_crud, "get_by_name", precheck)
    monkeypatch.setattr(ac_model_service, "require_room", AsyncMock())
    monkeypatch.setattr(
        ac_model_service,
        "_room_serials",
        AsyncMock(return_value=frozenset({"K01", "K02"})),
    )
    dup = IntegrityError(
        "INSERT", {}, Exception("uq_hvac_ac_models_room_id_name")
    )
    session.flush = AsyncMock(side_effect=dup)
    with pytest.raises(ModelNameTaken):
        await ac_model_service.create_model(
            cast(AsyncSession, session),
            AcModelCreateIn(
                room_id=ROOM_ID,
                name="重名",
                prediction_mode="shutdown",
                serving_sets=[],
                shutdown_workflow_version_id=VER_STOP,
            ),
            created_by="alice",
        )
    precheck.assert_not_awaited()

    resum = AsyncMock()
    monkeypatch.setattr(ac_model_service, "_resummarize", resum)
    with pytest.raises(ModelNameTaken):
        await ac_model_service.patch_model(
            cast(AsyncSession, session),
            MODEL_A,
            AcModelPatchIn(name="冲突", serving_sets=[["K02"]]),
        )
    resum.assert_not_awaited()

    session.flush = AsyncMock()
    model.name = "原名"
    await ac_model_service.patch_model(
        cast(AsyncSession, session), MODEL_A, AcModelPatchIn(name="新名")
    )
    assert session.flush.await_count == 1


@pytest.mark.parametrize(
    "error",
    [
        ModelNotFound("模型不存在"),
        PublicationNotFound("未配置发布"),
        PublicationBindingInvalid("点位未绑全"),
    ],
    ids=["model-not-found", "publication-not-found", "binding-invalid"],
)
async def test_publish_gate_releases_claim_on_pre_execution_rejection(
    error: Exception,
) -> None:
    """验证发布前置 404/422 拒绝释放幂等占位，允许同键重试成功。Args: error。"""
    cache = InMemoryCache()
    store = IdempotencyStore(cache=cache, namespace="hvac-test")
    container = cast(Container, SimpleNamespace(idempotency=store))
    caller = CallerContext(
        uuid.uuid4(), "alice", "admin", frozenset({AC_MANAGE})
    )
    gate = hvac_deps.get_publish_gate(container, caller, "pub-retry-key")
    endpoint = f"hvac_ac_model_publish.{MODEL_A}"
    expected = PublishOut(
        model_id=MODEL_A,
        status=PUBLISH_STATUS_OK,
        published_at=BASE,
        written_count=1,
        items=[],
        error=None,
    )
    action = AsyncMock(side_effect=[error, expected])

    with pytest.raises(type(error)):
        await gate.run_once(endpoint=endpoint, model=PublishOut, action=action)
    assert cache.store == {}
    assert cache.ttl_s == {}

    retried = await gate.run_once(
        endpoint=endpoint, model=PublishOut, action=action
    )
    replayed = await gate.run_once(
        endpoint=endpoint, model=PublishOut, action=action
    )
    assert retried == expected
    assert replayed == expected
    assert action.await_count == 2


@pytest.mark.parametrize(
    "error",
    [TimeoutError("发布超时"), RuntimeError("写入中断")],
    ids=["timeout", "runtime-error"],
)
async def test_publish_gate_retains_claim_on_unconfirmed_failure(
    error: Exception,
) -> None:
    """验证未确认执行异常按结果窗口保留占位并拦截同键重放。Args: error。"""
    cache = InMemoryCache()
    store = IdempotencyStore(cache=cache, namespace="hvac-test")
    container = cast(Container, SimpleNamespace(idempotency=store))
    caller = CallerContext(
        uuid.uuid4(), "alice", "admin", frozenset({AC_MANAGE})
    )
    gate = hvac_deps.get_publish_gate(container, caller, "pub-hold-key")
    endpoint = f"hvac_ac_model_publish.{MODEL_A}"
    action = AsyncMock(side_effect=error)

    with pytest.raises(type(error)):
        await gate.run_once(endpoint=endpoint, model=PublishOut, action=action)
    assert list(cache.ttl_s.values()) == [RESULT_TTL_S]

    with pytest.raises(Conflict, match="结果未确认"):
        await gate.run_once(endpoint=endpoint, model=PublishOut, action=action)
    assert action.await_count == 1
