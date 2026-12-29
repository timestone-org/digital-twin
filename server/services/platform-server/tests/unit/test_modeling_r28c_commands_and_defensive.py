"""验证建模命令门控去重、键空白规整、文件夹约束映射与游标分页契约。"""

import inspect
import uuid
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from pydantic import BaseModel, ValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.errors import (
    AppError,
    DependencyUnavailable,
    PermissionDenied,
    ValidationFailed,
)
from lib.errors.handlers import register_exception_handlers
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from lib.web import CursorPage, Page
from platform_server.apps.modeling import catalog, command_errors, errors
from platform_server.apps.modeling.api import (
    modeling_commands,
    modeling_pipelines,
)
from platform_server.apps.modeling.command_deps import get_command_now
from platform_server.apps.modeling.crud import command as command_crud
from platform_server.apps.modeling.crud import deployment_switch as switch_crud
from platform_server.apps.modeling.crud import folder as model_folder_crud
from platform_server.apps.modeling.crud import management_queries as mq_crud
from platform_server.apps.modeling.crud import pipeline_folder as pf_crud
from platform_server.apps.modeling.models import (
    ModelingCommand,
    ModelingPipelineFolder,
    ModelingVersionFolder,
)
from platform_server.apps.modeling.schemas import (
    ModelDeploymentOut,
    PipelineOut,
)
from platform_server.apps.modeling.schemas.management import (
    CursorListQuery,
    ManagementListQuery,
)
from platform_server.apps.modeling.schemas.pipeline_folder import (
    PipelineFolderCreateIn,
)
from platform_server.apps.modeling.services import (
    command_gate,
    command_policy,
    command_service,
    deployment_service,
    deployment_switch,
    management_cursor,
    management_queries,
    model_folder,
    operator_audit,
    pipeline_folder,
    pipeline_service,
)
from platform_server.deps import WriteGate, get_caller, get_session
from unit.modeling_fakes import linear_graph

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)  # 固定测试时间基准
ACCOUNT_ID = uuid.UUID("0198f300-0000-7000-8000-000000000001")  # 测试账号标识
RESOURCE_ID = uuid.UUID("0198f300-0000-7000-8000-000000000002")  # 测试资源标识
COMMAND_ID = uuid.UUID("0198f300-0000-7000-8000-000000000003")  # 测试命令标识
CALLER = CallerContext(  # 具备建模读写权限的调用者
    user_id=ACCOUNT_ID,
    username="r28c-tester",
    role="admin",
    permissions=frozenset(
        {catalog.MODELING_VIEW, catalog.MODELING_RUN, catalog.MODELING_MANAGE}
    ),
)
PIPELINE_UQ = "uq_modeling_pipeline_folders_parent_id_name"  # 工作流重名约束
MODEL_UQ = "uq_modeling_version_folders_name"  # 模型文件夹重名约束


class _ReceiptOut(BaseModel):
    """命令门控测试使用的轻量回执模型。"""

    id: uuid.UUID


class _FakeSession:
    """支持嵌套事务、独立短事务会话与可控刷新异常的会话替身。"""

    def __init__(self, flush_error: Exception | None = None) -> None:
        """初始化刷新异常与短事务计数。Args: flush_error。"""
        self.flush_error = flush_error
        self.open_count = 0

    def add(self, _row: object) -> None:
        """接收待写入对象。Args: _row。"""

    @asynccontextmanager
    async def begin_nested(self) -> AsyncIterator[None]:
        """提供无副作用的嵌套事务上下文。"""
        yield

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """返回一个独立短事务会话替身。"""
        self.open_count += 1
        yield _as_session()

    async def flush(self) -> None:
        """触发预设异常或完成空刷新。"""
        if self.flush_error is not None:
            raise self.flush_error


class _FailingCache(InMemoryCache):
    """模拟缓存读取不可达的缓存替身。"""

    async def get_json(self, key: str) -> Any | None:
        """抛出连接错误。Args: key。"""
        del key
        raise ConnectionError("cache down")


class _PgError(Exception):
    """携带 PostgreSQL 约束名与状态码的驱动异常替身。"""

    def __init__(self, constraint_name: str) -> None:
        """初始化约束名。Args: constraint_name。"""
        super().__init__("pg")
        self.constraint_name = constraint_name
        self.sqlstate = "23505"


def _pg_integrity(constraint: str) -> IntegrityError:
    """构造 PostgreSQL 风格的 IntegrityError。Args: constraint。"""
    wrapper = Exception("integrity")
    wrapper.__cause__ = _PgError(constraint)
    return IntegrityError("INSERT", {}, wrapper)


def _mysql_integrity(table: str, constraint: str) -> IntegrityError:
    """构造 MySQL 唯一约束 IntegrityError。Args: table, constraint。"""
    msg = f"Duplicate entry 'x' for key '{table}.{constraint}'"
    return IntegrityError("INSERT", {}, Exception(1062, msg))


@dataclass(frozen=True)
class _CursorRow:
    """满足 CursorItem 协议的最小测试条目。"""

    id: uuid.UUID
    created_at: datetime


def _as_session(flush_error: Exception | None = None) -> AsyncSession:
    """构造异步会话替身。Args: flush_error。"""
    return cast("AsyncSession", _FakeSession(flush_error))


def _async_returning[T](value: T) -> Callable[..., Coroutine[Any, Any, T]]:
    """构造返回固定值的异步桩函数。Args: value。"""

    async def _stub(*_args: Any, **_kwargs: Any) -> T:
        """返回预设值。Args: _args, _kwargs。"""
        return value

    return _stub


def _async_raising(error: Exception) -> Callable[..., Coroutine[Any, Any, Any]]:
    """构造抛出固定异常的异步桩函数。Args: error。"""

    async def _stub(*_args: Any, **_kwargs: Any) -> Any:
        """抛出预设异常。Args: _args, _kwargs。"""
        raise error

    return _stub


def _make_gate(
    *,
    key: str | None = "cmd-key",
    cache: InMemoryCache | None = None,
    recorded_ids: list[str] | None = None,
) -> tuple[command_gate.DurableModelingGate, _FakeSession]:
    """构造持久命令门控与会话工厂。Args: key, cache, recorded_ids。"""
    sessions = _FakeSession()
    on_cmd = (
        recorded_ids.append if recorded_ids is not None else lambda _c: None
    )
    gate = command_gate.DurableModelingGate(
        idempotency=IdempotencyStore(cache or InMemoryCache(), "modeling-test"),
        idempotency_key=key,
        caller=CALLER,
        session=_as_session(),
        sessions=sessions,
        request_hash="a" * 64,
        on_command=on_cmd,
        clock=lambda: NOW,
        operator=operator_audit.OperatorIdentity(ACCOUNT_ID, None, None),
    )
    return gate, sessions


def _command_row(
    *,
    scope: str = "modeling.create_instance",
    state: str = "succeeded",
    created_at: datetime = NOW,
    requested_operation: str | None = None,
    result_json: dict[str, Any] | None = None,
) -> ModelingCommand:
    """构造内存命令记录。

    Args: scope, state, created_at, requested_operation, result_json。
    """
    return ModelingCommand(
        id=COMMAND_ID,
        account_user_id=ACCOUNT_ID,
        scope=scope,
        requested_operation=requested_operation,
        key_hash=command_policy.hash_key("cmd-key"),
        request_hash="a" * 64,
        state=state,
        http_status=None if state == "pending" else 201,
        result_json=result_json,
        error_json=None,
        created_at=created_at,
        completed_at=NOW if state != "pending" else None,
        trace_id="t" * 32,
    )


def _sample_deployment(
    identity: uuid.UUID, created_at: datetime = NOW
) -> ModelDeploymentOut:
    """构造测试部署输出模型。Args: identity, created_at。"""
    return ModelDeploymentOut(
        id=identity,
        code="dep-1",
        model_version_id=COMMAND_ID,
        model_name="能耗回归",
        model_version=1,
        task="regression",
        name="对外服务",
        description=None,
        is_enabled=True,
        is_servable=True,
        unservable_reason=None,
        max_rows_per_call=200,
        rate_limit_per_minute=60,
        key_count=1,
        created_by_name="tester",
        created_at=created_at,
        updated_at=created_at,
    )


def _test_app(router: APIRouter) -> FastAPI:
    """构造挂载指定路由和会话依赖的测试应用。Args: router。"""
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router)
    session = _as_session()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_caller] = lambda: CALLER
    return app


async def test_gate_run_once_parses_scope_once_and_preserves_three_step_reserve(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证门控仅解析一次作用域、显式传键并保持三步预留。

    Args: monkeypatch。
    """
    patch = monkeypatch.setattr
    parse_calls: list[str] = []
    steps: list[str] = []
    lookup_keys: list[str] = []
    completed: list[command_crud.CommandCompletion] = []
    audits: list[operator_audit.AuditEvent] = []
    recorded_ids: list[str] = []

    def spy_parse(scope: str) -> Any:
        """记录作用域解析次数。Args: scope。"""
        parse_calls.append(scope)
        return command_policy.parse_scope(scope)

    async def fake_find(_s: AsyncSession, _id: Any) -> ModelingCommand | None:
        """记录查库步骤并返回未命中。Args: _s, _id。"""
        steps.append("find")
        return None

    async def fake_reserve(
        _s: AsyncSession, candidate: ModelingCommand
    ) -> tuple[ModelingCommand, bool]:
        """记录预留步骤并返回新建占位。Args: _s, candidate。"""
        steps.append("reserve")
        return candidate, True

    async def fake_complete(_s: AsyncSession, item: Any) -> None:
        """记录完成回执。Args: _s, item。"""
        completed.append(item)

    patch(command_gate, "parse_scope", spy_parse)
    patch(command_crud, "find", fake_find)
    patch(command_crud, "reserve", fake_reserve)
    patch(command_crud, "complete", fake_complete)
    patch(
        command_gate,
        "record_operator",
        lambda _s, _o, event: audits.append(event),
    )

    expected = _ReceiptOut(id=RESOURCE_ID)
    ep = "modeling.create_instance"
    assert (
        await _make_gate(key=None)[0].run_once(
            endpoint=ep, model=_ReceiptOut, action=_async_returning(expected)
        )
        == expected
    )
    assert parse_calls == [ep]
    assert audits == [
        operator_audit.AuditEvent("create_instance", RESOURCE_ID, None, 201)
    ]

    parse_calls.clear()
    audits.clear()
    gate, sessions = _make_gate(key="explicit-key", recorded_ids=recorded_ids)
    orig_lookup = IdempotencyStore.lookup_result

    async def spy_lookup(self: IdempotencyStore, **kwargs: Any) -> Any:
        """记录旧缓存查验入参并转调目标方法。Args: self, kwargs。"""
        steps.append("check_legacy")
        lookup_keys.append(str(kwargs["key"]))
        return await orig_lookup(self, **kwargs)

    patch(IdempotencyStore, "lookup_result", spy_lookup)
    endpoint = f"modeling.run_pipeline.{RESOURCE_ID}"
    result = await gate.run_once(
        endpoint=endpoint, model=_ReceiptOut, action=_async_returning(expected)
    )
    assert (result, parse_calls) == (expected, [endpoint])
    assert (steps, lookup_keys) == (
        ["find", "check_legacy", "reserve"],
        ["explicit-key"],
    )
    assert (sessions.open_count, len(recorded_ids)) == (2, 1)
    assert (completed[0].http_status, audits[0].operation) == (
        202,
        "run_pipeline",
    )


async def test_gate_preserves_legacy_guards_replay_and_rejection_boundaries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证旧缓存冲突拦截、持久重放与错误状态记录边界。Args: monkeypatch。"""
    patch, ep = monkeypatch.setattr, "modeling.create_instance"
    patch(command_crud, "find", _async_returning(None))
    patch(command_crud, "reserve", _async_raising(AssertionError("no reserve")))
    cache = InMemoryCache()
    action = _async_returning(_ReceiptOut(id=RESOURCE_ID))
    await IdempotencyStore(cache, "modeling-test").run_once(
        endpoint=ep,
        key="legacy-key",
        caller=ACCOUNT_ID,
        model=_ReceiptOut,
        action=action,
    )
    with pytest.raises(command_errors.LegacyCommandConflict):
        await _make_gate(key="legacy-key", cache=cache)[0].run_once(
            endpoint=ep, model=_ReceiptOut, action=action
        )
    with pytest.raises(DependencyUnavailable):
        await _make_gate(key="down-key", cache=_FailingCache())[0].run_once(
            endpoint=ep, model=_ReceiptOut, action=action
        )

    stored = _command_row(result_json={"id": str(RESOURCE_ID)})
    patch(command_crud, "find", _async_returning(stored))
    replayed = await _make_gate(key="cmd-key", cache=_FailingCache())[
        0
    ].run_once(
        endpoint=ep,
        model=_ReceiptOut,
        action=_async_raising(AssertionError("should not execute")),
    )
    assert replayed == _ReceiptOut(id=RESOURCE_ID)

    completed: list[command_crud.CommandCompletion] = []

    async def capture_complete(_s: AsyncSession, item: Any) -> None:
        """收集完成记录。Args: _s, item。"""
        completed.append(item)

    async def reserve_ok(
        _s: AsyncSession, candidate: ModelingCommand
    ) -> tuple[ModelingCommand, bool]:
        """模拟新建命令预留成功。Args: _s, candidate。"""
        return candidate, True

    patch(command_crud, "find", _async_returning(None))
    patch(command_crud, "reserve", reserve_ok)
    patch(command_crud, "complete", capture_complete)
    patch(command_gate, "record_operator", lambda *_a, **_k: None)

    with pytest.raises(ValidationFailed):
        await _make_gate(key="r1")[0].run_once(
            endpoint=ep,
            model=_ReceiptOut,
            action=_async_raising(ValidationFailed("参数无效")),
        )
    with pytest.raises(AppError):
        await _make_gate(key="r2")[0].run_once(
            endpoint=ep,
            model=_ReceiptOut,
            action=_async_raising(DependencyUnavailable("依赖异常")),
        )
    assert [item.is_failure for item in completed] == [True]


async def test_get_command_parses_scope_once_and_present_validates_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证按命令标识查询仅解析一次作用域并保留状态校验。Args: monkeypatch。"""
    parse_calls: list[str] = []
    pending_row = _command_row(
        scope=f"modeling.train_instance.{RESOURCE_ID}",
        state="pending",
        created_at=NOW - timedelta(minutes=6),
        requested_operation="run_pipeline",
    )

    def spy_parse(scope: str) -> Any:
        """统计作用域解析次数。Args: scope。"""
        parse_calls.append(scope)
        return command_policy.parse_scope(scope)

    monkeypatch.setattr(command_service, "parse_scope", spy_parse)
    monkeypatch.setattr(command_crud, "get", _async_returning(pending_row))

    shown = await command_service.get_command(
        _as_session(), CALLER, COMMAND_ID, NOW
    )
    assert parse_calls == [pending_row.scope]
    assert (shown.state, shown.operation, shown.is_verification_required) == (
        "unknown",
        "run_pipeline",
        True,
    )
    direct = command_service.present(
        pending_row, NOW - timedelta(minutes=2), selector="train_instance"
    )
    assert (direct.state, direct.operation) == ("pending", "train_instance")
    with pytest.raises(ValidationError):
        command_service.present(_command_row(state="corrupted"), NOW)


async def test_find_command_strips_whitespace_and_rejects_invalid_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证按键查询规整首尾空白并拒绝非法幂等键。Args: monkeypatch。"""
    seen_hashes: list[str] = []
    stored = _command_row(result_json={"id": str(RESOURCE_ID)})

    async def fake_find(
        _s: AsyncSession, identity: command_crud.CommandIdentity
    ) -> ModelingCommand | None:
        """记录哈希并返回匹配记录。Args: _s, identity。"""
        seen_hashes.append(identity.key_hash)
        return stored if identity.key_hash == stored.key_hash else None

    monkeypatch.setattr(command_crud, "find", fake_find)
    operation = command_policy.choose_operation("create_instance", None)
    found = await command_service.find_command(
        _as_session(), CALLER, operation, "  cmd-key \t ", NOW
    )
    assert (found.id, seen_hashes) == (
        COMMAND_ID,
        [command_policy.hash_key("cmd-key")],
    )

    with pytest.raises(command_errors.CommandNotFound):
        await command_service.find_command(
            _as_session(), CALLER, operation, "  " + ("k" * 256) + "  ", NOW
        )
    assert seen_hashes[-1] == command_policy.hash_key("k" * 256)

    for bad in ("", "   ", "\t\n", "非ASCII", "  非ASCII  ", "a\nb", "x" * 257):
        with pytest.raises(ValidationFailed):
            await command_service.find_command(
                _as_session(), CALLER, operation, bad, NOW
            )

    viewer = CallerContext(
        ACCOUNT_ID,
        "viewer",
        "viewer",
        permissions=frozenset({catalog.MODELING_VIEW}),
    )
    with pytest.raises(PermissionDenied):
        await command_service.find_command(
            _as_session(), viewer, operation, "cmd-key", NOW
        )


async def test_find_command_route_uses_now_dependency_and_normalizes_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证命令查询路由注入时钟依赖并对键空白保持一致。Args: monkeypatch。"""
    pending_row = _command_row(state="pending")

    async def fake_find(
        _s: AsyncSession, identity: command_crud.CommandIdentity
    ) -> ModelingCommand | None:
        """按哈希匹配内存命令记录。Args: _s, identity。"""
        return (
            pending_row if identity.key_hash == pending_row.key_hash else None
        )

    monkeypatch.setattr(command_crud, "find", fake_find)
    app = _test_app(modeling_commands.router)
    current_now = NOW + timedelta(minutes=1)
    app.dependency_overrides[get_command_now] = lambda: current_now
    url = "/api/v1/platform/modeling-commands"
    params = {"operation": "create_instance"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        r1 = await client.get(
            url, params=params, headers={"Idempotency-Key": "  cmd-key  "}
        )
        assert (r1.status_code, r1.json()["data"]["state"]) == (200, "pending")
        current_now = NOW + timedelta(minutes=6)
        r2 = await client.get(
            url, params=params, headers={"Idempotency-Key": "cmd-key"}
        )
        assert (r2.status_code, r2.json()["data"]["state"]) == (200, "unknown")
        r3 = await client.get(
            url, params=params, headers={"Idempotency-Key": "   "}
        )
        assert (r3.status_code, r3.json()["code"]) == (400, 40001)


@pytest.mark.parametrize(
    ("kind", "error", "expected"),
    [
        ("pf", _pg_integrity(PIPELINE_UQ), errors.PipelineFolderNameTaken),
        (
            "pf",
            _mysql_integrity("modeling_pipeline_folders", PIPELINE_UQ),
            errors.PipelineFolderNameTaken,
        ),
        (
            "pf",
            _pg_integrity("fk_modeling_pipeline_folders_parent_id"),
            IntegrityError,
        ),
        ("mf", _pg_integrity(MODEL_UQ), errors.ModelFolderNameTaken),
        (
            "mf",
            _mysql_integrity("modeling_version_folders", MODEL_UQ),
            errors.ModelFolderNameTaken,
        ),
        (
            "mf",
            _pg_integrity("ck_modeling_version_folders_name_nonempty"),
            IntegrityError,
        ),
    ],
    ids=["pf-pg", "pf-mysql", "pf-other", "mf-pg", "mf-mysql", "mf-other"],
)
async def test_folder_persist_maps_unique_constraint_across_dialects(
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    error: IntegrityError,
    expected: type[Exception],
) -> None:
    """验证文件夹持久化在双库方言下仅映射目标唯一约束。

    Args: monkeypatch, kind, error, expected。
    """
    monkeypatch.setattr(pf_crud, "add", lambda _s, _row: None)
    monkeypatch.setattr(model_folder_crud, "add", lambda _s, _row: None)
    call = (
        pipeline_folder.create_folder(
            _as_session(error), PipelineFolderCreateIn(name="空调预测")
        )
        if kind == "pf"
        else model_folder.create_folder(_as_session(error), "北区模型")
    )
    with pytest.raises(expected):
        await call


async def test_folder_persist_succeeds_without_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证工作流与模型文件夹在无冲突时正常落库。Args: monkeypatch。"""

    def fill_pf(_s: AsyncSession, row: ModelingPipelineFolder) -> None:
        """补齐工作流文件夹默认字段。Args: _s, row。"""
        row.id, row.created_at, row.updated_at = RESOURCE_ID, NOW, NOW

    def fill_mf(_s: AsyncSession, row: ModelingVersionFolder) -> None:
        """补齐模型文件夹默认标识。Args: _s, row。"""
        row.id = RESOURCE_ID

    monkeypatch.setattr(pf_crud, "add", fill_pf)
    monkeypatch.setattr(model_folder_crud, "add", fill_mf)
    pf = await pipeline_folder.create_folder(
        _as_session(), PipelineFolderCreateIn(name="空调预测")
    )
    mf = await model_folder.create_folder(_as_session(), "北区模型")
    assert (pf.id, pf.name) == (RESOURCE_ID, "空调预测")
    assert (mf.id, mf.name) == (RESOURCE_ID, "北区模型")


def test_cursor_page_and_paginate_encode_cursor_and_handle_boundaries() -> None:
    """验证游标分页与双模式分页正确处理空集、边界及续页游标编解码。"""
    query = CursorListQuery(limit=2)
    assert management_cursor.cursor_page(
        cast("list[_CursorRow]", []), query, "items"
    ) == CursorPage(items=[], next=None, has_more=False)
    ids = tuple(
        uuid.UUID(f"0198f300-0000-7000-8000-00000000001{n}") for n in range(3)
    )
    rows = [
        _CursorRow(ids[0], NOW),
        _CursorRow(ids[1], NOW - timedelta(microseconds=123456)),
        _CursorRow(ids[2], NOW - timedelta(seconds=1)),
    ]
    exact = management_cursor.cursor_page(rows[:2], query, "items")
    assert (exact.has_more, exact.next, len(exact.items)) == (False, None, 2)
    truncated = management_cursor.cursor_page(rows, query, "items")
    assert (truncated.has_more, [row.id for row in truncated.items]) == (
        True,
        [ids[0], ids[1]],
    )
    decoded = management_cursor.read_cursor(
        query.model_copy(update={"after": truncated.next}), "items"
    )
    assert decoded is not None
    assert (decoded.identity, decoded.created_at) == (
        ids[1],
        rows[1].created_at,
    )
    paged = management_cursor.paginate(
        rows[:2],
        12,
        ManagementListQuery(pagination="page", page=2, size=5),
        "items",
    )
    assert isinstance(paged, Page)
    assert (paged.page, paged.size, paged.total) == (2, 5, 12)
    cursor_mode = management_cursor.paginate(
        rows, 0, ManagementListQuery(pagination="cursor", limit=2), "items"
    )
    assert isinstance(cursor_mode, CursorPage)
    assert (cursor_mode.has_more, cursor_mode.next) == (True, truncated.next)


async def test_version_deployments_and_switches_return_cursor_page_directly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证版本部署与切换历史查询直接返回强类型游标分页。Args: monkeypatch。"""
    patch = monkeypatch.setattr
    session = _as_session()
    extra_id = uuid.UUID("0198f300-0000-7000-8000-000000000020")
    dep_first = _sample_deployment(RESOURCE_ID, NOW)
    dep_second = _sample_deployment(extra_id, NOW - timedelta(seconds=5))
    patch(
        management_queries,
        "require_version",
        _async_returning(SimpleNamespace(id=COMMAND_ID)),
    )
    patch(
        mq_crud,
        "list_version_deployments",
        _async_returning(
            [SimpleNamespace(id=RESOURCE_ID), SimpleNamespace(id=extra_id)]
        ),
    )
    patch(mq_crud, "api_key_counts", _async_returning({}))
    patch(
        deployment_service,
        "present_for_version",
        lambda _r, _v, _k: [dep_first, dep_second],
    )
    dep_page = await management_queries.list_version_deployments(
        session, COMMAND_ID, CursorListQuery(limit=1)
    )
    assert isinstance(dep_page, CursorPage)
    assert (dep_page.has_more, [i.id for i in dep_page.items]) == (
        True,
        [RESOURCE_ID],
    )

    switch_rows = [
        SimpleNamespace(
            id=row_id,
            deployment_id=COMMAND_ID,
            deployment_code="dep-1",
            from_version_id=ACCOUNT_ID,
            to_version_id=COMMAND_ID,
            revision=rev,
            rollback_of_id=rb,
            is_signature_change_confirmed=rb is not None,
            created_by_name="tester",
            created_at=ts,
        )
        for row_id, rev, rb, ts in (
            (RESOURCE_ID, 2, None, NOW),
            (extra_id, 3, RESOURCE_ID, NOW - timedelta(seconds=2)),
        )
    ]
    patch(deployment_service, "require_deployment", _async_returning(dep_first))
    patch(switch_crud, "list_switches", _async_returning(switch_rows))
    sw_page = await deployment_switch.list_switches(
        session, COMMAND_ID, ManagementListQuery(pagination="page", limit=1)
    )
    assert isinstance(sw_page, CursorPage)
    assert (
        sw_page.has_more,
        sw_page.next is not None,
        [i.id for i in sw_page.items],
    ) == (
        True,
        True,
        [RESOURCE_ID],
    )


async def test_create_pipeline_route_returns_201_without_response_param(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建流水线路由声明 201 且无未使用 response。Args: monkeypatch。"""
    sig = inspect.signature(modeling_pipelines.create_pipeline)
    assert "response" not in sig.parameters
    created_out = PipelineOut(
        id=RESOURCE_ID,
        code="p-201",
        name="新建流水线",
        description=None,
        folder_id=None,
        node_count=2,
        source_table_codes=["energy"],
        graph=linear_graph(),
        created_by_name="r28c-tester",
        created_at=NOW,
        updated_at=NOW,
    )
    monkeypatch.setattr(
        pipeline_service, "create_pipeline", _async_returning(created_out)
    )
    app = _test_app(modeling_pipelines.router)
    gate = WriteGate(
        idempotency=IdempotencyStore(InMemoryCache(), "pipeline-route-test"),
        idempotency_key=None,
        caller=CALLER,
    )
    app.dependency_overrides[modeling_pipelines.get_manage_context] = (
        lambda: gate
    )
    body = {
        "code": "p-201",
        "name": "新建流水线",
        "graph": linear_graph().model_dump(mode="json"),
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        response = await client.post(
            "/api/v1/platform/modeling-pipelines", json=body
        )
    assert (response.status_code, response.json()["data"]["id"]) == (
        201,
        str(RESOURCE_ID),
    )
