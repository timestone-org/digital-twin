"""验证建模部署删除的待发布拦截与审计，以及工作流删除产物清理入队契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import (
    CheckConstraint,
    DefaultClause,
    MetaData,
    Table,
    event,
    select,
    text,
)
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.auth import CallerContext
from platform_server.apps.modeling.api.modeling_deployments import deployments
from platform_server.apps.modeling.deps import get_publish_context
from platform_server.apps.modeling.management_errors import (
    WorkflowDeploymentConflict,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingDeployment,
    ModelingInstance,
    ModelingModelVersion,
    ModelingNodeRun,
    ModelingPipeline,
    ModelingPipelineFolder,
    ModelingRuleVersion,
    ModelingRun,
    ModelingSchedule,
    ModelingTemplate,
    ModelingVersionFolder,
)
from platform_server.apps.modeling.models.artifact_cleanup import (
    ModelingArtifactCleanup,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.deletion import DeletionTarget
from platform_server.apps.modeling.services import (
    artifact_store,
    deletion,
    deployment_service,
    pipeline_service,
)
from platform_server.apps.modeling.services.deletion import DeletionContext
from platform_server.apps.modeling.services.pipeline_service import Actor
from unit.modeling_fakes import linear_graph

NOW = datetime(2026, 12, 30, 8, 0, tzinfo=UTC)  # 测试固定时间戳
ACTOR = Actor(  # 测试操作主体
    user_id="user-p1b7", name="建模管理员", source_ip="10.0.0.8"
)
CALLER = CallerContext(  # 测试调用主体
    user_id=uuid.UUID("0198f300-0000-7000-8000-000000000001"),
    username="建模管理员",
    role="admin",
    permissions=frozenset(
        {"modeling:view", "modeling:manage", "modeling:run", "modeling:publish"}
    ),
)
MODELING_SQLITE_TABLES: tuple[Table, ...] = (  # 建模内存库建表清单
    cast("Table", ModelingPipelineFolder.__table__),
    cast("Table", ModelingVersionFolder.__table__),
    cast("Table", ModelingPipeline.__table__),
    cast("Table", ModelingTemplate.__table__),
    cast("Table", ModelingInstance.__table__),
    cast("Table", ModelingConfigurationAudit.__table__),
    cast("Table", ModelingSchedule.__table__),
    cast("Table", ModelingRun.__table__),
    cast("Table", ModelingNodeRun.__table__),
    cast("Table", ModelingModelVersion.__table__),
    cast("Table", ModelingRuleVersion.__table__),
    cast("Table", ModelingBinding.__table__),
    cast("Table", ModelingDeployment.__table__),
    cast("Table", ModelingDeploymentSwitch.__table__),
    cast("Table", ModelingArtifactCleanup.__table__),
)


def _modeling_sqlite_metadata() -> MetaData:
    """将建模相关表复制到兼容 SQLite 的元数据中。"""
    metadata = MetaData()
    for table in MODELING_SQLITE_TABLES:
        copied = table.to_metadata(metadata)
        for constraint in list(copied.constraints):
            if isinstance(constraint, CheckConstraint):
                copied.constraints.remove(constraint)
        for index in list(copied.indexes):
            pg_options = index.dialect_options.get("postgresql")
            if pg_options is not None and pg_options.get("where") is not None:
                copied.indexes.remove(index)
        for column in copied.columns:
            default = column.server_default
            if isinstance(default, DefaultClause) and "::" in str(default.arg):
                column.server_default = DefaultClause(text("'{}'"))
    return metadata


@asynccontextmanager
async def _modeling_sqlite_session() -> AsyncGenerator[AsyncSession, None]:
    """创建启用外键级联的建模内存 SQLite 异步会话。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )

    def enable_foreign_keys(dbapi_connection: Any, _record: Any) -> None:
        """为每个 SQLite 连接启用外键约束与级联删除。

        Args: dbapi_connection, _record。
        """
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    event.listen(engine.sync_engine, "connect", enable_foreign_keys)
    async with engine.begin() as conn:
        await conn.run_sync(_modeling_sqlite_metadata().create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with maker() as session:
            yield session
    finally:
        await engine.dispose()


async def _seed_pipeline_and_deployment(
    session: AsyncSession,
) -> tuple[ModelingPipeline, ModelingModelVersion, ModelingDeployment]:
    """在内存库中创建工作流、模型版本与对外部署。Args: session。"""
    pipeline = ModelingPipeline(
        id=uuid.uuid4(),
        code=f"wf-{uuid.uuid4().hex[:8]}",
        name="负荷预测流",
        graph_json=linear_graph().model_dump(mode="json"),
        source_table_codes=["energy_h"],
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )
    run = ModelingRun(
        id=uuid.uuid4(),
        pipeline_id=pipeline.id,
        status="succeeded",
        graph_snapshot=linear_graph().model_dump(mode="json"),
        trigger="api",
        created_at=NOW,
    )
    version = ModelingModelVersion(
        id=uuid.uuid4(),
        pipeline_id=pipeline.id,
        run_id=run.id,
        version=1,
        name="负荷模型 v1",
        algo="linear_regression",
        task="regression",
        servable=True,
        serving_channel="tabular",
        serving_json={},
        feature_keys=["x"],
        signature_json={},
        target_key="y",
        metrics_json={},
        fingerprint_json={},
        created_at=NOW,
    )
    deployment = ModelingDeployment(
        id=uuid.uuid4(),
        code=f"dep-{uuid.uuid4().hex[:8]}",
        revision=2,
        model_version_id=version.id,
        name="负荷在线服务",
        is_enabled=True,
        max_rows_per_call=200,
        rate_limit_per_minute=60,
        created_by=CALLER.user_id,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )
    for row in (pipeline, run, version, deployment):
        session.add(row)
        await session.flush()
    return pipeline, version, deployment


async def test_delete_deployment_blocks_pending_auto_publication() -> None:
    """验证存在待完成自动发布任务时删除部署被拦截且不写审计。"""
    async with _modeling_sqlite_session() as session:
        pipeline, _, deployment = await _seed_pipeline_and_deployment(session)
        session.add(
            ModelingRun(
                id=uuid.uuid4(),
                pipeline_id=pipeline.id,
                status="succeeded",
                graph_snapshot={},
                trigger="schedule",
                auto_publish=True,
                publication_status="pending",
                publication_deployment_id=deployment.id,
                publication_expected_revision=deployment.revision,
                created_at=NOW,
            )
        )
        await session.flush()

        with pytest.raises(WorkflowDeploymentConflict) as caught:
            await deployment_service.delete_deployment(
                session, deployment.id, actor=ACTOR
            )
        assert caught.value.http_status == 409
        assert await session.get(ModelingDeployment, deployment.id) is not None
        audits = (
            await session.scalars(select(ModelingConfigurationAudit))
        ).all()
        assert audits == []


async def test_delete_deployment_writes_audit_in_same_transaction() -> None:
    """验证无在途自动发布时删除部署在同一事务中写入配置审计。"""
    async with _modeling_sqlite_session() as session:
        _, version, deployment = await _seed_pipeline_and_deployment(session)
        deployment_id = deployment.id
        deployment_code = deployment.code

        result = await deployment_service.delete_deployment_command(
            session, deployment_id, actor=ACTOR
        )
        assert result.id == deployment_id
        await session.flush()

        assert await session.get(ModelingDeployment, deployment_id) is None
        audits = (
            await session.scalars(select(ModelingConfigurationAudit))
        ).all()
        assert len(audits) == 1
        audit = audits[0]
        assert audit.action == "deployment_deleted"
        assert audit.target_id == deployment_id
        assert audit.actor_id == ACTOR.user_id
        assert audit.source_ip == ACTOR.source_ip
        assert audit.after_json is None
        assert audit.before_json == {
            "code": deployment_code,
            "name": "负荷在线服务",
            "model_version_id": str(version.id),
            "revision": 2,
        }


async def test_delete_deployment_route_forwards_actor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除部署 HTTP 路由将写上下文中的 actor 透传至服务层。

    Args: monkeypatch。
    """
    deployment_id = uuid.uuid4()
    captured: list[tuple[uuid.UUID, Actor | None]] = []

    async def fake_delete_cmd(
        _session: AsyncSession,
        target_id: uuid.UUID,
        *,
        actor: Actor | None = None,
    ) -> CommandResourceOut:
        """捕获删除部署命令接收到的标识与操作主体。

        Args: _session, target_id, actor。
        """
        captured.append((target_id, actor))
        return CommandResourceOut(id=target_id)

    monkeypatch.setattr(
        deployment_service, "delete_deployment_command", fake_delete_cmd
    )

    class _FakeGate:
        """模拟持久建模命令写闸门。"""

        def __init__(self) -> None:
            """初始化会话与操作主体。"""
            self.session = cast("AsyncSession", object())
            self.actor = ACTOR

        async def run_once(
            self,
            *,
            endpoint: str,
            model: type[CommandResourceOut],
            action: Any,
        ) -> CommandResourceOut:
            """直接执行路由传入的异步动作。

            Args: endpoint, model, action。
            """
            del endpoint, model
            return cast("CommandResourceOut", await action())

    app = FastAPI()
    app.include_router(deployments)
    app.dependency_overrides[get_publish_context] = _FakeGate

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        response = await client.delete(
            f"/api/v1/platform/modeling-deployments/{deployment_id}"
        )
    assert response.status_code == 204
    assert captured == [(deployment_id, ACTOR)]


async def test_delete_pipeline_enqueues_terminal_run_artifact_cleanup() -> None:
    """验证直接删除无版本但含终态运行的工作流时入队清理关联运行产物。"""
    async with _modeling_sqlite_session() as session:
        pipeline = ModelingPipeline(
            id=uuid.uuid4(),
            code="wf-terminal-runs",
            name="含终态运行工作流",
            graph_json=linear_graph().model_dump(mode="json"),
            source_table_codes=["energy_h"],
            created_by=ACTOR.user_id,
            created_by_name=ACTOR.name,
            created_at=NOW,
            updated_at=NOW,
        )
        run_ok = ModelingRun(
            id=uuid.uuid4(),
            pipeline_id=pipeline.id,
            status="succeeded",
            graph_snapshot={},
            trigger="api",
            created_at=NOW,
        )
        run_failed = ModelingRun(
            id=uuid.uuid4(),
            pipeline_id=pipeline.id,
            status="failed",
            graph_snapshot={},
            trigger="api",
            created_at=NOW,
        )
        session.add_all([pipeline, run_ok, run_failed])
        await session.flush()

        await pipeline_service.delete_pipeline(session, pipeline.id, ACTOR)
        await session.flush()

        assert await session.get(ModelingPipeline, pipeline.id) is None
        assert (await session.scalars(select(ModelingRun))).all() == []
        queued = list(
            await session.scalars(select(ModelingArtifactCleanup.object_key))
        )
        assert sorted(queued) == sorted(
            [
                artifact_store.run_prefix(str(run_ok.id)),
                artifact_store.run_prefix(str(run_failed.id)),
            ]
        )


async def test_confirmed_deletion_execute_does_not_duplicate_artifact_enqueue(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证确认删除路径删除工作流时仅入队一次产物清理，不重复登记。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        deletion, "has_workflow_version_bindings", AsyncMock(return_value=False)
    )
    async with _modeling_sqlite_session() as session:
        pipeline = ModelingPipeline(
            id=uuid.uuid4(),
            code="wf-confirmed-del",
            name="确认删除工作流",
            graph_json=linear_graph().model_dump(mode="json"),
            source_table_codes=["energy_h"],
            created_by=ACTOR.user_id,
            created_by_name=ACTOR.name,
            created_at=NOW,
            updated_at=NOW,
        )
        run_done = ModelingRun(
            id=uuid.uuid4(),
            pipeline_id=pipeline.id,
            status="succeeded",
            graph_snapshot={},
            trigger="api",
            created_at=NOW,
        )
        session.add_all([pipeline, run_done])
        await session.flush()

        target = DeletionTarget("pipeline", pipeline.id)
        impact = await deletion.preview(session, target, CALLER)
        await deletion.execute(
            session,
            target,
            impact.confirmation_token,
            DeletionContext(caller=CALLER, source_ip=ACTOR.source_ip),
        )
        await session.flush()

        queued = list(
            await session.scalars(select(ModelingArtifactCleanup.object_key))
        )
        assert queued == [artifact_store.run_prefix(str(run_done.id))]
