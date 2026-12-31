"""验证 R30a 部署轻量存在校验、聚合计数、精确版本表加载与并发换版防陈旧契约。"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import model_version_crud
from platform_server.apps.modeling.errors import (
    DeploymentCodeTaken,
    DeploymentKeysRetired,
    DeploymentNotFound,
    ModelVersionNotFound,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.management_errors import (
    DeploymentRevisionConflict,
    WorkflowDeploymentConflict,
)
from platform_server.apps.modeling.models import (
    ModelingApiKey,
    ModelingDeployment,
    ModelingModelVersion,
    ModelingRuleVersion,
    ModelVersion,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.schemas import (
    ModelDeploymentCreateIn,
    ModelDeploymentUpdateIn,
)
from platform_server.apps.modeling.schemas.management import (
    CursorListQuery,
    DeploymentRollbackIn,
    DeploymentSwitchIn,
)
from platform_server.apps.modeling.services import (
    deployment_service,
    deployment_switch,
    deployment_version_change,
)
from platform_server.apps.modeling.services.pipeline_service import Actor

NOW = datetime(2026, 12, 29, 1, 30, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(
    user_id="user-r30a", name="测试用户", source_ip="127.0.0.1"
)  # 测试操作主体


class _StubSession:
    """支持状态字典、异步刷新和主键查询记录的轻量会话替身。"""

    def __init__(
        self, store: dict[tuple[type[object], uuid.UUID], object] | None = None
    ) -> None:
        """初始化会话状态与预设实体表。Args: store。"""
        self.info: dict[str, Any] = {}
        self.store = store or {}
        self.get_calls: list[tuple[type[object], uuid.UUID]] = []

    async def get(
        self, entity: type[object], ident: uuid.UUID, **kwargs: object
    ) -> object | None:
        """记录精确表主键查询并返回预设对象。Args: entity, ident, kwargs。"""
        del kwargs
        self.get_calls.append((entity, ident))
        return self.store.get((entity, ident))

    async def flush(self) -> None:
        """空实现异步刷新。"""


class _DriverConstraintError(Exception):
    """携带约束名称的驱动层异常替身。"""

    def __init__(self, constraint_name: str) -> None:
        """初始化异常并记录约束名。Args: constraint_name。"""
        super().__init__("conflict")
        self.constraint_name = constraint_name


class _CodeConflictSession(_StubSession):
    """在刷新阶段抛出唯一约束冲突的会话替身。"""

    def __init__(self, constraint: str) -> None:
        """保存预期约束名。Args: constraint。"""
        super().__init__()
        self.constraint = constraint

    async def flush(self) -> None:
        """抛出伪造的数据库完整性错误。"""
        wrapper = Exception("conflict")
        wrapper.__cause__ = _DriverConstraintError(self.constraint)
        raise IntegrityError("INSERT", {}, wrapper)


def _as_session(stub: _StubSession | None = None) -> AsyncSession:
    """构造异步会话测试替身。Args: stub。"""
    return cast("AsyncSession", stub if stub is not None else _StubSession())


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
    version_id: uuid.UUID | None = None,
) -> ModelVersion:
    """构造训练模型或规则版本 ORM 对象。

    Args: is_rule, pipeline_id, version_number, is_servable, version_id。
    """
    fields: dict[str, Any] = {
        "id": version_id or uuid.uuid4(),
        "pipeline_id": pipeline_id or uuid.uuid4(),
        "run_id": uuid.uuid4(),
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
        "archived_at": None,
        "created_by": ACTOR.user_id,
        "created_by_name": ACTOR.name,
        "created_at": NOW,
    }
    return (ModelingRuleVersion if is_rule else ModelingModelVersion)(**fields)


def _make_deployment(
    version: ModelVersion,
    *,
    deployment_id: uuid.UUID | None = None,
    revision: int = 1,
    code: str = "dep-r30a",
) -> ModelingDeployment:
    """构造指向指定版本的部署 ORM 对象。

    Args: version, deployment_id, revision, code。
    """
    is_rule = isinstance(version, ModelingRuleVersion)
    return ModelingDeployment(
        id=deployment_id or uuid.uuid4(),
        code=code,
        revision=revision,
        model_version_id=None if is_rule else version.id,
        rule_version_id=version.id if is_rule else None,
        name="能源服务",
        description="初始说明",
        is_enabled=True,
        max_rows_per_call=200,
        rate_limit_per_minute=60,
        created_by=None,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )


async def test_get_for_deployment_queries_only_exact_version_table() -> None:
    """验证 get_for_deployment 仅查询部署指向的精确版本表。"""
    trained = _make_version(is_rule=False)
    rule = _make_version(is_rule=True)
    empty_dep = ModelingDeployment(
        id=uuid.uuid4(),
        code="dep-empty",
        name="空部署",
        model_version_id=None,
        rule_version_id=None,
    )
    stub = _StubSession(
        {
            (ModelingModelVersion, trained.id): trained,
            (ModelingRuleVersion, rule.id): rule,
        }
    )
    session = _as_session(stub)

    assert (
        await model_version_crud.get_for_deployment(
            session, _make_deployment(rule)
        )
        is rule
    )
    assert stub.get_calls == [(ModelingRuleVersion, rule.id)]

    stub.get_calls.clear()
    assert (
        await model_version_crud.get_for_deployment(
            session, _make_deployment(trained)
        )
        is trained
    )
    assert stub.get_calls == [(ModelingModelVersion, trained.id)]

    stub.get_calls.clear()
    assert (
        await model_version_crud.get_for_deployment(session, empty_dep) is None
    )
    assert stub.get_calls == []


async def test_lightweight_require_deployment_and_delete_skip_presented(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证密钥、统计、切换列表走轻量存在校验且删除直接加锁。

    Args: monkeypatch。
    """
    rule = _make_version(is_rule=True)
    deployment = _make_deployment(rule)
    key_row = ModelingApiKey(
        id=uuid.uuid4(),
        deployment_id=deployment.id,
        name="旧密钥",
        key_prefix="dt_old",
        key_hash="a" * 64,
        created_by_name=ACTOR.name,
        created_at=NOW,
    )
    list_key_calls: list[uuid.UUID] = []
    deleted_rows: list[ModelingDeployment] = []
    lock_events: list[str] = []

    async def fake_dep_get(
        _s: AsyncSession, dep_id: uuid.UUID
    ) -> ModelingDeployment | None:
        """按主键返回测试部署。Args: _s, dep_id。"""
        return deployment if dep_id == deployment.id else None

    async def fake_list_keys(
        _s: AsyncSession, dep_id: uuid.UUID
    ) -> list[ModelingApiKey]:
        """记录密钥列表查询次数。Args: _s, dep_id。"""
        list_key_calls.append(dep_id)
        return [key_row]

    async def fake_lock_pipeline(_s: AsyncSession, pid: uuid.UUID) -> object:
        """记录工作流加锁顺序。Args: _s, pid。"""
        assert pid == rule.pipeline_id
        lock_events.append("pipeline")
        return object()

    async def fake_get_for_update(
        _s: AsyncSession, dep_id: uuid.UUID
    ) -> ModelingDeployment | None:
        """记录部署行锁顺序。Args: _s, dep_id。"""
        assert dep_id == deployment.id
        lock_events.append("deployment")
        return deployment

    async def fake_delete(_s: AsyncSession, row: ModelingDeployment) -> None:
        """记录删除的部署对象。Args: _s, row。"""
        deleted_rows.append(row)

    _patch_many(
        monkeypatch,
        [
            (deployment_service.deployment_crud, "get", fake_dep_get),
            (
                deployment_service.model_version_crud,
                "get",
                _fail_async("model_version_crud.get"),
            ),
            (
                deployment_service.model_version_crud,
                "get_for_deployment",
                _fail_async("get_for_deployment"),
            ),
            (
                deployment_service.query_crud,
                "api_key_counts",
                _fail_async("api_key_counts"),
            ),
            (
                deployment_service.api_key_crud,
                "list_by_deployment",
                fake_list_keys,
            ),
            (
                deployment_service.call_log_crud,
                "daily_counts",
                _async_returning([(NOW, 5, 1)]),
            ),
            (
                deployment_switch.switches,
                "list_switches",
                _async_returning([]),
            ),
        ],
    )

    session = _as_session()
    with pytest.raises(DeploymentNotFound):
        await deployment_service.require_deployment(session, uuid.uuid4())
    with pytest.raises(DeploymentKeysRetired):
        await deployment_service.create_key(
            session, deployment_id=deployment.id
        )
    assert len(await deployment_service.list_keys(session, deployment.id)) == 1
    assert list_key_calls == [deployment.id]
    stats = await deployment_service.daily_stats(session, deployment.id)
    assert [(item.total, item.failed) for item in stats] == [(5, 1)]
    page = await deployment_switch.list_switches(
        session, deployment.id, CursorListQuery()
    )
    assert page.items == []

    versions = deployment_service.model_version_crud
    deployments = deployment_service.deployment_crud
    deletions = deployment_service.deletion_crud
    _patch_many(
        monkeypatch,
        [
            (versions, "get_for_deployment", _async_returning(rule)),
            (deployment_service.pipeline_crud, "lock", fake_lock_pipeline),
            (deployments, "get_for_update", fake_get_for_update),
            (deletions, "has_pending_publication", _async_returning(False)),
            (
                deployment_service,
                "record_audit",
                lambda *_args, **_kwargs: None,
            ),
            (deployments, "delete", fake_delete),
        ],
    )
    await deployment_service.delete_deployment(session, deployment.id)
    assert (lock_events, deleted_rows) == (
        ["pipeline", "deployment"],
        [deployment],
    )


async def test_get_deployment_uses_count_query_and_exact_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 get_deployment 使用聚合计数和精确版本表并校验缺失版本。

    Args: monkeypatch。
    """
    rule = _make_version(is_rule=True)
    deployment = _make_deployment(rule)
    count_calls: list[list[uuid.UUID]] = []

    async def fake_counts(
        _s: AsyncSession, ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """记录聚合计数查询并返回固定密钥数量。Args: _s, ids。"""
        count_calls.append(ids)
        return {deployment.id: 3}

    stub = _StubSession({(ModelingRuleVersion, rule.id): rule})
    session = _as_session(stub)
    _patch_many(
        monkeypatch,
        [
            (
                deployment_service.deployment_crud,
                "get",
                _async_returning(deployment),
            ),
            (
                deployment_service.api_key_crud,
                "list_by_deployment",
                _fail_async("api_key_crud.list_by_deployment"),
            ),
            (deployment_service.query_crud, "api_key_counts", fake_counts),
        ],
    )

    out = await deployment_service.get_deployment(session, deployment.id)
    assert (out.id, out.model_version_id, out.key_count) == (
        deployment.id,
        rule.id,
        3,
    )
    assert (stub.get_calls, count_calls) == (
        [(ModelingRuleVersion, rule.id)],
        [[deployment.id]],
    )

    stub.store.clear()
    with pytest.raises(ModelVersionNotFound, match="模型版本不存在"):
        await deployment_service.get_deployment(session, deployment.id)


async def test_lock_deployment_reloads_version_after_concurrent_switch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证等锁期间并发换版后 lock_deployment 重新加载最新来源版本。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    version_old = _make_version(
        is_rule=True, pipeline_id=pipeline_id, version_number=1
    )
    version_new = _make_version(
        is_rule=True, pipeline_id=pipeline_id, version_number=2
    )
    stale_dep = _make_deployment(version_old, revision=1)
    switched_dep = _make_deployment(
        version_new, deployment_id=stale_dep.id, revision=2
    )
    stub = _StubSession(
        {
            (ModelingRuleVersion, version_old.id): version_old,
            (ModelingRuleVersion, version_new.id): version_new,
        }
    )
    session = _as_session(stub)
    locked_row: list[ModelingDeployment | None] = [switched_dep]

    async def fake_for_update(
        _s: AsyncSession, _id: uuid.UUID
    ) -> ModelingDeployment | None:
        """返回预设的锁后部署记录。Args: _s, _id。"""
        return locked_row[0]

    _patch_many(
        monkeypatch,
        [
            (
                deployment_service.deployment_crud,
                "get",
                _async_returning(stale_dep),
            ),
            (
                deployment_service.pipeline_crud,
                "lock",
                _async_returning(object()),
            ),
            (
                deployment_service.deployment_crud,
                "get_for_update",
                fake_for_update,
            ),
        ],
    )

    locked, fresh_version = await deployment_service.lock_deployment(
        session, stale_dep.id
    )
    assert (locked, fresh_version) == (switched_dep, version_new)
    assert stub.get_calls == [
        (ModelingRuleVersion, version_old.id),
        (ModelingRuleVersion, version_new.id),
    ]

    del stub.store[(ModelingRuleVersion, version_new.id)]
    with pytest.raises(ModelVersionNotFound):
        await deployment_service.lock_deployment(session, stale_dep.id)

    locked_row[0] = None
    with pytest.raises(DeploymentNotFound):
        await deployment_service.lock_deployment(session, stale_dep.id)

    stub.store.clear()
    with pytest.raises(ModelVersionNotFound):
        await deployment_service.lock_deployment(session, stale_dep.id)

    monkeypatch.setattr(
        deployment_service.deployment_crud, "get", _async_returning(None)
    )
    with pytest.raises(DeploymentNotFound):
        await deployment_service.lock_deployment(session, stale_dep.id)


async def test_update_switch_and_rollback_reuse_present_loaded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新、切换与回滚复用已加载版本且不触发冗余 get_deployment。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    version_one = _make_version(pipeline_id=pipeline_id, version_number=1)
    version_two = _make_version(pipeline_id=pipeline_id, version_number=2)
    deployment = _make_deployment(version_one, revision=1)
    added_switches: list[ModelingDeploymentSwitch] = []
    audits: list[str] = []

    async def fake_lock(
        _s: AsyncSession, _id: uuid.UUID
    ) -> tuple[ModelingDeployment, ModelVersion]:
        """返回当前部署与生效版本。Args: _s, _id。"""
        active = (
            version_one
            if deployment.effective_version_id == version_one.id
            else version_two
        )
        return deployment, active

    async def fake_active(
        _s: AsyncSession,
        ident: uuid.UUID,
        *,
        loaded: ModelVersion | None = None,
    ) -> ModelVersion:
        """按标识返回未归档目标版本。Args: _s, ident, loaded。"""
        del loaded
        return version_two if ident == version_two.id else version_one

    _patch_many(
        monkeypatch,
        [
            (deployment_service, "lock_deployment", fake_lock),
            (
                deployment_service,
                "get_deployment",
                _fail_async("deployment_service.get_deployment"),
            ),
            (
                deployment_service.query_crud,
                "api_key_counts",
                _async_returning({deployment.id: 2}),
            ),
            (deployment_version_change, "require_active_version", fake_active),
            (
                deployment_version_change.switches,
                "add_switch",
                lambda _s, row: added_switches.append(row),
            ),
            (
                deployment_version_change,
                "record_audit",
                lambda _s, _a, action, _t, _c: audits.append(action),
            ),
        ],
    )

    session = _as_session()
    renamed = await deployment_service.update_deployment(
        session, deployment.id, ModelDeploymentUpdateIn(name="新名称"), ACTOR
    )
    assert (renamed.name, renamed.revision, renamed.key_count) == (
        "新名称",
        2,
        2,
    )

    with pytest.raises(DeploymentRevisionConflict):
        await deployment_service.update_deployment(
            session,
            deployment.id,
            ModelDeploymentUpdateIn(model_version_id=version_two.id),
            ACTOR,
        )

    patched = await deployment_service.update_deployment(
        session,
        deployment.id,
        ModelDeploymentUpdateIn(
            expected_revision=2, model_version_id=version_two.id
        ),
        ACTOR,
    )
    assert (patched.model_version_id, patched.revision) == (version_two.id, 3)

    same = await deployment_switch.switch_deployment(
        session,
        deployment.id,
        DeploymentSwitchIn(
            expected_revision=3, model_version_id=version_two.id
        ),
        ACTOR,
    )
    assert (same.model_version_id, same.revision) == (version_two.id, 3)

    history = ModelingDeploymentSwitch(
        id=uuid.uuid4(),
        deployment_id=deployment.id,
        deployment_code=deployment.code,
        from_model_id=version_one.id,
        to_model_id=version_two.id,
        revision=3,
        is_signature_change_confirmed=False,
        created_by_name=ACTOR.name,
    )
    monkeypatch.setattr(
        deployment_switch.switches, "get_switch", _async_returning(history)
    )
    rolled = await deployment_switch.rollback_deployment(
        session,
        deployment.id,
        DeploymentRollbackIn(expected_revision=3, switch_id=history.id),
        ACTOR,
    )
    assert (rolled.model_version_id, rolled.revision, len(added_switches)) == (
        version_one.id,
        4,
        2,
    )
    assert audits == [
        "deployment_version_switched",
        "deployment_version_rolled_back",
    ]

    monkeypatch.setattr(
        deployment_version_change.model_version_crud,
        "get_for_deployment",
        _async_returning(None),
    )
    with pytest.raises(ModelVersionNotFound):
        await deployment_version_change.change_version(
            session,
            deployment,
            DeploymentSwitchIn(
                expected_revision=4, model_version_id=version_two.id
            ),
            ACTOR,
        )


async def test_create_and_switch_locked_error_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证锁定态创建与切换部署辅助函数的边界与冲突映射。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    version = _make_version(pipeline_id=pipeline_id)
    unservable = _make_version(pipeline_id=pipeline_id, is_servable=False)
    deployment = _make_deployment(version)
    session = _as_session()

    monkeypatch.setattr(
        deployment_switch.deployment_crud,
        "get_for_update",
        _async_returning(None),
    )
    with pytest.raises(DeploymentNotFound):
        await deployment_switch.switch_deployment_locked(
            session,
            deployment.id,
            DeploymentSwitchIn(
                expected_revision=1, model_version_id=version.id
            ),
            ACTOR,
        )

    _patch_many(
        monkeypatch,
        [
            (
                deployment_switch.deployment_crud,
                "get_for_update",
                _async_returning(deployment),
            ),
            (
                model_version_crud,
                "get_for_deployment",
                _async_returning(None),
            ),
        ],
    )
    with pytest.raises(ModelVersionNotFound):
        await deployment_switch.switch_deployment_locked(
            session,
            deployment.id,
            DeploymentSwitchIn(
                expected_revision=1, model_version_id=version.id
            ),
            ACTOR,
        )

    monkeypatch.setattr(
        deployment_service,
        "require_active_version",
        _async_returning(unservable),
    )
    with pytest.raises(ModelVersionUnservable):
        await deployment_service.create_deployment_locked(
            session,
            payload=ModelDeploymentCreateIn(
                code="dep-unservable",
                name="不可服务",
                model_version_id=unservable.id,
            ),
            actor=ACTOR,
            version=unservable,
            should_check_existing=False,
        )

    _patch_many(
        monkeypatch,
        [
            (
                deployment_service,
                "require_active_version",
                _async_returning(version),
            ),
            (
                deployment_service.deployment_crud,
                "for_pipeline",
                _async_returning([deployment]),
            ),
        ],
    )
    with pytest.raises(WorkflowDeploymentConflict):
        await deployment_service.create_deployment_locked(
            session,
            payload=ModelDeploymentCreateIn(
                code="dep-dup", name="重复部署", model_version_id=version.id
            ),
            actor=ACTOR,
            version=version,
            should_check_existing=True,
        )

    _patch_many(
        monkeypatch,
        [
            (
                deployment_service.deployment_crud,
                "for_pipeline",
                _async_returning([]),
            ),
            (deployment_service.deployment_crud, "add", lambda _s, row: row),
        ],
    )
    with pytest.raises(DeploymentCodeTaken):
        await deployment_service.create_deployment_locked(
            _as_session(
                _CodeConflictSession(
                    deployment_service.DEPLOYMENT_CODE_CONSTRAINT
                )
            ),
            payload=ModelDeploymentCreateIn(
                code="dep-taken", name="重名", model_version_id=version.id
            ),
            actor=ACTOR,
            version=version,
            should_check_existing=False,
        )
    with pytest.raises(IntegrityError):
        await deployment_service.create_deployment_locked(
            _as_session(_CodeConflictSession("ck_other")),
            payload=ModelDeploymentCreateIn(
                code="dep-err", name="其他错", model_version_id=version.id
            ),
            actor=ACTOR,
            version=version,
            should_check_existing=False,
        )
