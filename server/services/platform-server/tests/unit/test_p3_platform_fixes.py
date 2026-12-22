"""验证平台服务筛选转义、并发锁、游标校验、公式空值与局部更新契约。"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from decimal import Context, Decimal
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy import Select, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from lib.web import encode_cursor
from platform_server.apps.assets.crud.effect_plugin import (
    PluginQuery,
    _apply_filters,
)
from platform_server.apps.assets.models.effect_plugin import EffectPlugin
from platform_server.apps.collect.crud import point_crud, point_semantic
from platform_server.apps.collect.errors import PointCodeTaken
from platform_server.apps.collect.models import CollectPoint, CollectSource
from platform_server.apps.collect.schemas.point_import import (
    PointImportIn,
    PointImportItemIn,
)
from platform_server.apps.collect.services import (
    audit as collect_audit,
)
from platform_server.apps.collect.services import (
    point_import,
    point_search,
    source_service,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.collect.services.point_search import PointSearch
from platform_server.apps.dashboard.crud import (
    dashboard_crud,
    outline,
    project_crud,
)
from platform_server.apps.dashboard.errors import (
    ProjectNotEmpty,
    ProjectNotFound,
)
from platform_server.apps.dashboard.models import DashboardProject
from platform_server.apps.dashboard.schemas import DashboardCreateIn
from platform_server.apps.dashboard.schemas.transfer import (
    DashboardExportIn,
    DashboardImportIn,
)
from platform_server.apps.dashboard.services import (
    dashboard_service,
    project_service,
    transfer_service,
)
from platform_server.apps.dataset.services import (
    record_read,
    report_formula_math,
)
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    room_crud,
    workshop_crud,
)
from platform_server.apps.hvac.errors import WorkshopNotEmpty
from platform_server.apps.hvac.models import (
    AcModel,
    AcTrainingSchedule,
    Workshop,
)
from platform_server.apps.hvac.services import (
    ac_startup_query,
    ac_workflow_training,
    workshop_service,
)
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)
from platform_server.apps.modeling.crud import pipeline_crud
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingPipeline,
)
from platform_server.apps.modeling.schemas.deployment import (
    ModelDeploymentUpdateIn,
)
from platform_server.apps.modeling.schemas.pipeline import PipelineUpdateIn
from platform_server.apps.modeling.services import (
    deployment_service,
    pipeline_service,
)


def _compile_pg(statement: Select[Any]) -> tuple[str, dict[str, object]]:
    """将查询语句编译为目标方言文本与参数。Args: statement。"""
    compiled = statement.compile(dialect=postgresql.asyncpg.dialect())
    return str(compiled), dict(compiled.params)


def test_effect_plugin_keyword_filter_escapes_like_wildcards() -> None:
    """验证效果插件关键字筛选对通配符和转义符进行转义。"""
    statement = _apply_filters(
        select(EffectPlugin), PluginQuery(keyword=r"fan_flow%50\x")
    )
    sql, params = _compile_pg(statement)
    assert "ESCAPE '\\\\'" in sql
    assert r"%fan\_flow\%50\\x%" in params.values()


async def test_import_points_rejects_concurrently_deleted_skipped_point(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证跳过已存在点位时遇到并发删除会拒绝导入。Args: monkeypatch。"""
    source_id = uuid.uuid4()
    source = CollectSource(
        id=source_id,
        code="src-1",
        name="Source 1",
        protocol="opcua",
        endpoint="opc.tcp://127.0.0.1:4840",
        read_mode="poll",
    )
    existing_point = CollectPoint(
        id=uuid.uuid4(),
        source_id=source_id,
        code="P1",
        name="Existing",
        address="ns=2;s=Existing",
        data_type="float",
    )
    calls = 0

    async def fake_require_source(
        session: AsyncSession,
        target_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> CollectSource:
        """返回测试数据源桩。Args: session, target_id, should_lock。"""
        del session, target_id, should_lock
        return source

    async def fake_list_by_codes(
        session: AsyncSession,
        target_id: uuid.UUID,
        codes: list[str],
        *,
        should_lock: bool = False,
    ) -> list[CollectPoint]:
        """模拟首次查到点位、复查时点位已删除。

        Args: session, target_id, codes, should_lock。
        """
        nonlocal calls
        del session, target_id, codes, should_lock
        calls += 1
        return [existing_point] if calls == 1 else []

    async def fake_release(session: AsyncSession) -> None:
        """模拟释放读事务。Args: session。"""
        del session

    monkeypatch.setattr(source_service, "require_source", fake_require_source)
    monkeypatch.setattr(point_crud, "list_by_codes", fake_list_by_codes)
    monkeypatch.setattr(point_import, "release_read_transaction", fake_release)

    payload = PointImportIn(
        source_id=source_id,
        is_skipping_existing=True,
        items=[
            PointImportItemIn(
                code="P1",
                name="DeletedMeanwhile",
                address="ns=2;s=UnverifiedBadAddress",
            )
        ],
    )
    actor = collect_audit.AuditActor(
        id=uuid.uuid4(), source_ip=None, trace_id="trace-import-1"
    )
    with pytest.raises(PointCodeTaken, match="并发删除"):
        await point_import.import_points(
            cast("AsyncSession", SimpleNamespace()),
            bus=cast("CommandBus", SimpleNamespace()),
            payload=payload,
            actor=actor,
        )


@pytest.mark.parametrize("failure", [None, RuntimeError("ai offline")])
async def test_point_search_uses_keyword_path_with_zero_pending_without_model(
    monkeypatch: pytest.MonkeyPatch, failure: Exception | None
) -> None:
    """验证缺少向量模型时点位检索回退关键字路径。Args: monkeypatch, failure。"""
    captured: list[point_semantic.PointSearchParameters] = []

    async def fake_load_profile(client: object) -> None:
        """按参数返回空画像或抛出异常。Args: client。"""
        del client
        if failure is not None:
            raise failure

    async def fake_search(
        session: AsyncSession,
        parameters: point_semantic.PointSearchParameters,
        *,
        vector_session: AsyncSession | None = None,
    ) -> tuple[list[dict[str, object]], int]:
        """记录检索参数并返回空结果。

        Args: session, parameters, vector_session。
        """
        del session, vector_session
        captured.append(parameters)
        return [], 0

    @asynccontextmanager
    async def open_session() -> AsyncIterator[AsyncSession]:
        """提供假异步会话上下文。"""
        yield cast("AsyncSession", SimpleNamespace())

    monkeypatch.setattr(point_search, "load_profile", fake_load_profile)
    monkeypatch.setattr(point_semantic, "search", fake_search)

    searcher = PointSearch(
        database=cast("Any", SimpleNamespace(session=open_session)),
        ai=cast("Any", object()),
    )
    result = await searcher.search("送风", None, 10)
    assert result.mode == "keyword"
    assert result.pending_count == 0
    assert result.note is not None
    assert captured[0]["signature"] is None


async def test_project_crud_get_locked_emits_update_and_key_share_locks() -> (
    None
):
    """验证项目加锁查询按删除标识选择对应行锁子句。"""
    compiled_sql: list[str] = []

    class _CapturingSession:
        """捕获编译后查询语句的假会话。"""

        async def scalar(self, statement: Select[Any]) -> None:
            """记录语句文本并返回空。Args: statement。"""
            sql, _ = _compile_pg(statement)
            compiled_sql.append(sql)

    session = cast("AsyncSession", _CapturingSession())
    project_id = uuid.uuid4()
    assert (
        await project_crud.get_locked(session, project_id, is_deleting=True)
        is None
    )
    assert (
        await project_crud.get_locked(session, project_id, is_deleting=False)
        is None
    )
    assert "FOR UPDATE" in compiled_sql[0]
    assert "FOR KEY SHARE" in compiled_sql[1]


async def test_delete_project_locks_flushes_and_maps_integrity_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证删除项目加锁、刷盘并映射完整性冲突。Args: monkeypatch, caplog。"""
    project_id = uuid.uuid4()
    project = DashboardProject(id=project_id, name="Demo")
    lock_modes: list[bool] = []

    async def fake_get_locked(
        session: AsyncSession, target_id: uuid.UUID, *, is_deleting: bool
    ) -> DashboardProject | None:
        """记录锁模式并返回测试项目。Args: session, target_id, is_deleting。"""
        del session, target_id
        lock_modes.append(is_deleting)
        return project

    async def fake_count(session: AsyncSession, target_id: uuid.UUID) -> int:
        """模拟项目下暂无大屏。Args: session, target_id。"""
        del session, target_id
        return 0

    async def fake_delete(
        session: AsyncSession, entity: DashboardProject
    ) -> None:
        """模拟删除项目实体。Args: session, entity。"""
        del session, entity

    monkeypatch.setattr(project_crud, "get_locked", fake_get_locked)
    monkeypatch.setattr(dashboard_crud, "count_by_project", fake_count)
    monkeypatch.setattr(project_crud, "delete", fake_delete)

    class _FailingFlushSession:
        """刷盘时抛出外键冲突的假会话。"""

        async def flush(self) -> None:
            """模拟触发完整性错误。"""
            raise IntegrityError("DELETE", {}, Exception("fk_violation"))

    with (
        caplog.at_level(logging.INFO),
        pytest.raises(ProjectNotEmpty, match="还有大屏"),
    ):
        await project_service.delete_project(
            cast("AsyncSession", _FailingFlushSession()),
            project_id=project_id,
        )
    assert lock_modes == [True]
    assert "project_deleted" not in caplog.text

    class _OkFlushSession:
        """刷盘成功的假会话。"""

        async def flush(self) -> None:
            """空操作模拟刷盘成功。"""
            return None  # noqa: RET501

    with caplog.at_level(logging.INFO):
        await project_service.delete_project(
            cast("AsyncSession", _OkFlushSession()), project_id=project_id
        )
    assert "project_deleted" in caplog.text


async def test_create_and_import_dashboard_acquire_key_share_project_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建和导入大屏均获取项目共享键锁。Args: monkeypatch。"""
    observed_locks: list[str | None] = []

    async def fake_require_project(
        session: AsyncSession,
        project_id: uuid.UUID,
        *,
        lock: str | None = None,
    ) -> DashboardProject:
        """记录锁类型并抛出不存在异常。Args: session, project_id, lock。"""
        del session, project_id
        observed_locks.append(lock)
        raise ProjectNotFound("项目不存在")

    monkeypatch.setattr(
        dashboard_service, "require_project", fake_require_project
    )
    monkeypatch.setattr(
        transfer_service, "require_project", fake_require_project
    )

    project_id = uuid.uuid4()
    with pytest.raises(ProjectNotFound, match="项目不存在"):
        await dashboard_service.create_dashboard(
            cast("AsyncSession", SimpleNamespace()),
            payload=DashboardCreateIn(project_id=project_id, name="D1"),
        )
    with pytest.raises(ProjectNotFound, match="项目不存在"):
        await transfer_service.import_dashboard(
            cast("AsyncSession", SimpleNamespace()),
            payload=DashboardImportIn(
                project_id=project_id,
                payload=DashboardExportIn(
                    schema_version=1,
                    name="D1",
                    design_width=1920,
                    design_height=1080,
                ),
            ),
            context=cast("Any", SimpleNamespace()),
        )
    assert observed_locks == ["key_share", "key_share"]


async def test_read_outline_orders_parent_id_nulls_first() -> None:
    """验证大屏大纲查询将空父级节点排在前面。"""
    captured_sql: list[str] = []
    dashboard_id = uuid.uuid4()

    class _Result:
        """返回单行大屏元信息的假结果集。"""

        def mappings(self) -> Any:
            """返回支持行映射的自身对象。"""
            return self

        def all(self) -> list[dict[str, object]]:
            """返回固定的大纲行列表。"""
            return [
                {
                    "row_version": 1,
                    "design_width": 1920,
                    "design_height": 1080,
                    "id": None,
                }
            ]

    class _Session:
        """捕获查询语句并返回假结果的会话。"""

        async def execute(self, statement: Select[Any]) -> _Result:
            """记录语句文本并返回假结果集。Args: statement。"""
            sql, _ = _compile_pg(statement)
            captured_sql.append(sql)
            return _Result()

    result = await outline.read_outline(
        cast("AsyncSession", _Session()), dashboard_id
    )
    assert result.id == dashboard_id
    assert "parent_id ASC NULLS FIRST" in captured_sql[0]


@pytest.mark.parametrize(
    "raw_ts",
    [
        "2026-08-12T00:00:00",
        "0001-01-01T00:00:00+08:00",
        "9999-12-31T23:59:59-08:00",
    ],
    ids=["naive", "min-year-overflow", "max-year-overflow"],
)
def test_cursor_anchors_reject_naive_and_overflow_timestamps(
    raw_ts: str,
) -> None:
    """验证游标锚点拒绝无时区与越界时间戳。Args: raw_ts。"""
    dataset_cursor = encode_cursor({"ts": raw_ts, "row_id": str(uuid.uuid4())})
    with pytest.raises(ValidationFailed, match="游标不可解析"):
        record_read._anchor_of(dataset_cursor)

    startup_cursor = encode_cursor({"before": raw_ts})
    with pytest.raises(ValidationFailed, match="游标不可解析"):
        ac_startup_query._anchor_of(startup_cursor)


def test_cursor_anchors_normalize_offset_timestamps_to_utc() -> None:
    """验证带偏移量的游标时间戳统一归一化为 UTC。"""
    row_id = uuid.uuid4()
    dataset_cursor = encode_cursor(
        {"ts": "2026-08-12T08:30:00+08:00", "row_id": str(row_id)}
    )
    anchor_ts, anchor_row = record_read._anchor_of(dataset_cursor) or (
        None,
        None,
    )
    assert anchor_ts == datetime(2026, 8, 12, 0, 30, tzinfo=UTC)
    assert anchor_row == row_id

    startup_cursor = encode_cursor({"before": "2026-08-12T08:30:00+08:00"})
    assert ac_startup_query._anchor_of(startup_cursor) == datetime(
        2026, 8, 12, 0, 30, tzinfo=UTC
    )


def test_report_formula_round_propagates_null_digits_as_none() -> None:
    """验证报表公式舍入函数在位数为空时返回空值。"""
    context = Context()
    assert report_formula_math._round(context, [Decimal("12.345"), None]) is (
        None
    )
    assert report_formula_math._round(context, [Decimal("12.345")]) == Decimal(
        "12"
    )
    assert report_formula_math._round(
        context, [Decimal("12.345"), Decimal("2")]
    ) == Decimal("12.35")


async def test_delete_workshop_flushes_and_maps_integrity_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证删除车间刷盘并映射外键冲突异常。Args: monkeypatch, caplog。"""
    workshop_id = uuid.uuid4()
    workshop = Workshop(id=workshop_id, name="W1")

    async def fake_get(
        session: AsyncSession, entity_id: uuid.UUID
    ) -> Workshop | None:
        """返回测试车间实体。Args: session, entity_id。"""
        del session, entity_id
        return workshop

    async def fake_count(session: AsyncSession, target_id: uuid.UUID) -> int:
        """模拟车间下暂无房间。Args: session, target_id。"""
        del session, target_id
        return 0

    async def fake_delete(session: AsyncSession, entity: Workshop) -> None:
        """模拟删除车间实体。Args: session, entity。"""
        del session, entity

    monkeypatch.setattr(workshop_crud, "get", fake_get)
    monkeypatch.setattr(room_crud, "count_by_workshop", fake_count)
    monkeypatch.setattr(workshop_crud, "delete", fake_delete)

    class _FailingFlushSession:
        """刷盘时抛出外键冲突的假会话。"""

        async def flush(self) -> None:
            """模拟触发完整性错误。"""
            raise IntegrityError("DELETE", {}, Exception("fk_room_workshop"))

    with (
        caplog.at_level(logging.INFO),
        pytest.raises(WorkshopNotEmpty, match="还有房间"),
    ):
        await workshop_service.delete_workshop(
            cast("AsyncSession", _FailingFlushSession()),
            workshop_id=workshop_id,
        )
    assert "workshop_deleted" not in caplog.text

    class _OkFlushSession:
        """刷盘成功的假会话。"""

        async def flush(self) -> None:
            """空操作模拟刷盘成功。"""
            return None  # noqa: RET501

    with caplog.at_level(logging.INFO):
        await workshop_service.delete_workshop(
            cast("AsyncSession", _OkFlushSession()), workshop_id=workshop_id
        )
    assert "workshop_deleted" in caplog.text


async def test_scheduled_retrain_retained_branch_clears_stale_model_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证定时重训保留旧模型分支清空历史错误。Args: monkeypatch。"""
    model_id = uuid.uuid4()
    dispatch_id = uuid.uuid4()
    run_id = uuid.uuid4()
    version_id = uuid.uuid4()
    model = AcModel(
        id=model_id,
        room_id=uuid.uuid4(),
        status="failed",
        error="earlier manual retrain failure",
        trained_at=datetime(2026, 8, 1, 0, 0, tzinfo=UTC),
        training_dispatch_id=dispatch_id,
        workflow_dispatch_id=dispatch_id,
        workflow_run_id=run_id,
    )
    schedule = AcTrainingSchedule(
        model_id=model_id,
        last_dispatch_id=dispatch_id,
        last_status="running",
    )

    class _Session:
        """提供预设调度查询结果的假会话。"""

        async def get(
            self, entity_type: object, primary_key: object
        ) -> AcTrainingSchedule | None:
            """返回预设调度实体。Args: entity_type, primary_key。"""
            del entity_type, primary_key
            return schedule

    @asynccontextmanager
    async def open_session() -> AsyncIterator[AsyncSession]:
        """提供假异步会话上下文。"""
        yield cast("AsyncSession", _Session())

    async def fake_prepare(
        self: WorkflowTrainer, message: TrainMessage
    ) -> uuid.UUID | None:
        """模拟无需执行新训练准备步骤。Args: self, message。"""
        del self, message
        return None

    async def fake_lock(
        session: AsyncSession, target_id: uuid.UUID
    ) -> AcModel | None:
        """返回测试模型实体。Args: session, target_id。"""
        del session, target_id
        return model

    async def fake_trained_version(
        session: AsyncSession, target_run: uuid.UUID
    ) -> uuid.UUID | None:
        """返回预设版本标识。Args: session, target_run。"""
        del session, target_run
        return version_id

    monkeypatch.setattr(WorkflowTrainer, "prepare", fake_prepare)
    monkeypatch.setattr(ac_model_crud, "lock", fake_lock)
    monkeypatch.setattr(
        ac_workflow_training, "trained_version_id", fake_trained_version
    )
    trainer = WorkflowTrainer(
        database=cast("Any", SimpleNamespace(session=open_session)),
        stream=cast("Any", SimpleNamespace()),
        target=cast("Any", SimpleNamespace()),
    )
    await trainer.train(
        TrainMessage(
            model_id=model_id,
            dispatch_id=dispatch_id,
            traceparent="00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        ),
        timezone="Asia/Shanghai",
    )
    assert schedule.last_status == "retained"
    assert model.status == "ready"
    assert model.error is None


async def test_modeling_deployment_and_pipeline_patch_clear_description(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证部署与流水线局部更新支持保留和清空描述。Args: monkeypatch。"""
    deployment = ModelingDeployment(
        id=uuid.uuid4(),
        model_version_id=uuid.uuid4(),
        code="dep-1",
        name="Dep 1",
        description="old deployment note",
    )
    deployment_service._apply_patch(
        deployment, ModelDeploymentUpdateIn.model_validate({})
    )
    assert deployment.description == "old deployment note"
    deployment_service._apply_patch(
        deployment,
        ModelDeploymentUpdateIn.model_validate({"description": None}),
    )
    assert deployment.description is None

    now = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)
    pipeline_id = uuid.uuid4()
    pipeline = ModelingPipeline(
        id=pipeline_id,
        code="pipe-1",
        name="Pipe 1",
        description="old pipeline note",
        graph_json={"nodes": [], "edges": []},
        source_table_codes=[],
        created_at=now,
        updated_at=now,
    )

    async def fake_lock(
        session: AsyncSession, target_id: uuid.UUID
    ) -> ModelingPipeline | None:
        """返回测试流水线实体。Args: session, target_id。"""
        del session, target_id
        return pipeline

    async def fake_instance_get(
        session: AsyncSession, target_id: uuid.UUID
    ) -> None:
        """模拟无活跃实例返回空。Args: session, target_id。"""
        del session, target_id

    monkeypatch.setattr(pipeline_crud, "lock", fake_lock)
    monkeypatch.setattr(pipeline_service.instances, "get", fake_instance_get)

    class _FlushSession:
        """刷盘成功的假会话。"""

        async def flush(self) -> None:
            """空操作模拟刷盘成功。"""
            return None  # noqa: RET501

    session = cast("AsyncSession", _FlushSession())
    kept = await pipeline_service.update_pipeline(
        session,
        pipeline_id=pipeline_id,
        payload=PipelineUpdateIn.model_validate({}),
    )
    assert kept.description == "old pipeline note"
    cleared = await pipeline_service.update_pipeline(
        session,
        pipeline_id=pipeline_id,
        payload=PipelineUpdateIn.model_validate({"description": None}),
    )
    assert cleared.description is None
