"""验证模型退役与删除运行的空调工作流绑定守卫契约。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy import bindparam, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.db import portable_uuid, run_after_commit_hooks
from lib.objectstore import ObjectStore
from platform_server.apps.modeling.errors import ModelVersionInUse
from platform_server.apps.modeling.services import model_service, run_deletion

PIPELINE_ID = uuid.UUID("0198f100-0000-7000-8000-000000000001")  # 测试工作流 ID
RUN_ID = uuid.UUID("0198f100-0000-7000-8000-000000000002")  # 测试运行 ID
VERSION_ID = uuid.UUID("0198f100-0000-7000-8000-000000000003")  # 测试版本 ID
MODEL_ID = uuid.UUID("0198f100-0000-7000-8000-000000000004")  # 测试空调配置 ID


@dataclass
class _RecordingStore:
    """记录提交后删除的对象存储前缀。"""

    deleted: list[str] = field(default_factory=list[str])

    async def delete_prefix(self, prefix: str) -> None:
        """记录待删除的前缀。Args: prefix。"""
        self.deleted.append(prefix)


class _StructuredDriverError(Exception):
    """模拟携带独立约束名属性的驱动异常。"""

    def __init__(self, message: str, constraint_name: str) -> None:
        """初始化带约束名的模拟驱动异常。Args: message, constraint_name。"""
        super().__init__(message)
        self.constraint_name = constraint_name


@asynccontextmanager
async def _hvac_sqlite_session() -> AsyncIterator[AsyncSession]:
    """创建不含跨表外键的空调工作流绑定表内存 SQLite 会话。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "CREATE TABLE hvac_workflow_bindings ("
                "model_id CHAR(32) NOT NULL, "
                "kind TEXT NOT NULL, "
                "serial TEXT NOT NULL, "
                "model_version_id CHAR(32) NOT NULL, "
                "updated_by TEXT NOT NULL, "
                "PRIMARY KEY (model_id, kind, serial))"
            )
        )
        await conn.execute(
            text(
                "CREATE TABLE hvac_workflow_combination_bindings ("
                "model_id CHAR(32) NOT NULL, "
                "kind TEXT NOT NULL, "
                "scope_digest BLOB NOT NULL, "
                "running_set TEXT NOT NULL, "
                "model_version_id CHAR(32) NOT NULL, "
                "updated_by TEXT NOT NULL, "
                "PRIMARY KEY (model_id, kind, scope_digest))"
            )
        )
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with maker() as session:
            yield session
    finally:
        await engine.dispose()


async def _seed_hvac_binding(
    session: AsyncSession, *, is_combination: bool
) -> None:
    """在内存空调绑定表中插入引用测试模型版本的记录。

    Args: session, is_combination。
    """
    if is_combination:
        statement = text(
            "INSERT INTO hvac_workflow_combination_bindings "
            "(model_id, kind, scope_digest, running_set, "
            "model_version_id, updated_by) "
            "VALUES (:mid, 'hvac_startup', :digest, :running_set, "
            ":vid, 'tester')"
        ).bindparams(
            bindparam("mid", type_=portable_uuid()),
            bindparam("vid", type_=portable_uuid()),
        )
        await session.execute(
            statement,
            {
                "mid": MODEL_ID,
                "digest": b"\x01" * 32,
                "running_set": '["K01","K02"]',
                "vid": VERSION_ID,
            },
        )
    else:
        statement = text(
            "INSERT INTO hvac_workflow_bindings "
            "(model_id, kind, serial, model_version_id, updated_by) "
            "VALUES (:mid, 'hvac_startup', '', :vid, 'tester')"
        ).bindparams(
            bindparam("mid", type_=portable_uuid()),
            bindparam("vid", type_=portable_uuid()),
        )
        await session.execute(statement, {"mid": MODEL_ID, "vid": VERSION_ID})
    await session.flush()


def _stub_modeling_locks(
    monkeypatch: pytest.MonkeyPatch, deleted_rows: list[object]
) -> None:
    """桩替换建模锁与删除方法以隔离版本退役路径。

    Args: monkeypatch, deleted_rows。
    """
    version_row = SimpleNamespace(
        id=VERSION_ID, pipeline_id=PIPELINE_ID, run_id=RUN_ID
    )
    run_row = SimpleNamespace(
        id=RUN_ID,
        pipeline_id=PIPELINE_ID,
        status="succeeded",
        publication_status="done",
    )

    async def fake_require_version(
        _session: AsyncSession, _version_id: uuid.UUID
    ) -> object:
        """返回模拟版本记录。Args: _session, _version_id。"""
        return version_row

    async def fake_lock(*_args: Any, **_kwargs: Any) -> object:
        """模拟行锁成功返回版本记录。Args: _args, _kwargs。"""
        return version_row

    async def fake_no_refs(*_args: Any, **_kwargs: Any) -> bool:
        """模拟无部署或公式引用。Args: _args, _kwargs。"""
        return False

    async def fake_delete_version(_session: AsyncSession, row: object) -> None:
        """记录被删除的版本对象。Args: _session, row。"""
        deleted_rows.append(row)

    async def fake_require_run(
        _session: AsyncSession, _run_id: uuid.UUID
    ) -> object:
        """返回模拟运行记录。Args: _session, _run_id。"""
        return run_row

    async def fake_get_by_run(
        _session: AsyncSession, _run_id: uuid.UUID
    ) -> object:
        """返回运行关联的版本记录。Args: _session, _run_id。"""
        return version_row

    async def fake_delete_run(_session: AsyncSession, row: object) -> None:
        """记录被删除的运行对象。Args: _session, row。"""
        deleted_rows.append(row)

    monkeypatch.setattr(model_service, "require_version", fake_require_version)
    monkeypatch.setattr(model_service.pipeline_crud, "lock", fake_lock)
    monkeypatch.setattr(model_service.state_crud, "lock_instance", fake_lock)
    monkeypatch.setattr(model_service.state_crud, "lock_version", fake_lock)
    monkeypatch.setattr(
        model_service.state_crud, "version_references", fake_no_refs
    )
    monkeypatch.setattr(
        model_service.state_crud, "version_history_references", fake_no_refs
    )
    monkeypatch.setattr(
        model_service.model_version_crud, "delete", fake_delete_version
    )
    monkeypatch.setattr(run_deletion, "require_run", fake_require_run)
    monkeypatch.setattr(run_deletion.pipeline_crud, "lock", fake_lock)
    monkeypatch.setattr(
        run_deletion.model_version_crud, "get_by_run", fake_get_by_run
    )
    monkeypatch.setattr(run_deletion.run_crud, "delete", fake_delete_run)


@pytest.mark.parametrize(
    "is_combination", [False, True], ids=["room-binding", "combination-binding"]
)
async def test_retire_version_and_delete_run_block_hvac_bindings_without_fk(
    monkeypatch: pytest.MonkeyPatch, is_combination: bool
) -> None:
    """验证无跨表外键时退役版本与删除运行均阻止移除空调已绑定版本。

    Args: monkeypatch, is_combination。
    """
    deleted_rows: list[object] = []
    _stub_modeling_locks(monkeypatch, deleted_rows)
    store = _RecordingStore()

    async with _hvac_sqlite_session() as session:
        await _seed_hvac_binding(session, is_combination=is_combination)

        async def fake_refresh(*_args: Any, **_kwargs: Any) -> None:
            """跳过模拟运行对象的 ORM 刷新。Args: _args, _kwargs。"""

        monkeypatch.setattr(session, "refresh", fake_refresh)

        with pytest.raises(ModelVersionInUse, match="空调预测"):
            await model_service.retire_version(session, VERSION_ID)
        with pytest.raises(ModelVersionInUse, match="空调预测"):
            await model_service.retire_version_command(
                session, VERSION_ID, cast("ObjectStore", store)
            )
        with pytest.raises(ModelVersionInUse, match="空调预测"):
            await run_deletion.delete_run(
                session, RUN_ID, cast("ObjectStore", store)
            )
        await run_after_commit_hooks(session)

    assert deleted_rows == []
    assert store.deleted == []


@pytest.mark.parametrize(
    "orig",
    [
        _StructuredDriverError(
            "foreign key violation", "fk_hvac_workflow_combos_version"
        ),
        RuntimeError(
            'violates foreign key constraint "fk_hvac_workflow_combos_version"'
        ),
        _StructuredDriverError(
            "foreign key violation", "fk_hvac_workflow_bindings_version"
        ),
    ],
    ids=[
        "combo-fk-structured",
        "combo-fk-message",
        "room-fk-structured",
    ],
)
async def test_retire_version_translates_concurrent_hvac_fk_violation(
    monkeypatch: pytest.MonkeyPatch, orig: Exception
) -> None:
    """验证并发新增空调绑定触发两类外键冲突时均转为领域冲突异常。

    Args: monkeypatch, orig。
    """
    deleted_rows: list[object] = []
    _stub_modeling_locks(monkeypatch, deleted_rows)

    async with _hvac_sqlite_session() as session:

        async def fail_flush() -> None:
            """模拟刷新时触发空调绑定外键冲突。"""
            raise IntegrityError("DELETE", {}, orig)

        monkeypatch.setattr(session, "flush", fail_flush)
        with pytest.raises(ModelVersionInUse, match="空调预测"):
            await model_service.retire_version(session, VERSION_ID)


async def test_retire_version_reraises_unrelated_integrity_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非空调外键引起的完整性错误继续原样向上抛出。Args: monkeypatch。"""
    deleted_rows: list[object] = []
    _stub_modeling_locks(monkeypatch, deleted_rows)

    async with _hvac_sqlite_session() as session:

        async def fail_flush() -> None:
            """模拟刷新时触发无关外键冲突。"""
            raise IntegrityError(
                "DELETE",
                {},
                _StructuredDriverError("fk error", "fk_other_table"),
            )

        monkeypatch.setattr(session, "flush", fail_flush)
        with pytest.raises(IntegrityError):
            await model_service.retire_version(session, VERSION_ID)
