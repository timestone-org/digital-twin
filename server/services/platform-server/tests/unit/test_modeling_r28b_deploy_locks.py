"""验证实例生命周期入口、部署创建与版本行锁的规范顺序和并发守卫契约。"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from lib.stream import StreamGroup, StreamLike
from platform_server.apps.modeling.crud import management_state
from platform_server.apps.modeling.errors import (
    InstanceNotFound,
    ModelVersionNotFound,
    ModelVersionUnservable,
)
from platform_server.apps.modeling.management_errors import ModelingArchived
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingInstance,
    ModelingModelVersion,
    ModelingRuleVersion,
    ModelVersion,
)
from platform_server.apps.modeling.schemas import (
    ModelDeploymentCreateIn,
    RunStartIn,
)
from platform_server.apps.modeling.schemas.template import (
    ModelingInstanceDeployIn,
)
from platform_server.apps.modeling.services import (
    deployment_service,
    instance_lifecycle,
    instance_service,
    management_guard,
    model_service,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.run_service import RunContext

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(
    user_id="u-r28b", name="测试用户", source_ip="127.0.0.1"
)  # 测试主体
TARGET_GROUP = StreamGroup(  # 测试队列目标
    stream="modeling:runs", group="modeling-workers", consumer="worker-1"
)


class _DummySession:
    """提供空刷新与会话信息字典的轻量异步会话替身。"""

    def __init__(self) -> None:
        """初始化会话状态字典。"""
        self.info: dict[str, Any] = {}

    async def flush(self) -> None:
        """模拟异步会话刷新。"""


def _dummy_session() -> AsyncSession:
    """构造轻量异步会话替身。"""
    return cast("AsyncSession", _DummySession())


def _run_ctx(*, can_publish: bool = False) -> RunContext:
    """构造发起运行所需的测试上下文。Args: can_publish。"""
    return RunContext(
        actor=ACTOR,
        stream=cast("StreamLike", object()),
        target=TARGET_GROUP,
        now=NOW,
        can_publish=can_publish,
    )


def _async_returning(value: object) -> Callable[..., Any]:
    """构造异步返回预设值的测试替身。Args: value。"""

    async def stub(*args: object, **kwargs: object) -> object:
        """忽略输入参数并返回预设结果。Args: args, kwargs。"""
        del args, kwargs
        return value

    return stub


def _fail_async(label: str) -> Callable[..., Any]:
    """构造被调用时立即断言失败的异步替身。Args: label。"""

    async def fail(*args: object, **kwargs: object) -> object:
        """断言该路径不应被执行。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError(f"unexpected call: {label}")

    return fail


def _make_instance(*, archived_at: datetime | None = None) -> ModelingInstance:
    """构造测试用模型实例 ORM 对象。Args: archived_at。"""
    return ModelingInstance(
        id=uuid.uuid4(),
        template_id=uuid.uuid4(),
        revision=1,
        archived_at=archived_at,
        created_at=NOW,
        updated_at=NOW,
    )


def _make_version(
    *,
    is_rule: bool,
    pipeline_id: uuid.UUID,
    is_servable: bool = True,
    archived_at: datetime | None = None,
    version_id: uuid.UUID | None = None,
) -> ModelVersion:
    """构造训练模型或规则版本 ORM 实例。

    Args: is_rule, pipeline_id, is_servable, archived_at, version_id。
    """
    common: dict[str, Any] = {
        "id": version_id or uuid.uuid4(),
        "pipeline_id": pipeline_id,
        "run_id": uuid.uuid4(),
        "version": 1,
        "name": "规则版" if is_rule else "回归版",
        "algo": "energy_rules" if is_rule else "linear_regression",
        "task": "rule_calculation" if is_rule else "regression",
        "servable": is_servable,
        "serving_channel": "json",
        "unservable_reason": None if is_servable else "不可服务",
        "serving_json": {},
        "feature_keys": ["温度"],
        "signature_json": {},
        "target_key": None if is_rule else "能耗",
        "metrics_json": {},
        "fingerprint_json": {},
        "description": None,
        "archived_at": archived_at,
        "created_by": ACTOR.user_id,
        "created_by_name": ACTOR.name,
        "created_at": NOW,
    }
    cls = ModelingRuleVersion if is_rule else ModelingModelVersion
    return cls(**common)


async def test_require_active_instance_returns_row_and_rejects_archived(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 require_active_instance 返回实例记录或空值并拒绝归档实例。

    Args: monkeypatch。
    """
    active = _make_instance(archived_at=None)
    archived = _make_instance(archived_at=NOW)
    rows = {active.id: active, archived.id: archived}

    async def fake_lock(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingInstance | None:
        """按标识返回实例记录。Args: _session, identity。"""
        return rows.get(identity)

    monkeypatch.setattr(
        management_guard.management_state, "lock_instance", fake_lock
    )
    session = _dummy_session()
    assert (
        await management_guard.require_active_instance(session, uuid.uuid4())
        is None
    )
    assert (
        await management_guard.require_active_instance(session, active.id)
        is active
    )
    with pytest.raises(ModelingArchived, match="模型实例已归档，请先恢复"):
        await management_guard.require_active_instance(session, archived.id)


async def test_train_instance_uses_lightweight_get_and_preserves_404_before_403(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 train_instance 使用主键查存并在无发布权限前先返回 404。

    Args: monkeypatch。
    """
    instance = _make_instance()
    get_calls: list[uuid.UUID] = []
    started: list[uuid.UUID] = []
    fake_run_out = object()

    async def fake_get(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingInstance | None:
        """记录轻量主键查询。Args: _session, identity。"""
        get_calls.append(identity)
        return instance if identity == instance.id else None

    async def fake_start_run(
        _session: AsyncSession,
        *,
        pipeline_id: uuid.UUID,
        payload: RunStartIn,
        context: RunContext,
    ) -> object:
        """记录转发给 start_run 的工作流标识。

        Args: _session, pipeline_id, payload, context。
        """
        del payload, context
        started.append(pipeline_id)
        return fake_run_out

    patch = monkeypatch.setattr
    patch(instance_lifecycle.instances, "get", fake_get)
    patch(
        instance_lifecycle.instances,
        "record",
        _fail_async("instances.record"),
    )
    patch(
        instance_service,
        "require_instance",
        _fail_async("instance_service.require_instance"),
    )

    session = _dummy_session()
    missing_id = uuid.uuid4()
    with pytest.raises(InstanceNotFound, match="模型实例不存在"):
        await instance_lifecycle.train_instance(
            session,
            missing_id,
            RunStartIn(auto_publish=True),
            _run_ctx(can_publish=False),
        )

    patch(instance_lifecycle.run_service, "start_run", fake_start_run)
    result = await instance_lifecycle.train_instance(
        session, instance.id, RunStartIn(), _run_ctx()
    )
    assert result is fake_run_out
    assert get_calls == [missing_id, instance.id]
    assert started == [instance.id]


async def test_deploy_instance_uses_require_version_and_guards_before_locking(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 deploy_instance 使用轻量版本查询且加锁前拒绝跨实例或不可服务版本。

    Args: monkeypatch。
    """
    instance = _make_instance()
    foreign = _make_version(is_rule=False, pipeline_id=uuid.uuid4())
    unservable = _make_version(
        is_rule=False, pipeline_id=instance.id, is_servable=False
    )
    servable_rule = _make_version(
        is_rule=True, pipeline_id=instance.id, is_servable=True
    )
    versions = {
        foreign.id: foreign,
        unservable.id: unservable,
        servable_rule.id: servable_rule,
    }
    created_calls: list[ModelVersion | None] = []
    audits: list[tuple[str, uuid.UUID]] = []
    fake_deployment = type("_DeploymentStub", (), {"id": uuid.uuid4()})()

    async def fake_instance_get(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingInstance | None:
        """返回测试实例记录。Args: _session, identity。"""
        return instance if identity == instance.id else None

    async def fake_require_version(
        _session: AsyncSession, version_id: uuid.UUID
    ) -> ModelVersion:
        """按标识返回预设模型版本。Args: _session, version_id。"""
        row = versions.get(version_id)
        if row is None:
            raise ModelVersionNotFound("模型版本不存在")
        return row

    async def fake_create_deployment(
        _session: AsyncSession,
        *,
        payload: ModelDeploymentCreateIn,
        actor: Actor,
        loaded_version: ModelVersion | None = None,
    ) -> object:
        """记录预加载版本并返回模拟部署。

        Args: _session, payload, actor, loaded_version。
        """
        del payload, actor
        created_calls.append(loaded_version)
        return fake_deployment

    def capture_audit(
        _s: AsyncSession,
        _a: Actor,
        action: str,
        target: uuid.UUID,
        _c: object,
    ) -> None:
        """记录部署审计事件。Args: _s, _a, action, target, _c。"""
        audits.append((action, target))

    patch = monkeypatch.setattr
    patch(instance_lifecycle.instances, "get", fake_instance_get)
    patch(
        instance_lifecycle.instances,
        "record",
        _fail_async("instances.record"),
    )
    patch(
        model_service, "get_version", _fail_async("model_service.get_version")
    )
    patch(instance_lifecycle, "require_version", fake_require_version)
    patch(
        instance_lifecycle.deployment_service,
        "create_deployment",
        _fail_async("create_deployment"),
    )
    patch(instance_lifecycle, "record_audit", capture_audit)

    session = _dummy_session()
    with pytest.raises(InstanceNotFound, match="模型实例不存在"):
        await instance_lifecycle.deploy_instance(
            session,
            uuid.uuid4(),
            ModelingInstanceDeployIn(
                model_version_id=servable_rule.id,
                code="svc-missing",
                name="缺失实例",
            ),
            ACTOR,
        )

    for bad in (foreign, unservable):
        with pytest.raises(
            ModelVersionUnservable, match="请选择本模型实例下可部署的模型版本"
        ):
            await instance_lifecycle.deploy_instance(
                session,
                instance.id,
                ModelingInstanceDeployIn(
                    model_version_id=bad.id, code="svc-bad", name="非法部署"
                ),
                ACTOR,
            )

    patch(
        instance_lifecycle.deployment_service,
        "create_deployment",
        fake_create_deployment,
    )
    result = await instance_lifecycle.deploy_instance(
        session,
        instance.id,
        ModelingInstanceDeployIn(
            model_version_id=servable_rule.id, code="svc-rule", name="规则部署"
        ),
        ACTOR,
    )
    assert result is fake_deployment
    assert created_calls == [servable_rule]
    assert audits == [("instance_deployed", instance.id)]


async def test_lock_version_targets_exact_table_with_lock_flags() -> None:
    """验证 lock_version 携带预加载提示时单次锁定精确表并保留行锁选项。"""
    pid = uuid.uuid4()
    trained = _make_version(is_rule=False, pipeline_id=pid)
    rule = _make_version(is_rule=True, pipeline_id=pid)
    missing_rule = _make_version(is_rule=True, pipeline_id=pid)
    missing_trained = _make_version(is_rule=False, pipeline_id=pid)
    calls: list[tuple[type[object], uuid.UUID, bool, bool]] = []
    store: dict[tuple[type[object], uuid.UUID], object] = {
        (ModelingModelVersion, trained.id): trained,
        (ModelingRuleVersion, rule.id): rule,
    }

    class _SpySession:
        """记录 session.get 目标表与锁参数的会话替身。"""

        async def get(
            self,
            entity: type[object],
            ident: uuid.UUID,
            **kwargs: object,
        ) -> object | None:
            """记录加锁查询并返回预设版本。Args: entity, ident, kwargs。"""
            calls.append(
                (
                    entity,
                    ident,
                    bool(kwargs.get("with_for_update", False)),
                    bool(kwargs.get("populate_existing", False)),
                )
            )
            return store.get((entity, ident))

    spy = cast("AsyncSession", _SpySession())

    assert (
        await management_state.lock_version(spy, rule.id, loaded=rule) is rule
    )
    assert calls == [(ModelingRuleVersion, rule.id, True, True)]

    calls.clear()
    assert (
        await management_state.lock_version(spy, trained.id, loaded=trained)
        is trained
    )
    assert calls == [(ModelingModelVersion, trained.id, True, True)]

    calls.clear()
    assert (
        await management_state.lock_version(
            spy, missing_trained.id, loaded=missing_trained
        )
        is None
    )
    assert calls == [(ModelingModelVersion, missing_trained.id, True, True)]

    calls.clear()
    assert (
        await management_state.lock_version(
            spy, missing_rule.id, loaded=missing_rule
        )
        is None
    )
    assert calls == [(ModelingRuleVersion, missing_rule.id, True, True)]

    calls.clear()
    assert await management_state.lock_version(spy, rule.id) is rule
    assert calls == [
        (ModelingModelVersion, rule.id, True, True),
        (ModelingRuleVersion, rule.id, True, True),
    ]

    compiled_rule = str(
        select(ModelingRuleVersion)
        .where(ModelingRuleVersion.id == rule.id)
        .with_for_update()
        .compile(dialect=postgresql.dialect())
    )
    assert "modeling_rule_versions" in compiled_rule
    assert "FOR UPDATE" in compiled_rule


async def test_create_deployment_and_guard_preserve_lock_order_and_toctou(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建部署与版本守卫保持规范加锁顺序及锁后归档与删除检测。

    Args: monkeypatch。
    """
    pid = uuid.uuid4()
    rule_ver = _make_version(is_rule=True, pipeline_id=pid)
    archived_ver = _make_version(
        is_rule=True, pipeline_id=pid, archived_at=NOW, version_id=rule_ver.id
    )
    events: list[str] = []
    locked_result: list[ModelVersion | None] = [rule_ver]
    received_loaded: list[ModelVersion | None] = []
    crud_get_calls: list[uuid.UUID] = []

    async def fake_crud_get(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelVersion | None:
        """记录模型版本初始读取。Args: _session, identity。"""
        crud_get_calls.append(identity)
        return rule_ver if identity == rule_ver.id else None

    async def fake_lock_pipe(
        _session: AsyncSession, identity: uuid.UUID
    ) -> object:
        """记录工作流行锁步骤。Args: _session, identity。"""
        assert identity == pid
        events.append("pipeline")
        return object()

    async def fake_lock_inst(
        _session: AsyncSession, identity: uuid.UUID
    ) -> None:
        """记录实例行锁步骤。Args: _session, identity。"""
        assert identity == pid
        events.append("instance")

    async def fake_lock_ver(
        _session: AsyncSession,
        identity: uuid.UUID,
        *,
        loaded: ModelVersion | None = None,
    ) -> ModelVersion | None:
        """记录版本行锁步骤与预加载提示。Args: _session, identity, loaded。"""
        assert identity == rule_ver.id
        events.append("version")
        received_loaded.append(loaded)
        return locked_result[0]

    def fake_add_dep(
        _session: AsyncSession, row: ModelingDeployment
    ) -> ModelingDeployment:
        """为新建部署补齐标识与时间戳。Args: _session, row。"""
        row.id, row.is_enabled = uuid.uuid4(), True
        row.created_at = row.updated_at = NOW
        return row

    patch = monkeypatch.setattr
    patch(deployment_service.model_version_crud, "get", fake_crud_get)
    patch(management_guard.model_version_crud, "get", fake_crud_get)
    patch(deployment_service.pipeline_crud, "lock", fake_lock_pipe)
    patch(management_guard.management_state, "lock_instance", fake_lock_inst)
    patch(management_guard.management_state, "lock_version", fake_lock_ver)
    patch(
        deployment_service.deployment_crud,
        "for_pipeline",
        _async_returning([]),
    )
    patch(deployment_service.deployment_crud, "add", fake_add_dep)

    session = _dummy_session()
    payload = ModelDeploymentCreateIn(
        code="svc-order", name="顺序测试", model_version_id=rule_ver.id
    )

    deployed = await deployment_service.create_deployment(
        session, payload=payload, actor=ACTOR, loaded_version=rule_ver
    )
    assert deployed.model_version_id == rule_ver.id
    assert crud_get_calls == []
    assert events == ["pipeline", "instance", "version"]
    assert received_loaded == [rule_ver]

    events.clear()
    received_loaded.clear()
    deployed_default = await deployment_service.create_deployment(
        session, payload=payload, actor=ACTOR
    )
    assert deployed_default.model_version_id == rule_ver.id
    assert crud_get_calls == [rule_ver.id]
    assert events == ["pipeline", "instance", "version"]
    assert received_loaded == [rule_ver]

    events.clear()
    locked_result[0] = archived_ver
    with pytest.raises(ModelingArchived, match="模型版本已归档，请先恢复"):
        await deployment_service.create_deployment(
            session, payload=payload, actor=ACTOR, loaded_version=rule_ver
        )
    assert events == ["pipeline", "instance", "version"]

    events.clear()
    locked_result[0] = None
    with pytest.raises(ModelVersionNotFound, match="模型版本不存在"):
        await management_guard.require_active_version(
            session, rule_ver.id, loaded=rule_ver
        )
    assert events == ["instance", "version"]

    with pytest.raises(ModelVersionNotFound, match="模型版本不存在"):
        await management_guard.require_active_version(session, uuid.uuid4())
