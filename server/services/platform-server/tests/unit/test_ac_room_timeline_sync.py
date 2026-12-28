"""验证解绑预测下发与修改模型配置同步维护房间开机与关机模型时间线。"""

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from platform_server.apps.hvac.api import ac_models
from platform_server.apps.hvac.crud import (
    room_model_history_crud,
    room_shutdown_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcWorkflowBinding,
    AcWorkflowCombinationBinding,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.schemas import AcModelPatchIn
from platform_server.apps.hvac.services import (
    ac_model_service,
    ac_publication_service,
    ac_room_model_timeline,
    ac_room_shutdown_model_timeline,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    parse_snapshot,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import WorkflowTargets
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

ROOM_ID = uuid.UUID("0198f200-0000-7000-8000-000000000001")  # 测试房间 ID
MODEL_A = uuid.UUID("0198f200-0000-7000-8000-000000000010")  # 测试模型 A
MODEL_B = uuid.UUID("0198f200-0000-7000-8000-000000000020")  # 测试模型 B
VER_A = uuid.UUID("0198f200-0000-7000-8000-000000000101")  # 测试版本 A
VER_B = uuid.UUID("0198f200-0000-7000-8000-000000000102")  # 测试版本 B
VER_PAIR = uuid.UUID("0198f200-0000-7000-8000-000000000103")  # 组合版本
BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)  # 固定基准时刻
TZ = "Asia/Shanghai"  # 测试业务时区


def _frozen(version_id: uuid.UUID, target_key: str) -> FrozenRegression:
    """构造测试用冻结回归版本对象。Args: version_id, target_key。"""
    return FrozenRegression(
        id=version_id,
        name="测试模型",
        version=1,
        target_key=target_key,
        columns=("mean_temp",),
        serving={},
        artifact=None,
        pipeline_id=uuid.uuid4(),
        evaluation_mae=1.0,
        evaluation_rmse=1.5,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )


def _model(
    model_id: uuid.UUID,
    *,
    prediction_mode: str,
    updated_at: datetime,
    serving_sets: list[list[str]],
) -> AcModel:
    """构造测试用空调预测模型行。

    Args: model_id, prediction_mode, updated_at, serving_sets。
    """
    row = AcModel(
        id=model_id,
        room_id=ROOM_ID,
        name=f"模型-{model_id.hex[:6]}",
        prediction_mode=cast("Any", prediction_mode),
        serving_sets=serving_sets,
        half_life_days=180.0,
        status="ready",
        created_by="tester",
    )
    row.created_at = BASE
    row.updated_at = updated_at
    row.trained_at = BASE
    return row


def _caller() -> CallerContext:
    """构造带管理权限的调用方上下文。"""
    return CallerContext(
        user_id=uuid.uuid4(),
        username="alice",
        role="admin",
        permissions=frozenset({"ac:manage", "ac:view"}),
    )


async def test_delete_publication_syncs_shutdown_room_model_history(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除预测下发配置时同时刷新房间关机模型时间线至新的生效模型。

    Args: monkeypatch。
    """
    model_a = _model(
        MODEL_A,
        prediction_mode="shutdown",
        updated_at=BASE,
        serving_sets=[],
    )
    model_b = _model(
        MODEL_B,
        prediction_mode="shutdown",
        updated_at=BASE + timedelta(minutes=5),
        serving_sets=[],
    )
    shutdown_history = [
        RoomShutdownModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE,
            model_id=MODEL_A,
            bindings_json=snapshot_bindings({(): VER_A}),
            updated_by="alice",
        )
    ]
    published_ids: set[uuid.UUID] = {MODEL_A}

    class _FakeSession:
        """收集时间线追加记录的轻量异步会话替身。"""

        def add(self, row: object) -> None:
            """追加新生成的关机时间线行。Args: row。"""
            if isinstance(row, RoomShutdownModelHistory):
                shutdown_history.append(row)

        async def flush(self) -> None:
            """模拟刷新数据库缓冲。"""

        async def commit(self) -> None:
            """模拟事务提交。"""

    async def fake_lock(
        _session: AsyncSession, _model_id: uuid.UUID
    ) -> AcModel:
        """返回被锁定的模型 A。Args: _session, _model_id。"""
        return model_a

    async def fake_no_active(
        _session: AsyncSession, _model_id: uuid.UUID
    ) -> None:
        """模拟当前无活跃下发写入。Args: _session, _model_id。"""

    async def fake_delete_pub(
        _session: AsyncSession, model_id: uuid.UUID
    ) -> bool:
        """移除内存发布集合中的模型标记。Args: _session, model_id。"""
        published_ids.discard(model_id)
        return True

    async def fake_room_models(
        _session: AsyncSession, _room_id: uuid.UUID
    ) -> tuple[list[AcModel], set[uuid.UUID]]:
        """返回房间关机模型及当前启用发布集合。Args: _session, _room_id。"""
        return [model_a, model_b], set(published_ids)

    async def fake_list_bindings(
        _session: AsyncSession, model_id: uuid.UUID
    ) -> list[AcWorkflowBinding]:
        """返回模型对应的关机工作流绑定。Args: _session, model_id。"""
        version_id = VER_A if model_id == MODEL_A else VER_B
        return [
            AcWorkflowBinding(
                model_id=model_id,
                kind="hvac_shutdown_loss",
                serial="",
                model_version_id=version_id,
                updated_by="alice",
            )
        ]

    monkeypatch.setattr(ac_publication_service.ac_model_crud, "lock", fake_lock)
    monkeypatch.setattr(
        ac_publication_service.ac_model_service,
        "require_no_active_write",
        fake_no_active,
    )
    monkeypatch.setattr(
        ac_publication_service.ac_model_publication_crud,
        "delete_by_model",
        fake_delete_pub,
    )
    monkeypatch.setattr(
        ac_publication_service,
        "commit_before_receipt",
        AsyncMock(),
    )
    monkeypatch.setattr(
        ac_room_model_timeline,
        "_room_models_and_publications",
        fake_room_models,
    )
    monkeypatch.setattr(workflow_binding, "list_for_model", fake_list_bindings)
    monkeypatch.setattr(
        ac_room_model_timeline,
        "regressions_by_id",
        AsyncMock(
            return_value={
                VER_A: _frozen(VER_A, "loss_minutes"),
                VER_B: _frozen(VER_B, "loss_minutes"),
            }
        ),
    )
    monkeypatch.setattr(
        room_model_history_crud,
        "latest",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(side_effect=lambda *_args: shutdown_history[-1]),
    )

    session = cast("AsyncSession", _FakeSession())
    await ac_publication_service.delete_publication(
        session, MODEL_A, actor="alice"
    )

    assert len(shutdown_history) == 2
    assert shutdown_history[-1].model_id == MODEL_B
    assert parse_snapshot(shutdown_history[-1]).version_for(()) == VER_B


async def test_patch_model_narrowing_serving_sets_syncs_and_drops_stale_combo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证修改服务组合移除精确组合时同步时间线并剔除失效组合绑定。

    Args: monkeypatch。
    """
    model_a = _model(
        MODEL_A,
        prediction_mode="startup",
        updated_at=BASE,
        serving_sets=[["K01"], ["K01", "K02"]],
    )
    startup_history = [
        RoomStartupModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE,
            model_id=MODEL_A,
            bindings_json=snapshot_bindings(
                {(): VER_A, ("K01", "K02"): VER_PAIR}
            ),
            updated_by="alice",
        )
    ]

    class _FakeSession:
        """收集开机时间线快照的异步会话替身。"""

        def add(self, row: object) -> None:
            """追加开机时间线记录。Args: row。"""
            if isinstance(row, RoomStartupModelHistory):
                startup_history.append(row)

        async def flush(self) -> None:
            """模拟刷新数据库缓冲并推进更新时间。"""
            model_a.updated_at = BASE + timedelta(minutes=10)

    async def fake_lock(
        _session: AsyncSession, _model_id: uuid.UUID
    ) -> AcModel:
        """返回被锁定的模型 A。Args: _session, _model_id。"""
        return model_a

    async def fake_serials(
        _session: AsyncSession, _room_id: uuid.UUID
    ) -> frozenset[str]:
        """返回房间可用机组编号。Args: _session, _room_id。"""
        return frozenset({"K01", "K02"})

    async def fake_list_bindings(
        _session: AsyncSession, _model_id: uuid.UUID
    ) -> list[AcWorkflowBinding | AcWorkflowCombinationBinding]:
        """返回房间级与精确组合两条绑定。Args: _session, _model_id。"""
        return [
            AcWorkflowBinding(
                model_id=MODEL_A,
                kind="hvac_startup",
                serial="",
                model_version_id=VER_A,
                updated_by="alice",
            ),
            AcWorkflowCombinationBinding(
                model_id=MODEL_A,
                kind="hvac_startup",
                scope_digest=b"\x01" * 32,
                running_set=("K01", "K02"),
                model_version_id=VER_PAIR,
                updated_by="alice",
            ),
        ]

    monkeypatch.setattr(ac_model_service.ac_model_crud, "lock", fake_lock)
    monkeypatch.setattr(ac_model_service, "_room_serials", fake_serials)
    monkeypatch.setattr(
        ac_room_model_timeline,
        "_room_models_and_publications",
        AsyncMock(return_value=([model_a], set())),
    )
    monkeypatch.setattr(workflow_binding, "list_for_model", fake_list_bindings)
    monkeypatch.setattr(
        ac_room_model_timeline,
        "regressions_by_id",
        AsyncMock(
            return_value={
                VER_A: _frozen(VER_A, "duration_minutes"),
                VER_PAIR: _frozen(VER_PAIR, "duration_minutes"),
            }
        ),
    )
    monkeypatch.setattr(
        room_model_history_crud,
        "latest",
        AsyncMock(side_effect=lambda *_args: startup_history[-1]),
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(return_value=None),
    )

    session = cast("AsyncSession", _FakeSession())
    await ac_model_service.patch_model(
        session, MODEL_A, AcModelPatchIn(serving_sets=[["K01"]])
    )

    assert len(startup_history) == 2
    parsed = parse_snapshot(startup_history[-1])
    assert parsed.bindings == {(): VER_A}
    assert parsed.version_for(("K01", "K02")) == VER_A


async def test_patch_model_advancing_updated_at_flips_active_room_timelines(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新模型描述推进 updated_at 时同步切换房间开机与关机时间线。

    Args: monkeypatch。
    """
    model_a = _model(
        MODEL_A,
        prediction_mode="both",
        updated_at=BASE,
        serving_sets=[["K01"]],
    )
    model_b = _model(
        MODEL_B,
        prediction_mode="both",
        updated_at=BASE + timedelta(minutes=5),
        serving_sets=[["K01"]],
    )
    startup_history = [
        RoomStartupModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE + timedelta(minutes=5),
            model_id=MODEL_B,
            bindings_json=snapshot_bindings({(): VER_B}),
            updated_by="alice",
        )
    ]
    shutdown_history = [
        RoomShutdownModelHistory(
            room_id=ROOM_ID,
            effective_at=BASE + timedelta(minutes=5),
            model_id=MODEL_B,
            bindings_json=snapshot_bindings({(): VER_B}),
            updated_by="alice",
        )
    ]

    class _FakeSession:
        """记录刷新后推进 updated_at 并收集两类时间线的会话替身。"""

        def add(self, row: object) -> None:
            """保存新增时间线行。Args: row。"""
            if isinstance(row, RoomStartupModelHistory):
                startup_history.append(row)
            elif isinstance(row, RoomShutdownModelHistory):
                shutdown_history.append(row)

        async def flush(self) -> None:
            """模拟数据库 onupdate 推进模型 A 的 updated_at。"""
            if model_a.description == "updated":
                model_a.updated_at = BASE + timedelta(minutes=10)

    async def fake_lock(
        _session: AsyncSession, _model_id: uuid.UUID
    ) -> AcModel:
        """返回被锁定的模型 A。Args: _session, _model_id。"""
        return model_a

    async def fake_list_bindings(
        _session: AsyncSession, model_id: uuid.UUID
    ) -> list[AcWorkflowBinding]:
        """返回对应模型的开机与关机绑定。Args: _session, model_id。"""
        version_id = VER_A if model_id == MODEL_A else VER_B
        return [
            AcWorkflowBinding(
                model_id=model_id,
                kind="hvac_startup",
                serial="",
                model_version_id=version_id,
                updated_by="alice",
            ),
            AcWorkflowBinding(
                model_id=model_id,
                kind="hvac_shutdown_loss",
                serial="",
                model_version_id=version_id,
                updated_by="alice",
            ),
        ]

    monkeypatch.setattr(ac_model_service.ac_model_crud, "lock", fake_lock)
    monkeypatch.setattr(
        ac_room_model_timeline,
        "_room_models_and_publications",
        AsyncMock(return_value=([model_a, model_b], set())),
    )
    monkeypatch.setattr(workflow_binding, "list_for_model", fake_list_bindings)
    versions = {
        VER_A: _frozen(VER_A, "duration_minutes"),
        VER_B: _frozen(VER_B, "duration_minutes"),
    }
    monkeypatch.setattr(
        ac_room_model_timeline,
        "regressions_by_id",
        AsyncMock(return_value=versions),
    )
    monkeypatch.setattr(
        room_model_history_crud,
        "latest",
        AsyncMock(side_effect=lambda *_args: startup_history[-1]),
    )
    monkeypatch.setattr(
        room_shutdown_model_history_crud,
        "latest",
        AsyncMock(side_effect=lambda *_args: shutdown_history[-1]),
    )

    session = cast("AsyncSession", _FakeSession())
    await ac_model_service.patch_model(
        session, MODEL_A, AcModelPatchIn(description="updated")
    )

    assert len(startup_history) == 2
    assert startup_history[-1].model_id == MODEL_A
    assert len(shutdown_history) == 2
    assert shutdown_history[-1].model_id == MODEL_A


async def test_patch_ac_model_api_forwards_actor_and_timezone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 PATCH 模型接口向服务传递操作人与业务时区以同步时间线。

    Args: monkeypatch。
    """
    patch_calls: list[dict[str, object]] = []

    async def fake_patch(
        session: AsyncSession,
        model_id: uuid.UUID,
        payload: AcModelPatchIn,
        **kwargs: object,
    ) -> object:
        """记录 patch_model 调用参数。

        Args: session, model_id, payload, kwargs。
        """
        del session, model_id, payload
        patch_calls.append(kwargs)
        return SimpleNamespace(id=MODEL_A)

    async def fake_present(
        _session: AsyncSession, _model_id: uuid.UUID, *, timezone: str
    ) -> object:
        """返回占位展示对象。Args: _session, _model_id, timezone。"""
        del timezone
        return SimpleNamespace(id=MODEL_A)

    monkeypatch.setattr(ac_model_service, "patch_model", fake_patch)
    monkeypatch.setattr(ac_models, "_present", fake_present)

    caller = _caller()
    session = cast("AsyncSession", SimpleNamespace())
    await ac_models.patch_ac_model(
        MODEL_A, AcModelPatchIn(description="hello"), session, TZ, caller
    )

    assert patch_calls == [{"actor": "alice", "timezone": TZ}]


async def test_shutdown_timeline_filters_combo_only_when_startup_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关机时间线在双模式按服务组合过滤组合绑定、仅关机模式保留组合绑定。

    Args: monkeypatch。
    """
    both_model = _model(
        MODEL_A,
        prediction_mode="both",
        updated_at=BASE,
        serving_sets=[["K01"]],
    )
    shutdown_only = _model(
        MODEL_B,
        prediction_mode="shutdown",
        updated_at=BASE,
        serving_sets=[],
    )
    combo = AcWorkflowCombinationBinding(
        model_id=MODEL_A,
        kind="hvac_shutdown_loss",
        scope_digest=b"\x02" * 32,
        running_set=("K01", "K02"),
        model_version_id=VER_PAIR,
        updated_by="alice",
    )
    room_binding = AcWorkflowBinding(
        model_id=MODEL_A,
        kind="hvac_shutdown_loss",
        serial="",
        model_version_id=VER_A,
        updated_by="alice",
    )
    monkeypatch.setattr(
        workflow_binding,
        "list_for_model",
        AsyncMock(return_value=[room_binding, combo]),
    )
    monkeypatch.setattr(
        ac_room_shutdown_model_timeline,
        "regressions_by_id",
        AsyncMock(
            return_value={
                VER_A: _frozen(VER_A, "loss_minutes"),
                VER_PAIR: _frozen(VER_PAIR, "loss_minutes"),
            }
        ),
    )

    session = cast("AsyncSession", SimpleNamespace())
    monkeypatch.setattr(
        ac_room_shutdown_model_timeline,
        "_ordered_shutdown_models",
        AsyncMock(return_value=[both_model]),
    )
    both_id, both_snap = (
        await ac_room_shutdown_model_timeline._current_state_from_bindings(
            session, ROOM_ID
        )
    )
    assert both_id == MODEL_A
    assert both_snap == snapshot_bindings({(): VER_A})

    monkeypatch.setattr(
        ac_room_shutdown_model_timeline,
        "_ordered_shutdown_models",
        AsyncMock(return_value=[shutdown_only]),
    )
    sd_id, sd_snap = (
        await ac_room_shutdown_model_timeline._current_state_from_bindings(
            session, ROOM_ID
        )
    )
    assert sd_id == MODEL_B
    assert sd_snap == snapshot_bindings({(): VER_A, ("K01", "K02"): VER_PAIR})


async def test_resolve_active_shutdown_model_extracts_shutdown_versions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解析生效关机模型时直接提取关机失标绑定并生成快照。

    Args: monkeypatch。
    """
    model_a = _model(
        MODEL_A, prediction_mode="shutdown", updated_at=BASE, serving_sets=[]
    )
    rules = ExtractionRules()
    config = RoomConfiguration((), (), TZ, rules.fingerprint(), rules)
    targets = WorkflowTargets(
        config,
        {
            ("hvac_startup", ()): _frozen(VER_A, "duration_minutes"),
            ("hvac_shutdown_loss", ()): _frozen(VER_B, "loss_minutes"),
        },
    )
    monkeypatch.setattr(
        ac_room_shutdown_model_timeline,
        "_ordered_shutdown_models",
        AsyncMock(return_value=[model_a]),
    )
    monkeypatch.setattr(
        ac_room_shutdown_model_timeline,
        "load_targets",
        AsyncMock(return_value=targets),
    )

    session = cast("AsyncSession", SimpleNamespace())
    active = (
        await ac_room_shutdown_model_timeline.resolve_active_shutdown_model(
            session, ROOM_ID, TZ
        )
    )
    assert active is not None
    assert active.model_id == MODEL_A
    assert active.targets is targets
    assert active.bindings_snapshot == snapshot_bindings({(): VER_B})
