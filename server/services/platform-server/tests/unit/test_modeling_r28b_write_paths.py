"""验证建模写路径的行锁去重、快速失败、内存拼装及删除锁复用契约。"""

import uuid
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy import (
    CheckConstraint,
    DefaultClause,
    MetaData,
    Table,
    event,
    text,
)
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.auth import CallerContext
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.modeling.canvas_protocol import canvas_format
from platform_server.apps.modeling.crud import template as template_crud
from platform_server.apps.modeling.crud.template import InstanceRecord
from platform_server.apps.modeling.errors import (
    InstanceNotFound,
    PipelineNotFound,
)
from platform_server.apps.modeling.management_errors import ModelingArchived
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingInstance,
    ModelingModelVersion,
    ModelingNodeRun,
    ModelingPipeline,
    ModelingPipelineFolder,
    ModelingRuleVersion,
    ModelingRun,
    ModelingTemplate,
    ModelingVersionFolder,
)
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
)
from platform_server.apps.modeling.schemas import PipelineGraph, RunStartIn
from platform_server.apps.modeling.schemas.deletion import DeletionTarget
from platform_server.apps.modeling.schemas.schedule import ModelingScheduleIn
from platform_server.apps.modeling.schemas.template import (
    ModelingConfiguration,
    ModelingInstanceConfigureIn,
    ModelingInstanceCreateIn,
    ModelingTemplateCreateIn,
)
from platform_server.apps.modeling.services import (
    deletion,
    graph_revision,
    instance_service,
    pipeline_service,
    run_service,
    schedule_service,
    template_service,
)
from platform_server.apps.modeling.services.deletion import DeletionContext
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.run_service import RunContext
from unit.modeling_fakes import linear_graph

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(
    user_id="u-r28b", name="测试用户", source_ip="127.0.0.1"
)  # 测试主体
CALLER = CallerContext(  # 测试调用主体
    user_id=uuid.UUID("0198f200-0000-7000-8000-000000000001"),
    username="测试用户",
    role="admin",
    permissions=frozenset(
        {"modeling:manage", "modeling:run", "modeling:publish"}
    ),
)
TARGET_GROUP = StreamGroup(  # 测试队列目标
    stream="modeling:runs", group="modeling-workers", consumer="worker-1"
)
SQLITE_TABLES: tuple[Table, ...] = (  # 单元测试内存库建表清单
    cast("Table", ModelingPipelineFolder.__table__),
    cast("Table", ModelingVersionFolder.__table__),
    cast("Table", ModelingPipeline.__table__),
    cast("Table", ModelingTemplate.__table__),
    cast("Table", ModelingInstance.__table__),
    cast("Table", ModelingConfigurationAudit.__table__),
    cast("Table", ModelingRun.__table__),
    cast("Table", ModelingNodeRun.__table__),
    cast("Table", ModelingModelVersion.__table__),
    cast("Table", ModelingRuleVersion.__table__),
    cast("Table", ModelingDeployment.__table__),
)


class _DummySession:
    """提供空刷新与会话信息字典的轻量异步会话替身。"""

    def __init__(self) -> None:
        """初始化会话状态字典。"""
        self.info: dict[str, Any] = {}
        self.added: list[object] = []

    def add(self, row: object) -> None:
        """记录待持久化的对象。Args: row。"""
        self.added.append(row)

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


def _noop(*args: object, **kwargs: object) -> None:
    """忽略全部参数的空操作函数。Args: args, kwargs。"""
    del args, kwargs


def _make_pipeline(
    code: str,
    graph: PipelineGraph,
    *,
    identity: uuid.UUID | None = None,
    has_timestamps: bool = True,
) -> ModelingPipeline:
    """构造测试用工作流 ORM 对象。

    Args: code, graph, identity, has_timestamps。
    """
    extra: dict[str, Any] = {}
    if identity is not None:
        extra["id"] = identity
    if has_timestamps:
        extra["created_at"] = NOW
        extra["updated_at"] = NOW
    return ModelingPipeline(
        code=code,
        name="测试工作流",
        description="说明",
        graph_json=graph.model_dump(mode="json"),
        source_table_codes=["energy_h"],
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
        **extra,
    )


def _make_template(
    pipeline_id: uuid.UUID,
    graph: PipelineGraph,
    *,
    identity: uuid.UUID | None = None,
    has_timestamps: bool = True,
) -> ModelingTemplate:
    """构造测试用模板 ORM 对象。

    Args: pipeline_id, graph, identity, has_timestamps。
    """
    extra: dict[str, Any] = {}
    if identity is not None:
        extra["id"] = identity
    if has_timestamps:
        extra["created_at"] = NOW
        extra["updated_at"] = NOW
    return ModelingTemplate(
        pipeline_id=pipeline_id,
        code="tpl-code",
        name="基础模板",
        description="说明",
        version=1,
        graph_json=graph.model_dump(mode="json"),
        is_enabled=True,
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
        **extra,
    )


def _sample_record(*, archived_at: datetime | None = None) -> InstanceRecord:
    """构造完整模型实例聚合记录。Args: archived_at。"""
    frozen = graph_revision.frozen_graph(linear_graph())
    pid, tid = uuid.uuid4(), uuid.uuid4()
    pipeline = _make_pipeline("inst-code", frozen, identity=pid)
    template = _make_template(pid, frozen, identity=tid)
    instance = ModelingInstance(
        id=pid,
        template_id=tid,
        revision=2,
        archived_at=archived_at,
        created_at=NOW,
        updated_at=NOW,
    )
    return InstanceRecord(instance, pipeline, template, None, None)


def _sqlite_metadata() -> MetaData:
    """将建模核心表复制到兼容 SQLite 的元数据对象中。"""
    metadata = MetaData()
    for table in SQLITE_TABLES:
        copied = table.to_metadata(metadata)
        for constraint in list(copied.constraints):
            if isinstance(constraint, CheckConstraint):
                copied.constraints.remove(constraint)
        for column in copied.columns:
            default = column.server_default
            if isinstance(default, DefaultClause) and "::" in str(default.arg):
                column.server_default = DefaultClause(text("'{}'"))
    return metadata


@asynccontextmanager
async def _modeling_sqlite_session() -> (
    AsyncGenerator[tuple[AsyncSession, list[str]], None]
):
    """创建包含建模核心表与 SQL 记录器的内存 SQLite 异步会话。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )
    executed: list[str] = []

    def on_before_cursor(
        _conn: object,
        _cursor: object,
        statement: str,
        _params: object,
        _context: object,
        _is_many: bool,
    ) -> None:
        """收集底层执行的每条 SQL 文本。

        Args: _conn, _cursor, statement, _params, _context, _is_many。
        """
        executed.append(statement)

    async with engine.begin() as conn:
        await conn.run_sync(_sqlite_metadata().create_all)
    event.listen(engine.sync_engine, "before_cursor_execute", on_before_cursor)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with maker() as session:
            yield session, executed
    finally:
        await engine.dispose()


def test_template_crud_drops_duplicate_row_lock_helpers() -> None:
    """验证模板数据访问层已移除重复的工作流与实例行锁函数。"""
    assert not hasattr(template_crud, "lock_pipeline")
    assert not hasattr(template_crud.instances, "lock")


async def test_template_and_schedule_services_use_canonical_pipeline_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模板发布与定时规则保存均改用规范的 pipeline_crud.lock。

    Args: monkeypatch。
    """
    locked_ids: list[uuid.UUID] = []
    pid, missing_id = uuid.uuid4(), uuid.uuid4()
    pipeline = _make_pipeline("wf-canonical", linear_graph(), identity=pid)

    async def fake_lock(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingPipeline | None:
        """记录加锁标识并按标识返回工作流。Args: _session, identity。"""
        locked_ids.append(identity)
        return pipeline if identity == pid else None

    def fake_add_tpl(
        _session: AsyncSession, row: ModelingTemplate
    ) -> ModelingTemplate:
        """为新建模板补齐标识与时间戳。Args: _session, row。"""
        row.id, row.is_enabled = uuid.uuid4(), True
        row.created_at = row.updated_at = NOW
        return row

    patch = monkeypatch.setattr
    patch(template_service.pipeline_crud, "lock", fake_lock)
    patch(template_service.templates, "next_version", _async_returning(1))
    patch(template_service.templates, "add", fake_add_tpl)
    patch(template_service, "record_audit", _noop)
    patch(schedule_service.pipeline_crud, "lock", fake_lock)
    patch(schedule_service.schedules, "clock", _async_returning(NOW))
    patch(schedule_service.schedules, "get", _async_returning(None))
    patch(schedule_service, "require_active_instance", _async_returning(None))
    patch(schedule_service, "record_audit", _noop)

    session = _dummy_session()
    with pytest.raises(PipelineNotFound):
        await template_service.create_template(
            session,
            ModelingTemplateCreateIn(pipeline_id=missing_id, name="缺失"),
            ACTOR,
        )
    created = await template_service.create_template(
        session,
        ModelingTemplateCreateIn(pipeline_id=pid, name="有效模板"),
        ACTOR,
    )
    assert created.pipeline_id == pid

    with pytest.raises(PipelineNotFound):
        await schedule_service.save_schedule(
            session,
            missing_id,
            ModelingScheduleIn(is_enabled=False, expected_revision=0),
            CALLER,
        )
    saved = await schedule_service.save_schedule(
        session,
        pid,
        ModelingScheduleIn(is_enabled=True, expected_revision=0),
        CALLER,
    )
    assert saved.pipeline_id == pid
    assert locked_ids == [missing_id, pid, missing_id, pid]


async def test_configure_instance_locks_once_and_rejects_archived(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证配置实例仅执行一次实例行锁并在锁后拦截已归档实例。

    Args: monkeypatch。
    """
    archived = _sample_record(archived_at=NOW)
    active = _sample_record(archived_at=None)
    records = {archived.instance.id: archived, active.instance.id: active}
    lock_events: list[tuple[str, uuid.UUID]] = []

    async def fake_lock_pipe(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingPipeline | None:
        """记录工作流行锁调用。Args: _session, identity。"""
        lock_events.append(("pipeline", identity))
        rec = records.get(identity)
        return rec.pipeline if rec else None

    async def fake_lock_inst(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingInstance | None:
        """记录实例行锁调用。Args: _session, identity。"""
        lock_events.append(("instance", identity))
        rec = records.get(identity)
        return rec.instance if rec else None

    async def fake_record(
        _session: AsyncSession, identity: uuid.UUID
    ) -> InstanceRecord | None:
        """返回预设的实例聚合记录。Args: _session, identity。"""
        return records.get(identity)

    patch = monkeypatch.setattr
    patch(instance_service.pipeline_crud, "lock", fake_lock_pipe)
    patch(instance_service.management_state, "lock_instance", fake_lock_inst)
    patch(instance_service.instances, "record", fake_record)
    patch(instance_service.run_crud, "active_of", _async_returning(None))
    patch(instance_service, "record_audit", _noop)

    session = _dummy_session()
    missing_id = uuid.uuid4()
    with pytest.raises(InstanceNotFound):
        await instance_service.lock_instance(session, missing_id)
    assert lock_events == [("pipeline", missing_id), ("instance", missing_id)]

    payload = ModelingInstanceConfigureIn(
        expected_revision=2,
        configuration=ModelingConfiguration(
            nodes={item.id: dict(item.config) for item in linear_graph().nodes}
        ),
    )
    lock_events.clear()
    with pytest.raises(ModelingArchived, match="模型实例已归档，请先恢复"):
        await instance_service.configure_instance(
            session, archived.instance.id, payload, ACTOR
        )
    assert lock_events == [
        ("pipeline", archived.instance.id),
        ("instance", archived.instance.id),
    ]

    lock_events.clear()
    updated = await instance_service.configure_instance(
        session, active.instance.id, payload, ACTOR
    )
    assert updated.revision == 3
    assert lock_events == [
        ("pipeline", active.instance.id),
        ("instance", active.instance.id),
    ]


async def test_start_run_fails_fast_when_pipeline_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缺失工作流时 start_run 立即失败且跳过后续查询。Args: monkeypatch。"""
    patch = monkeypatch.setattr
    patch(run_service.pipeline_crud, "lock", _async_returning(None))
    patch(
        run_service.run_crud,
        "pending_publication_of",
        _fail_async("pending_publication_of"),
    )
    patch(
        run_service,
        "require_active_instance",
        _fail_async("require_active_instance"),
    )
    patch(
        run_service.deployment_crud,
        "for_pipeline",
        _fail_async("deployment_crud.for_pipeline"),
    )
    patch(run_service, "get_run", _fail_async("get_run"))

    with pytest.raises(PipelineNotFound, match="流水线不存在"):
        await run_service.start_run(
            _dummy_session(),
            pipeline_id=uuid.uuid4(),
            payload=RunStartIn(),
            context=_run_ctx(),
        )


@pytest.mark.parametrize(
    "is_instance", [False, True], ids=["plain", "instance"]
)
async def test_start_run_builds_run_out_directly_matching_get_run(
    monkeypatch: pytest.MonkeyPatch, is_instance: bool
) -> None:
    """验证 start_run 跳过 get_run 且直接拼装结果与 get_run 逐字段一致。

    Args: monkeypatch, is_instance。
    """
    graph = linear_graph()
    async with _modeling_sqlite_session() as (session, executed):
        pipeline = _make_pipeline(
            f"wf-run-{is_instance}", graph, has_timestamps=False
        )
        session.add(pipeline)
        await session.flush()
        if is_instance:
            template = _make_template(pipeline.id, graph, has_timestamps=False)
            session.add(template)
            await session.flush()
            session.add(
                ModelingInstance(
                    id=pipeline.id, template_id=template.id, revision=1
                )
            )
            await session.flush()

        real_get_run = run_service.get_run
        patch = monkeypatch.setattr
        patch(run_service, "get_run", _fail_async("get_run"))
        patch(
            run_service.node_run_crud,
            "list_by_run",
            _fail_async("node_run_crud.list_by_run"),
        )
        patch(
            run_service.query_crud,
            "instance_ids",
            _fail_async("query_crud.instance_ids"),
        )
        patch(
            run_service.query_crud,
            "published_versions",
            _fail_async("query_crud.published_versions"),
        )

        executed.clear()
        with canvas_format("1.1"):
            created = await run_service.start_run(
                session,
                pipeline_id=pipeline.id,
                payload=RunStartIn(auto_publish=True, is_keeping_frames=True),
                context=_run_ctx(can_publish=True),
            )
        assert executed[-1].startswith("INSERT INTO")
        assert "modeling_node_runs" not in "\n".join(executed)
        assert created.nodes == []
        assert created.published_version_id is None
        assert created.instance_id == (pipeline.id if is_instance else None)
        assert created.created_at is not None

        monkeypatch.undo()
        with canvas_format("1.1"):
            reloaded = await real_get_run(session, created.id)
        assert created.model_dump(mode="json") == reloaded.model_dump(
            mode="json"
        )


async def test_create_instance_builds_response_in_memory_matching_get_instance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建实例跳过六表关联回查且响应与 get_instance 逐字节一致。

    Args: monkeypatch。
    """
    graph = graph_revision.frozen_graph(linear_graph())
    async with _modeling_sqlite_session() as (session, executed):
        source = _make_pipeline("tpl-origin", graph, has_timestamps=False)
        session.add(source)
        await session.flush()
        template = _make_template(source.id, graph, has_timestamps=False)
        session.add(template)
        await session.flush()

        patch = monkeypatch.setattr
        patch(
            instance_service.instances,
            "record",
            _fail_async("instances.record"),
        )
        patch(
            instance_service,
            "require_instance",
            _fail_async("require_instance"),
        )

        executed.clear()
        created_default = await instance_service.create_instance(
            session,
            ModelingInstanceCreateIn(
                template_id=template.id,
                code="inst-default",
                name="默认实例",
                description="备注",
            ),
            ACTOR,
        )
        created_cfg = await instance_service.create_instance(
            session,
            ModelingInstanceCreateIn(
                template_id=template.id,
                code="inst-configured",
                name="配置实例",
                configuration=ModelingConfiguration(
                    nodes={item.id: dict(item.config) for item in graph.nodes}
                ),
            ),
            ACTOR,
        )
        assert not any("JOIN" in stmt.upper() for stmt in executed)

        monkeypatch.undo()
        assert created_default.model_dump(mode="json") == (
            await instance_service.get_instance(session, created_default.id)
        ).model_dump(mode="json")
        assert created_cfg.model_dump(mode="json") == (
            await instance_service.get_instance(session, created_cfg.id)
        ).model_dump(mode="json")


async def test_remove_pipeline_sentinel_controls_instance_locking(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 remove_pipeline 仅在未传入已锁实例时执行实例加锁。

    Args: monkeypatch。
    """
    record = _sample_record()
    lock_calls: list[uuid.UUID] = []
    deleted_instances: list[ModelingInstance] = []
    deleted_pipelines: list[ModelingPipeline] = []
    audits: list[ModelingConfigurationAudit] = []

    async def fake_lock_inst(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingInstance | None:
        """记录默认路径触发的实例加锁。Args: _session, identity。"""
        lock_calls.append(identity)
        return record.instance

    async def fake_del_inst(
        _session: AsyncSession, row: ModelingInstance
    ) -> None:
        """记录被删除的实例。Args: _session, row。"""
        deleted_instances.append(row)

    async def fake_del_pipe(
        _session: AsyncSession, row: ModelingPipeline
    ) -> None:
        """记录被删除的工作流。Args: _session, row。"""
        deleted_pipelines.append(row)

    def capture_audit(
        _session: AsyncSession, row: ModelingConfigurationAudit
    ) -> None:
        """收集配置审计记录。Args: _session, row。"""
        audits.append(row)

    patch = monkeypatch.setattr
    patch(pipeline_service.management_state, "lock_instance", fake_lock_inst)
    patch(pipeline_service.instances, "delete", fake_del_inst)
    patch(pipeline_service.templates, "detach_pipeline", _async_returning([]))
    patch(pipeline_service, "add_audit", capture_audit)
    patch(pipeline_service.pipeline_crud, "delete", fake_del_pipe)
    patch(
        pipeline_service.pipeline_crud,
        "lock",
        _async_returning(record.pipeline),
    )
    patch(pipeline_service.run_crud, "active_of", _async_returning(None))
    patch(
        pipeline_service.run_crud,
        "pending_publication_of",
        _async_returning(None),
    )
    patch(
        pipeline_service.model_version_crud,
        "count_of_pipeline",
        _async_returning(0),
    )
    patch(pipeline_service.run_crud, "ids_of_pipeline", _async_returning([]))
    patch(pipeline_service.artifact_cleanup, "enqueue", _async_returning(None))

    session = _dummy_session()
    await pipeline_service.remove_pipeline(
        session, record.pipeline, ACTOR, locked_instance=None
    )
    assert lock_calls == []
    assert deleted_instances == []
    assert audits[-1].before_json is not None
    assert audits[-1].before_json["instance_template_id"] is None

    await pipeline_service.remove_pipeline(
        session, record.pipeline, ACTOR, locked_instance=record.instance
    )
    assert lock_calls == []
    assert deleted_instances == [record.instance]
    assert audits[-1].before_json is not None
    assert audits[-1].before_json["instance_template_id"] == str(
        record.instance.template_id
    )

    await pipeline_service.delete_pipeline(session, record.pipeline.id, ACTOR)
    assert lock_calls == [record.pipeline.id]
    assert len(deleted_instances) == 2
    assert len(deleted_pipelines) == 3


@pytest.mark.parametrize(
    "has_instance", [False, True], ids=["plain-pipeline", "instance-pipeline"]
)
async def test_deletion_execute_locks_instance_once_and_passes_to_remove(
    monkeypatch: pytest.MonkeyPatch, has_instance: bool
) -> None:
    """验证 deletion.execute 仅锁定实例一次并透传给 remove_pipeline。

    Args: monkeypatch, has_instance。
    """
    record = _sample_record()
    target = DeletionTarget("pipeline", record.pipeline.id)
    instance_locks: list[uuid.UUID] = []
    deleted_instances: list[ModelingInstance] = []

    async def fake_lock_inst(
        _session: AsyncSession, identity: uuid.UUID
    ) -> ModelingInstance | None:
        """记录实例行锁调用次数。Args: _session, identity。"""
        instance_locks.append(identity)
        return record.instance if has_instance else None

    async def fake_del_inst(
        _session: AsyncSession, row: ModelingInstance
    ) -> None:
        """记录被清理的模型实例。Args: _session, row。"""
        deleted_instances.append(row)

    empty_items = _async_returning([])
    patch = monkeypatch.setattr
    patch(deletion, "require_pipeline", _async_returning(record.pipeline))
    patch(deletion.pipeline_crud, "lock", _async_returning(record.pipeline))
    patch(deletion.management_state, "lock_instance", fake_lock_inst)
    patch(pipeline_service.management_state, "lock_instance", fake_lock_inst)
    patch(deletion.deletion_crud, "runs", empty_items)
    patch(deletion.deletion_crud, "version_ids", empty_items)
    patch(deletion.deletion_crud, "deployments", empty_items)
    patch(deletion.deletion_crud, "switch_ids", empty_items)
    patch(
        deletion.deletion_crud,
        "has_pending_publication",
        _async_returning(False),
    )
    patch(deletion.deletion_crud, "formula_codes", empty_items)
    patch(deletion.schedule, "get", _async_returning(None))
    patch(deletion, "has_workflow_version_bindings", _async_returning(False))
    patch(deletion.deletion_crud, "delete_related", _async_returning(None))
    patch(pipeline_service.instances, "delete", fake_del_inst)
    patch(pipeline_service.templates, "detach_pipeline", empty_items)
    patch(pipeline_service, "add_audit", _noop)
    patch(pipeline_service.pipeline_crud, "delete", _async_returning(None))
    patch(deletion, "record_audit", _noop)
    patch(deletion.artifact_cleanup, "enqueue", _async_returning(None))

    session = _dummy_session()
    impact = await deletion.preview(session, target, CALLER)
    result = await deletion.execute(
        session,
        target,
        impact.confirmation_token,
        DeletionContext(caller=CALLER, source_ip=ACTOR.source_ip),
    )
    assert result.id == record.pipeline.id
    assert instance_locks == [record.pipeline.id]
    assert deleted_instances == ([record.instance] if has_instance else [])
