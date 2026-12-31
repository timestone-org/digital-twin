"""验证训练与规则版本共享流水线编号时的并发串行分配契约。"""

import asyncio
import uuid
from datetime import timedelta
from typing import Any

import pytest
from conftest import AppContext
from sqlalchemy import delete, event, select, text
from sqlalchemy.exc import DBAPIError
from unit.modeling_fakes import (
    DirectRunner,
    execution_of,
    linear_frame,
    linear_graph,
)

from lib.db import Database, PoolProfile
from lib.utils.ids import uuid7
from lib.web import Page
from platform_server.apps.modeling.crud import (
    deployment_crud,
    model_version_crud,
)
from platform_server.apps.modeling.models import (
    ModelingConfigurationAudit,
    ModelingDeployment,
    ModelingModelVersion,
    ModelingNodeRun,
    ModelingPipeline,
    ModelingRuleVersion,
    ModelingRun,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.schemas import (
    ModelDeploymentUpdateIn,
    ModelVersionCreateIn,
)
from platform_server.apps.modeling.schemas.management import VersionListQuery
from platform_server.apps.modeling.services import (
    Actor,
    deployment_service,
    management_queries,
)
from platform_server.apps.modeling.services.run_executor import execute_graph
from platform_server.apps.modeling.services.workflow_publication import (
    PublicationContext,
    VersionPublicationCommand,
)
from platform_server.settings import Settings

pytestmark = pytest.mark.requires_postgres


def _version_fields(
    pipeline_id: uuid.UUID, run_id: uuid.UUID
) -> dict[str, Any]:
    """构造版本记录共用的基础字段。Args: pipeline_id, run_id。"""
    return {
        "id": uuid7(),
        "pipeline_id": pipeline_id,
        "run_id": run_id,
        "name": "能源模型",
        "servable": True,
        "serving_channel": "json",
        "serving_json": {},
        "signature_json": {},
        "feature_keys": ["输入"],
        "metrics_json": {},
        "fingerprint_json": {},
    }


async def _seed_runs(
    database: Database, pipeline_id: uuid.UUID
) -> list[uuid.UUID]:
    """写入测试流水线及其两条成功运行记录。Args: database, pipeline_id。"""
    runs = [uuid7(), uuid7()]
    async with database.session() as session:
        session.add(
            ModelingPipeline(
                id=pipeline_id,
                code=f"number-{pipeline_id}",
                name="能源模型",
                graph_json={},
            )
        )
        await session.flush()
        for run_id in runs:
            session.add(
                ModelingRun(
                    id=run_id,
                    pipeline_id=pipeline_id,
                    status="succeeded",
                    trigger="manual",
                    graph_snapshot={},
                )
            )
    return runs


async def _competing_number(database: Database, pipeline_id: uuid.UUID) -> int:
    """尝试在并发会话中申请下一个版本号。Args: database, pipeline_id。"""
    async with database.session() as session:
        await session.execute(text("SET LOCAL lock_timeout = '100ms'"))
        return await model_version_crud.next_version(session, pipeline_id)


async def _exercise_numbering(
    database: Database, pipeline_id: uuid.UUID
) -> int:
    """依次分配训练与规则版本并验证编号连续且互斥。

    Args: database, pipeline_id。
    """
    runs = await _seed_runs(database, pipeline_id)
    async with database.session() as first:
        assert await model_version_crud.next_version(first, pipeline_id) == 1
        with pytest.raises(DBAPIError, match="lock timeout"):
            await _competing_number(database, pipeline_id)
        first.add(
            ModelingModelVersion(
                **_version_fields(pipeline_id, runs[0]),
                version=1,
                algo="linear_regression",
                task="regression",
                target_key="目标",
            )
        )
    async with database.session() as second:
        assert await model_version_crud.next_version(second, pipeline_id) == 2
        second.add(
            ModelingRuleVersion(
                **_version_fields(pipeline_id, runs[1]),
                version=2,
                algo="energy_rules",
                task="rule_calculation",
                target_key=None,
            )
        )
    async with database.session() as session:
        return await model_version_crud.next_version(session, pipeline_id)


async def test_version_numbers_are_serialized_across_both_model_stores(
    settings: Settings, app_context: AppContext
) -> None:
    """验证训练与规则版本共享流水线串行编号。Args: settings, app_context。"""
    del app_context
    database = Database(dsn=settings.dsn(), search_path="platform")
    pipeline_id = uuid7()
    try:
        assert await _exercise_numbering(database, pipeline_id) == 3
    finally:
        async with database.session() as session:
            for model in (ModelingModelVersion, ModelingRuleVersion):
                await session.execute(
                    delete(model).where(model.pipeline_id == pipeline_id)
                )
            await session.execute(
                delete(ModelingRun).where(
                    ModelingRun.pipeline_id == pipeline_id
                )
            )
            await session.execute(
                delete(ModelingPipeline).where(
                    ModelingPipeline.id == pipeline_id
                )
            )
        await database.dispose()


async def _seed_deployment(
    database: Database, pipeline_id: uuid.UUID
) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    """写入两个可切换版本与关联部署记录。Args: database, pipeline_id。"""
    runs = await _seed_runs(database, pipeline_id)
    async with database.session() as session:
        trained = ModelingModelVersion(
            **_version_fields(pipeline_id, runs[0]),
            version=1,
            algo="linear_regression",
            task="regression",
            target_key="目标",
        )
        newer = ModelingModelVersion(
            **_version_fields(pipeline_id, runs[1]),
            version=2,
            algo="linear_regression",
            task="regression",
            target_key="目标",
        )
        session.add_all((trained, newer))
        await session.flush()
        deployment = ModelingDeployment(
            id=uuid7(),
            code=f"switch-{pipeline_id}",
            name="能源服务",
            model_version_id=trained.id,
        )
        session.add(deployment)
        await session.flush()
        return deployment.id, trained.id, newer.id


async def _blocked_deployment(
    database: Database, deployment_id: uuid.UUID
) -> None:
    """验证并发更新部署时会被串行化阻塞。Args: database, deployment_id。"""
    async with database.session() as session:
        await session.execute(text("SET LOCAL lock_timeout = '100ms'"))
        await deployment_crud.get_for_update(session, deployment_id)


async def _exercise_switching(
    database: Database, pipeline_id: uuid.UUID
) -> tuple[uuid.UUID | None, uuid.UUID | None, uuid.UUID]:
    """验证并发切换部署版本时状态刷新且串行执行。

    Args: database, pipeline_id。
    """
    deployment_id, trained_id, newer_id = await _seed_deployment(
        database, pipeline_id
    )
    async with database.session() as stale:
        original = await deployment_crud.get(stale, deployment_id)
        assert original is not None
        assert original.model_version_id == trained_id
        async with database.session() as first:
            await deployment_service.update_deployment(
                first,
                deployment_id=deployment_id,
                payload=ModelDeploymentUpdateIn(
                    model_version_id=newer_id, expected_revision=1
                ),
                actor=Actor(user_id="qa", name="测试员"),
            )
            with pytest.raises(DBAPIError, match="lock timeout"):
                await _blocked_deployment(database, deployment_id)
        await deployment_service.update_deployment(
            stale,
            deployment_id=deployment_id,
            payload=ModelDeploymentUpdateIn(
                model_version_id=trained_id, expected_revision=2
            ),
            actor=Actor(user_id="qa", name="测试员"),
        )
    async with database.session() as session:
        deployed = await deployment_crud.get(session, deployment_id)
        assert deployed is not None
        return deployed.model_version_id, deployed.rule_version_id, trained_id


async def _cleanup(database: Database, pipeline_id: uuid.UUID) -> None:
    """清理测试创建的流水线及相关部署和版本记录。

    Args: database, pipeline_id。
    """
    async with database.session() as session:
        deployment = select(ModelingDeployment.id).where(
            ModelingDeployment.code == f"switch-{pipeline_id}"
        )
        await session.execute(
            delete(ModelingConfigurationAudit).where(
                ModelingConfigurationAudit.target_id.in_(deployment)
            )
        )
        await session.execute(
            delete(ModelingDeploymentSwitch).where(
                ModelingDeploymentSwitch.deployment_id.in_(deployment)
            )
        )
        await session.execute(
            delete(ModelingDeployment).where(
                ModelingDeployment.code == f"switch-{pipeline_id}"
            )
        )
        for model in (ModelingModelVersion, ModelingRuleVersion):
            await session.execute(
                delete(model).where(model.pipeline_id == pipeline_id)
            )
        await session.execute(
            delete(ModelingRun).where(ModelingRun.pipeline_id == pipeline_id)
        )
        await session.execute(
            delete(ModelingPipeline).where(ModelingPipeline.id == pipeline_id)
        )
    await database.dispose()


async def test_switch_refreshes_cached_references_and_locks_deployment(
    settings: Settings, app_context: AppContext
) -> None:
    """验证切换部署版本时刷新引用并保护并发更新。

    Args: settings, app_context。
    """
    del app_context
    database = Database(
        dsn=settings.dsn(),
        search_path="platform",
        profile=PoolProfile(
            statement_timeout_ms=settings.db_statement_timeout_ms
        ),
    )
    pipeline_id = uuid7()
    try:
        async with database.session() as session:
            deadline = await session.scalar(
                text("SELECT current_setting('statement_timeout')::interval")
            )
        assert deadline == timedelta(
            milliseconds=settings.db_statement_timeout_ms
        )
        model_id, rule_id, expected = await _exercise_switching(
            database, pipeline_id
        )
        assert model_id == expected
        assert rule_id is None
    finally:
        await _cleanup(database, pipeline_id)


async def test_concurrent_retirement_does_not_break_version_pagination(
    settings: Settings, app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证并发删除规则版本不影响分页查询结果。

    Args: settings, app_context, monkeypatch。
    """
    del app_context
    database = Database(dsn=settings.dsn(), search_path="platform")
    pipeline_id = uuid7()
    try:
        await _exercise_numbering(database, pipeline_id)
        async with database.session() as session:
            original = session.scalar
            did_retire = False

            async def scalar(statement: Any, *args: Any, **kwargs: Any) -> Any:
                """在总数查询时触发并发删除规则版本。

                Args: statement, args, kwargs。
                """
                nonlocal did_retire
                result = await original(statement, *args, **kwargs)
                if not did_retire:
                    did_retire = True
                    async with database.session() as rival:
                        await rival.execute(
                            delete(ModelingRuleVersion).where(
                                ModelingRuleVersion.pipeline_id == pipeline_id
                            )
                        )
                return result

            monkeypatch.setattr(session, "scalar", scalar)
            listed = await management_queries.list_versions(
                session, VersionListQuery(pipeline_id=pipeline_id, size=10)
            )
            assert isinstance(listed, Page)
            assert listed.total == 2
            assert len(listed.items) == 1
            assert listed.items[0].task == "regression"
    finally:
        await _cleanup(database, pipeline_id)


async def _seed_trained_run(
    database: Database, pipeline_id: uuid.UUID
) -> uuid.UUID:
    """写入包含节点运行结果的已完成训练记录。Args: database, pipeline_id。"""
    run_id = (await _seed_runs(database, pipeline_id))[0]
    graph = linear_graph()
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": linear_frame(48)}),
    )
    assert outcome.status == "succeeded"
    async with database.session() as session:
        run = await session.get(ModelingRun, run_id)
        assert run is not None
        run.graph_snapshot = graph.model_dump(mode="json")
        run.row_count = outcome.row_count
        for node in outcome.nodes:
            session.add(
                ModelingNodeRun(
                    run_id=run_id,
                    node_id=node.node_id,
                    operator=node.operator,
                    ordinal=node.ordinal,
                    status=node.status,
                    preview_json=node.preview,
                    fitted_json=node.fitted,
                    io_json=node.io,
                )
            )
    return run_id


async def _publish(database: Database, run_id: uuid.UUID) -> None:
    """执行指定运行记录的模型版本发布流程。Args: database, run_id。"""
    async with database.session() as session:
        publication = VersionPublicationCommand(
            session,
            ModelVersionCreateIn(run_id=run_id, name="能源模型"),
            PublicationContext(database, Actor("test", "测试员"), None),
        )
        await publication.prepare()
        await publication.execute()


async def test_concurrent_publication_of_one_run_reuses_the_frozen_version(
    settings: Settings, app_context: AppContext
) -> None:
    """验证并发发布同一训练结果时复用已冻结版本。

    Args: settings, app_context。
    """
    del app_context
    database = Database(dsn=settings.dsn(), search_path="platform")
    pipeline_id = uuid7()
    reached_lock = asyncio.Event()
    engine = database.engine.sync_engine
    competing: asyncio.Task[None] | None = None

    def observe(**details: Any) -> None:
        """监听并发发布等待流水线独占访问的时机。Args: details。"""
        statement = details["statement"]
        if "modeling_pipelines" in statement and "FOR UPDATE" in statement:
            reached_lock.set()

    try:
        run_id = await _seed_trained_run(database, pipeline_id)
        async with database.session() as first:
            publication = VersionPublicationCommand(
                first,
                ModelVersionCreateIn(run_id=run_id, name="首次发布"),
                PublicationContext(database, Actor("test", "测试员"), None),
            )
            await publication.prepare()
            await first.execute(
                select(ModelingPipeline.id)
                .where(ModelingPipeline.id == pipeline_id)
                .with_for_update()
            )
            await publication.execute()
            event.listen(engine, "before_cursor_execute", observe, named=True)
            competing = asyncio.create_task(_publish(database, run_id))
            await asyncio.wait_for(reached_lock.wait(), timeout=5)
        await asyncio.wait_for(competing, timeout=5)
        async with database.session() as session:
            listed = await management_queries.list_versions(
                session, VersionListQuery(pipeline_id=pipeline_id, size=10)
            )
            assert isinstance(listed, Page)
            assert listed.total == 1
            assert len(listed.items) == 1
            assert listed.items[0].version == 1
    finally:
        if event.contains(engine, "before_cursor_execute", observe):
            event.remove(engine, "before_cursor_execute", observe)
        if competing is not None and not competing.done():
            competing.cancel()
            await asyncio.gather(competing, return_exceptions=True)
        await _cleanup(database, pipeline_id)
