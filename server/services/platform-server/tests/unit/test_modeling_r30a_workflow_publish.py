"""验证 R30a 发布去重、版本详情复用及工作流部署 ADR-0008 并发守卫契约。"""

import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.errors import (
    ModelVersionUnservable,
    RunAlreadyPublished,
    RunNotPublishable,
)
from platform_server.apps.modeling.management_errors import (
    ModelingArchived,
    WorkflowDeploymentConflict,
)
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingModelVersion,
    ModelingPipeline,
    ModelingRuleVersion,
    ModelingRun,
    ModelVersion,
)
from platform_server.apps.modeling.schemas import (
    ModelVersionCreateIn,
    ModelVersionUpdateIn,
)
from platform_server.apps.modeling.schemas.run import RunDeployIn
from platform_server.apps.modeling.services import (
    deployment_service,
    deployment_switch,
    deployment_version_change,
    management_guard,
    management_state,
    model_service,
    publish_service,
    workflow_publication,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.publish_service import Publishable
from platform_server.apps.modeling.services.sessions import Sessions

NOW = datetime(2026, 12, 29, 1, 30, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(
    user_id="user-r30a", name="测试用户", source_ip="127.0.0.1"
)  # 测试操作主体


class _StubSession:
    """支持状态字典、异步刷新和事务检查的轻量会话替身。"""

    def __init__(self) -> None:
        """初始化会话状态字典。"""
        self.info: dict[str, Any] = {}

    async def flush(self) -> None:
        """空实现异步刷新。"""

    def in_transaction(self) -> bool:
        """指示测试会话未处于数据库事务中。"""
        return False


class _SingleSessionFactory:
    """将单个异步会话包装为 Sessions 协议的测试工厂。"""

    def __init__(self, session: AsyncSession) -> None:
        """保存复用会话实例。Args: session。"""
        self._session = session

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """产出预设异步会话。"""
        yield self._session


def _as_session() -> AsyncSession:
    """构造异步会话测试替身。"""
    return cast("AsyncSession", _StubSession())


def _patch_many(
    monkeypatch: pytest.MonkeyPatch, pairs: list[tuple[object, str, object]]
) -> None:
    """批量替换测试依赖桩。Args: monkeypatch, pairs。"""
    for target, name, value in pairs:
        monkeypatch.setattr(target, name, value)


def _async_returning(value: object) -> Callable[..., Any]:
    """构造忽略参数并返回预设值的异步替身。Args: value。"""

    async def stub(*args: object, **kwargs: object) -> object:
        """返回预设值。Args: args, kwargs。"""
        del args, kwargs
        return value

    return stub


def _fail_async(label: str) -> Callable[..., Any]:
    """构造被调用时立即失败的异步替身。Args: label。"""

    async def fail(*args: object, **kwargs: object) -> object:
        """断言该路径不应被触发。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError(f"unexpected call: {label}")

    return fail


def _make_version(
    *,
    is_rule: bool = False,
    pipeline_id: uuid.UUID | None = None,
    version_number: int = 1,
    is_servable: bool = True,
    archived_at: datetime | None = None,
    version_id: uuid.UUID | None = None,
    run_id: uuid.UUID | None = None,
) -> ModelVersion:
    """构造训练模型或规则版本 ORM 对象。

    Args: is_rule, pipeline_id, version_number, is_servable, archived_at,
        version_id, run_id。
    """
    fields: dict[str, Any] = {
        "id": version_id or uuid.uuid4(),
        "pipeline_id": pipeline_id or uuid.uuid4(),
        "run_id": run_id or uuid.uuid4(),
        "version": version_number,
        "name": f"版本-{version_number}",
        "algo": "energy_rules" if is_rule else "linear_regression",
        "task": "rule_calculation" if is_rule else "regression",
        "servable": is_servable,
        "serving_channel": "json",
        "unservable_reason": None if is_servable else "版本不可服务",
        "serving_json": {},
        "feature_keys": ["温度"],
        "signature_json": {},
        "target_key": None if is_rule else "能耗",
        "metrics_json": {"r2": 0.9},
        "fingerprint_json": {},
        "description": None,
        "folder_id": None,
        "archived_at": archived_at,
        "created_by": ACTOR.user_id,
        "created_by_name": ACTOR.name,
        "created_at": NOW,
    }
    return (ModelingRuleVersion if is_rule else ModelingModelVersion)(**fields)


def _make_prepared(
    *,
    pipeline_id: uuid.UUID,
    run_id: uuid.UUID,
    is_servable: bool = True,
    artifact: dict[str, Any] | None = None,
) -> model_service.PreparedVersion:
    """构造待保存的预检版本对象。

    Args: pipeline_id, run_id, is_servable, artifact。
    """
    verdict = Publishable(
        is_servable=is_servable,
        reason="" if is_servable else "缺少模型产物",
        serving={"steps": []},
        feature_keys=("温度",),
        target_key="能耗",
        algo="linear_regression",
        task="regression",
        channel="json",
    )
    draft = model_service._Draft(
        version_id=uuid.uuid4(),
        version=0,
        run=model_service.RunSnapshot(
            id=run_id,
            pipeline_id=pipeline_id,
            row_count=10,
            graph_snapshot={"nodes": [], "edges": []},
        ),
        payload=ModelVersionCreateIn(run_id=run_id, name="新建模型"),
        actor=ACTOR,
        verdict=verdict,
        metrics={"r2": 0.95},
    )
    return model_service.PreparedVersion(draft=draft, artifact=artifact or {})


async def test_publish_run_and_save_prepared_avoid_double_get_by_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布链路消除重复 get_by_run 同时保留冲突校验与产物落库。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    run_id = uuid.uuid4()
    run_row = ModelingRun(
        id=run_id,
        pipeline_id=pipeline_id,
        status="succeeded",
        trigger="api",
        row_count=10,
        graph_snapshot={"nodes": [], "edges": []},
    )
    get_by_run_calls: list[uuid.UUID] = []
    existing_holder: list[ModelVersion | None] = [None]
    added_artifacts: list[object] = []

    async def fake_get_by_run(
        _s: AsyncSession, rid: uuid.UUID
    ) -> ModelVersion | None:
        """记录按运行查版本的次数。Args: _s, rid。"""
        get_by_run_calls.append(rid)
        return existing_holder[0]

    def fake_add_version(_s: AsyncSession, row: ModelVersion) -> ModelVersion:
        """补齐新建版本时间戳。Args: _s, row。"""
        row.created_at = NOW
        return row

    _patch_many(
        monkeypatch,
        [
            (publish_service.run_crud, "get", _async_returning(run_row)),
            (
                publish_service.model_version_crud,
                "get_by_run",
                fake_get_by_run,
            ),
            (model_service.model_version_crud, "get_by_run", fake_get_by_run),
            (
                model_service.model_version_crud,
                "next_version",
                _async_returning(1),
            ),
            (model_service.model_version_crud, "add", fake_add_version),
            (
                model_service.model_artifact_crud,
                "add",
                lambda _s, row: added_artifacts.append(row),
            ),
            (model_service, "require_active_instance", _async_returning(None)),
            (
                model_service,
                "get_version",
                _fail_async("model_service.get_version"),
            ),
            (model_service.query_crud, "instance_ids", _async_returning(set())),
            (
                model_service.query_crud,
                "deployment_counts",
                _async_returning({}),
            ),
        ],
    )

    session = _as_session()
    assert (
        await publish_service.require_publishable_run(
            session, run_id, should_check_existing=False
        )
        is run_row
    )
    assert get_by_run_calls == []

    existing_holder[0] = _make_version(pipeline_id=pipeline_id, run_id=run_id)
    with pytest.raises(RunAlreadyPublished):
        await publish_service.require_publishable_run(session, run_id)
    assert get_by_run_calls == [run_id]

    get_by_run_calls.clear()
    prepared_with_art = _make_prepared(
        pipeline_id=pipeline_id,
        run_id=run_id,
        artifact={
            "object_key": "modeling/models/v1/model.pkl",
            "digest": "d" * 64,
            "size_bytes": 12,
            "format_version": 1,
            "runtime": {},
        },
    )
    with pytest.raises(RunAlreadyPublished):
        await model_service.save_prepared_version(
            session, prepared_with_art, is_reusing_existing=False
        )
    assert get_by_run_calls == [run_id]

    existing_holder[0] = None
    get_by_run_calls.clear()
    saved_out = await model_service.save_prepared_version(
        session, prepared_with_art, is_reusing_existing=True
    )
    assert (saved_out.run_id, len(added_artifacts), get_by_run_calls) == (
        run_id,
        1,
        [run_id],
    )

    get_by_run_calls.clear()
    unservable_prepared = _make_prepared(
        pipeline_id=pipeline_id, run_id=run_id, is_servable=False
    )
    saved_row = await model_service.save_prepared_row(
        session, unservable_prepared, is_reusing_existing=True
    )
    assert (saved_row.servable, get_by_run_calls) == (False, [run_id])

    get_by_run_calls.clear()
    _patch_many(
        monkeypatch,
        [
            (model_service, "_records_of", _async_returning({})),
            (
                workflow_publication,
                "require_pipeline",
                _async_returning(
                    ModelingPipeline(
                        id=pipeline_id, code="wf", name="能耗流", graph_json={}
                    )
                ),
            ),
            (
                model_service,
                "prepare_version",
                _async_returning(prepared_with_art),
            ),
        ],
    )
    context = workflow_publication.PublicationContext(
        sessions=cast("Sessions", _SingleSessionFactory(session)),
        actor=ACTOR,
        store=None,
    )
    assert (
        await workflow_publication._prepare_version(context, run_id)
        is prepared_with_art
    )
    assert get_by_run_calls == [run_id]


async def test_present_version_reused_in_get_metadata_and_archive(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证版本详情、元数据修改与归档复用 present_version 且无冗余读取。

    Args: monkeypatch。
    """
    rule = _make_version(is_rule=True)
    require_calls: list[uuid.UUID] = []
    lock_loaded: list[ModelVersion | None] = []
    audits: list[str] = []

    async def fake_require(
        _s: AsyncSession, version_id: uuid.UUID
    ) -> ModelVersion:
        """记录按标识读取版本的次数。Args: _s, version_id。"""
        require_calls.append(version_id)
        return rule

    async def fake_lock_version(
        _s: AsyncSession,
        ident: uuid.UUID,
        *,
        loaded: ModelVersion | None = None,
    ) -> ModelVersion | None:
        """记录锁定版本时传入的预加载提示。Args: _s, ident, loaded。"""
        assert ident == rule.id
        lock_loaded.append(loaded)
        return rule

    _patch_many(
        monkeypatch,
        [
            (model_service, "require_version", fake_require),
            (
                model_service.query_crud,
                "instance_ids",
                _async_returning({rule.pipeline_id}),
            ),
            (
                model_service.query_crud,
                "deployment_counts",
                _async_returning({rule.id: 1}),
            ),
            (
                management_state.model_version_crud,
                "get",
                _async_returning(rule),
            ),
            (
                management_state.management_state,
                "lock_instance",
                _async_returning(None),
            ),
            (
                management_state.management_state,
                "lock_version",
                fake_lock_version,
            ),
            (
                management_state,
                "has_workflow_version_bindings",
                _async_returning(False),
            ),
            (
                management_state.management_state,
                "version_references",
                _async_returning(0),
            ),
            (
                management_state,
                "record_audit",
                lambda _s, _a, action, _t, _c: audits.append(action),
            ),
        ],
    )

    session = _as_session()
    fetched = await model_service.get_version(session, rule.id)
    assert (fetched.id, fetched.deployment_count, require_calls) == (
        rule.id,
        1,
        [rule.id],
    )

    require_calls.clear()
    monkeypatch.setattr(
        model_service, "get_version", _fail_async("model_service.get_version")
    )
    updated = await model_service.update_version_metadata(
        session,
        version_id=rule.id,
        payload=ModelVersionUpdateIn(name="新规则名"),
        loaded=rule,
    )
    assert (updated.name, updated.deployment_count, require_calls) == (
        "新规则名",
        1,
        [],
    )

    updated_by_id = await model_service.update_version_metadata(
        session,
        version_id=rule.id,
        payload=ModelVersionUpdateIn(description="补说明"),
    )
    assert (updated_by_id.description, require_calls) == ("补说明", [rule.id])

    noop = await management_state.set_version_archive(
        session, rule.id, ACTOR, None
    )
    archived = await management_state.set_version_archive(
        session, rule.id, ACTOR, NOW
    )
    assert (noop.archived_at, archived.archived_at, lock_loaded, audits) == (
        None,
        NOW,
        [rule, rule],
        ["version_archived"],
    )

    monkeypatch.setattr(
        workflow_publication.model_version_crud,
        "get_by_run",
        _async_returning(rule),
    )
    require_calls.clear()
    command = workflow_publication.VersionPublicationCommand(
        session=session,
        payload=ModelVersionCreateIn(run_id=rule.run_id, name="复用改名"),
        context=workflow_publication.PublicationContext(
            sessions=cast("Sessions", _SingleSessionFactory(session)),
            actor=ACTOR,
            store=None,
        ),
    )
    assert (await command.execute()).name == "复用改名"
    assert require_calls == []


async def test_workflow_deploy_create_and_switch_enforce_adr0008_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证工作流部署复用 ORM 版本、单次锁流水线且严格执行归档守卫。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    version_one = _make_version(
        is_rule=True, pipeline_id=pipeline_id, version_number=1
    )
    version_two = _make_version(
        is_rule=True, pipeline_id=pipeline_id, version_number=2
    )
    archived_ver = _make_version(
        is_rule=True,
        pipeline_id=pipeline_id,
        version_number=2,
        archived_at=NOW,
        version_id=version_two.id,
    )
    pipeline_locks: list[uuid.UUID] = []
    for_pipeline_calls: list[uuid.UUID] = []
    dep_locks: list[uuid.UUID] = []
    active_result: list[ModelVersion] = [version_one]
    existing_deps: list[ModelingDeployment] = []
    run_row = ModelingRun(
        id=version_one.run_id,
        pipeline_id=pipeline_id,
        status="succeeded",
        trigger="api",
        graph_snapshot={},
    )

    async def fake_pipeline_lock(_s: AsyncSession, pid: uuid.UUID) -> object:
        """记录工作流行锁次数。Args: _s, pid。"""
        pipeline_locks.append(pid)
        return object()

    async def fake_for_pipeline(
        _s: AsyncSession, pid: uuid.UUID
    ) -> list[ModelingDeployment]:
        """记录按工作流查部署次数。Args: _s, pid。"""
        for_pipeline_calls.append(pid)
        return list(existing_deps)

    async def fake_lock_version(
        _s: AsyncSession,
        ident: uuid.UUID,
        *,
        loaded: ModelVersion | None = None,
    ) -> ModelVersion | None:
        """返回预设的锁后版本以检验归档拦截。Args: _s, ident, loaded。"""
        del ident, loaded
        return active_result[0]

    def fake_add_dep(
        _s: AsyncSession, row: ModelingDeployment
    ) -> ModelingDeployment:
        """补齐新建部署标识与时间戳。Args: _s, row。"""
        row.id, row.is_enabled = uuid.uuid4(), True
        row.created_at = row.updated_at = NOW
        existing_deps[:] = [row]
        return row

    async def fake_dep_lock(
        _s: AsyncSession, dep_id: uuid.UUID
    ) -> ModelingDeployment | None:
        """记录切换分支对部署行的行锁。Args: _s, dep_id。"""
        dep_locks.append(dep_id)
        return existing_deps[0] if existing_deps else None

    _patch_many(
        monkeypatch,
        [
            (workflow_publication.pipeline_crud, "lock", fake_pipeline_lock),
            (deployment_service.pipeline_crud, "lock", fake_pipeline_lock),
            (
                workflow_publication.deployment_crud,
                "for_pipeline",
                fake_for_pipeline,
            ),
            (
                deployment_service.deployment_crud,
                "for_pipeline",
                fake_for_pipeline,
            ),
            (deployment_service.deployment_crud, "add", fake_add_dep),
            (
                deployment_switch.deployment_crud,
                "get_for_update",
                fake_dep_lock,
            ),
            (
                deployment_service.query_crud,
                "api_key_counts",
                _async_returning({}),
            ),
            (
                management_guard.management_state,
                "lock_instance",
                _async_returning(None),
            ),
            (
                management_guard.management_state,
                "lock_version",
                fake_lock_version,
            ),
            (
                model_service,
                "get_version",
                _fail_async("model_service.get_version"),
            ),
            (
                model_service,
                "save_prepared_version",
                _fail_async("save_prepared_version"),
            ),
            (
                workflow_publication,
                "require_pipeline",
                _async_returning(
                    ModelingPipeline(
                        id=pipeline_id,
                        code="wf-dep",
                        name="规则流",
                        graph_json={},
                    )
                ),
            ),
            (workflow_publication.run_crud, "get", _async_returning(run_row)),
            (workflow_publication, "record_audit", lambda *_args: None),
            (
                deployment_version_change.switches,
                "add_switch",
                lambda *_a: None,
            ),
            (deployment_version_change, "record_audit", lambda *_a: None),
            (
                workflow_publication.model_version_crud,
                "get_by_run",
                _fail_async("deploy_run should skip get_by_run"),
            ),
        ],
    )

    session = _as_session()
    context = workflow_publication.PublicationContext(
        sessions=cast("Sessions", _SingleSessionFactory(session)),
        actor=ACTOR,
        store=None,
    )
    command = workflow_publication.RunDeploymentCommand(
        session=session,
        run_id=version_one.run_id,
        payload=RunDeployIn(),
        context=context,
    )
    command._prepared = _make_prepared(
        pipeline_id=pipeline_id, run_id=version_one.run_id
    )
    monkeypatch.setattr(
        model_service, "save_prepared_row", _async_returning(version_one)
    )

    created = await command.execute()
    assert (created.model_version_id, pipeline_locks, for_pipeline_calls) == (
        version_one.id,
        [pipeline_id],
        [pipeline_id],
    )

    active_result[0] = archived_ver
    saved_deps = list(existing_deps)
    existing_deps.clear()
    with pytest.raises(ModelingArchived, match="模型版本已归档"):
        await workflow_publication._deploy_version(
            session, version_two, RunDeployIn(), ACTOR
        )

    existing_deps[:] = saved_deps
    monkeypatch.setattr(
        workflow_publication.model_version_crud,
        "get_for_deployment",
        _async_returning(version_one),
    )
    with pytest.raises(ModelingArchived, match="模型版本已归档"):
        await workflow_publication._deploy_version(
            session, version_two, RunDeployIn(), ACTOR
        )

    pipeline_locks.clear()
    dep_locks.clear()
    active_result[0] = version_two
    switched = await workflow_publication._deploy_version(
        session, version_two, RunDeployIn(), ACTOR
    )
    assert (switched.model_version_id, switched.revision) == (version_two.id, 2)
    assert (pipeline_locks, dep_locks) == ([pipeline_id], [existing_deps[0].id])

    monkeypatch.setattr(
        workflow_publication.model_version_crud,
        "get_for_deployment",
        _fail_async("same version switch should reuse target"),
    )
    monkeypatch.setattr(
        workflow_publication.model_version_crud,
        "get_by_run",
        _async_returning(version_two),
    )
    redeployed = await workflow_publication.deploy_run(
        session, version_two.run_id, RunDeployIn(), ACTOR
    )
    assert redeployed.model_version_id == version_two.id


async def test_workflow_deploy_guards_and_training_save_reuse_orm(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证工作流部署前置校验与训练后保存直接复用 ORM 版本对象。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    version = _make_version(pipeline_id=pipeline_id)
    unservable = _make_version(pipeline_id=pipeline_id, is_servable=False)
    deployment = ModelingDeployment(
        id=uuid.uuid4(),
        code="dep-multi",
        name="多部署",
        model_version_id=version.id,
    )
    audits: list[str] = []
    session = _as_session()

    monkeypatch.setattr(
        workflow_publication.model_version_crud,
        "get_by_run",
        _async_returning(None),
    )
    with pytest.raises(RunNotPublishable):
        await workflow_publication.deploy_run(
            session, uuid.uuid4(), RunDeployIn(), ACTOR
        )

    with pytest.raises(ModelVersionUnservable, match="版本不可服务"):
        await workflow_publication._deploy_version(
            session, unservable, RunDeployIn(), ACTOR
        )

    _patch_many(
        monkeypatch,
        [
            (
                workflow_publication.pipeline_crud,
                "lock",
                _async_returning(object()),
            ),
            (
                workflow_publication.deployment_crud,
                "for_pipeline",
                _async_returning([deployment, deployment]),
            ),
        ],
    )
    with pytest.raises(WorkflowDeploymentConflict):
        await workflow_publication._deploy_version(
            session, version, RunDeployIn(), ACTOR
        )

    prepared = _make_prepared(pipeline_id=pipeline_id, run_id=version.run_id)
    _patch_many(
        monkeypatch,
        [
            (
                workflow_publication,
                "_prepare_version",
                _async_returning(prepared),
            ),
            (
                model_service,
                "save_prepared_version",
                _fail_async("save_prepared_version"),
            ),
            (model_service, "save_prepared_row", _async_returning(version)),
            (
                workflow_publication,
                "record_audit",
                lambda _s, _a, action, _t, _c: audits.append(action),
            ),
        ],
    )
    context = workflow_publication.PublicationContext(
        sessions=cast("Sessions", _SingleSessionFactory(session)),
        actor=ACTOR,
        store=None,
    )
    await workflow_publication._save_training_version(context, version.run_id)
    assert audits == ["training_model_saved"]
