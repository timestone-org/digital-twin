"""验证层级图保存、恢复、历史轻量查询、容器单例与索引元数据的契约。"""

from __future__ import annotations

import importlib.util
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, nullcontext
from datetime import UTC, datetime
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import UniqueConstraint, event, select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from hierarchy_server.apps.projects.api.projects import get_service
from hierarchy_server.apps.projects.crud import projects as crud
from hierarchy_server.apps.projects.errors import (
    ProjectMissing,
    RevisionConflict,
)
from hierarchy_server.apps.projects.models.projects import (
    Base,
    Project,
    Version,
)
from hierarchy_server.apps.projects.schemas.graph import HierarchyDocument
from hierarchy_server.apps.projects.schemas.projects import (
    HISTORY_LIMIT,
    HierarchyRestore,
    HierarchySave,
)
from hierarchy_server.apps.projects.services.projects import (
    ProjectService,
    ensure_project_exists,
)
from hierarchy_server.container import build_container
from hierarchy_server.settings import Settings
from lib.db import Database
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from lib.utils.timeutils import format_rfc3339

FIXTURE = (  # 示例层级图文档路径
    Path(__file__).resolve().parents[1] / "fixtures" / "sample.json"
)


def _doc(title: str, parameter: str = "1.0级") -> HierarchyDocument:
    """按标题与首节点参数构造合法层级图文档。

    Args: title, parameter。
    """
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    payload["title"] = title
    payload["nodes"][0]["parameter"] = parameter
    return HierarchyDocument.model_validate(payload)


class _SqliteDatabase:
    """基于内存 SQLite 的测试数据库封装。"""

    def __init__(self, engine: AsyncEngine) -> None:
        """初始化异步会话工厂。Args: engine。"""
        self._engine = engine
        self._sessions = async_sessionmaker(engine, expire_on_commit=False)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """开启并在退出时提交的内存数据库会话。"""
        async with self._sessions() as session:
            yield session
            await session.commit()


@pytest.fixture
async def sqlite_db() -> AsyncIterator[tuple[AsyncEngine, _SqliteDatabase]]:
    """创建建好层级图表的内存 SQLite 引擎与会话封装。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"hierarchy": None}},
    )
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    try:
        yield engine, _SqliteDatabase(engine)
    finally:
        await engine.dispose()


async def _seed_project(
    db: _SqliteDatabase, owner: UUID, document: HierarchyDocument
) -> UUID:
    """在测试库中写入初始项目及首条版本快照。

    Args: db, owner, document。
    """
    project_id = uuid4()
    dumped = document.model_dump(mode="json", by_alias=True)
    async with db.session() as session:
        project = Project(
            id=project_id,
            owner_id=owner,
            title=document.title,
            revision=1,
            node_count=33,
            document=dumped,
            creation_hash="seed-hash",
        )
        session.add(project)
        await session.flush()
        await crud.append_version(session, project)
    return project_id


def _capture_sql(engine: AsyncEngine) -> list[str]:
    """挂载监听器记录测试期间执行的全部 SQL 语句。Args: engine。"""
    statements: list[str] = []

    def before_cursor_execute(
        _connection: Any,
        _cursor: Any,
        statement: str,
        _parameters: Any,
        _context: Any,
        _is_executemany: bool,
    ) -> None:
        """收集即将执行的 SQL 文本。

        Args: _connection, _cursor, statement, _parameters, _context,
            _is_executemany。
        """
        statements.append(statement)

    event.listen(
        engine.sync_engine, "before_cursor_execute", before_cursor_execute
    )
    return statements


async def test_save_skips_document_preload_and_second_graph_validation(
    sqlite_db: tuple[AsyncEngine, _SqliteDatabase],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证保存不预读旧文档、不触发二次图校验并正确区分缺失与冲突。

    Args: sqlite_db, monkeypatch。
    """
    engine, db = sqlite_db
    owner = uuid4()
    other = uuid4()
    initial = _doc("初始项目", "1.0级")
    project_id = await _seed_project(db, owner, initial)
    updated_doc = _doc("更新项目", "0.5级")
    service = ProjectService(
        cast("Database", db),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-save"),
    )

    async def forbid_find_project(
        _session: AsyncSession, _owner: UUID, _project_id: UUID
    ) -> Project | None:
        """阻断保存路径调用全列项目查询。

        Args: _session, _owner, _project_id。
        """
        raise AssertionError("保存路径不得全列查询旧文档")

    monkeypatch.setattr(crud, "find_project", forbid_find_project)
    sql_log = _capture_sql(engine)
    validate_calls = 0
    original_validate = HierarchyDocument.model_validate

    def counting_validate(cls: type[HierarchyDocument], payload: Any) -> Any:
        """统计图文档模型校验调用次数。Args: cls, payload。"""
        nonlocal validate_calls
        del cls
        validate_calls += 1
        return original_validate(payload)

    monkeypatch.setattr(
        HierarchyDocument, "model_validate", classmethod(counting_validate)
    )

    saved = await service.save(
        owner, project_id, HierarchySave(revision=1, document=updated_doc)
    )

    assert saved.id == project_id
    assert saved.revision == 2
    assert saved.title == "更新项目"
    assert saved.node_count == 33
    assert saved.document is updated_doc
    assert format_rfc3339(saved.updated_at).endswith("Z")
    assert validate_calls == 0
    selects = [stmt for stmt in sql_log if stmt.lstrip().startswith("SELECT")]
    assert all("document" not in stmt.lower() for stmt in selects)

    with pytest.raises(RevisionConflict):
        await service.save(
            owner, project_id, HierarchySave(revision=1, document=updated_doc)
        )

    with pytest.raises(ProjectMissing, match="不存在或不可访问"):
        await service.save(
            other, project_id, HierarchySave(revision=2, document=updated_doc)
        )

    with pytest.raises(ProjectMissing, match="不存在或不可访问"):
        await service.save(
            owner, uuid4(), HierarchySave(revision=1, document=updated_doc)
        )


async def test_history_checks_existence_without_loading_document(
    sqlite_db: tuple[AsyncEngine, _SqliteDatabase],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证历史列表仅做存在性校验而不加载项目大文档且隔离跨账号访问。

    Args: sqlite_db, monkeypatch。
    """
    engine, db = sqlite_db
    owner = uuid4()
    other = uuid4()
    project_id = await _seed_project(db, owner, _doc("历史项目"))
    service = ProjectService(
        cast("Database", db),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-history"),
    )

    async def forbid_find_project(
        _session: AsyncSession, _owner: UUID, _project_id: UUID
    ) -> Project | None:
        """阻断历史查询全列读取项目记录。

        Args: _session, _owner, _project_id。
        """
        raise AssertionError("历史路径不得全列查询项目文档")

    monkeypatch.setattr(crud, "find_project", forbid_find_project)
    sql_log = _capture_sql(engine)

    page = await service.history(owner, project_id, None, 10)
    assert [item.revision for item in page.items] == [1]
    assert page.has_more is False
    assert page.next is None
    assert all("document" not in stmt.lower() for stmt in sql_log)

    with pytest.raises(ProjectMissing, match="不存在或不可访问"):
        await service.history(other, project_id, None, 10)


async def test_restore_verifies_owner_before_version_and_validates_once(
    sqlite_db: tuple[AsyncEngine, _SqliteDatabase],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证恢复先校验属主防探测、仅校验快照一次并处理缺失与版本冲突。

    Args: sqlite_db, monkeypatch。
    """
    engine, db = sqlite_db
    owner = uuid4()
    other = uuid4()
    project_id = await _seed_project(db, owner, _doc("原版", "1.0级"))
    service = ProjectService(
        cast("Database", db),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-restore"),
    )
    await service.save(
        owner,
        project_id,
        HierarchySave(revision=1, document=_doc("新版", "0.5")),
    )

    async def forbid_find_project(
        _session: AsyncSession, _owner: UUID, _project_id: UUID
    ) -> Project | None:
        """阻断恢复路径全列读取旧项目文档。

        Args: _session, _owner, _project_id。
        """
        raise AssertionError("恢复路径不得全列查询旧项目文档")

    monkeypatch.setattr(crud, "find_project", forbid_find_project)

    find_version_calls = 0
    original_find_version = crud.find_version

    async def tracking_find_version(
        session: AsyncSession, target_project_id: UUID, revision: int
    ) -> Version | None:
        """记录历史版本读取次数并委托真实查询。

        Args: session, target_project_id, revision。
        """
        nonlocal find_version_calls
        find_version_calls += 1
        return await original_find_version(session, target_project_id, revision)

    monkeypatch.setattr(crud, "find_version", tracking_find_version)

    with pytest.raises(ProjectMissing, match="不存在或不可访问"):
        await service.restore(
            other,
            project_id,
            HierarchyRestore(revision=2, target_revision=1),
        )
    assert find_version_calls == 0

    with pytest.raises(ProjectMissing, match="历史版本已不存在"):
        await service.restore(
            owner,
            project_id,
            HierarchyRestore(revision=2, target_revision=99),
        )
    assert find_version_calls == 1

    validate_calls = 0
    original_validate = HierarchyDocument.model_validate

    def counting_validate(cls: type[HierarchyDocument], payload: Any) -> Any:
        """统计图文档校验次数。Args: cls, payload。"""
        nonlocal validate_calls
        del cls
        validate_calls += 1
        return original_validate(payload)

    monkeypatch.setattr(
        HierarchyDocument, "model_validate", classmethod(counting_validate)
    )
    sql_log = _capture_sql(engine)

    restored = await service.restore(
        owner,
        project_id,
        HierarchyRestore(revision=2, target_revision=1),
    )

    assert restored.revision == 3
    assert restored.title == "原版"
    assert restored.document.nodes[0].parameter == "1.0级"
    assert validate_calls == 1
    project_selects = [
        stmt
        for stmt in sql_log
        if stmt.lstrip().startswith("SELECT")
        and "hierarchy_projects" in stmt.lower()
    ]
    assert all("document" not in stmt.lower() for stmt in project_selects)

    with pytest.raises(RevisionConflict):
        await service.restore(
            owner,
            project_id,
            HierarchyRestore(revision=2, target_revision=1),
        )


async def test_replace_project_uses_returning_on_postgresql() -> None:
    """验证 PostgreSQL 方言下条件更新单次 RETURNING 返回时间戳或空值。"""
    owner = uuid4()
    project_id = uuid4()
    expected = datetime(2026, 12, 27, 12, 0, tzinfo=UTC)
    captured: list[str] = []

    class _FakePgSession:
        """模拟 PostgreSQL 方言异步会话。"""

        def __init__(self, result: datetime | None) -> None:
            """初始化会话返回值与方言标识。Args: result。"""
            self.bind = SimpleNamespace(
                dialect=SimpleNamespace(name="postgresql")
            )
            self._result = result

        async def scalar(self, statement: Any) -> datetime | None:
            """记录语句并返回预设标量结果。Args: statement。"""
            captured.append(str(statement))
            return self._result

    hit_session = cast("AsyncSession", _FakePgSession(expected))
    actual = await crud.replace_project(
        hit_session,
        owner,
        project_id,
        1,
        {"title": "新标题", "revision": 2, "node_count": 2, "document": {}},
    )
    assert actual == expected
    assert len(captured) == 1
    assert "RETURNING" in captured[0]

    miss_session = cast("AsyncSession", _FakePgSession(None))
    missing = await crud.replace_project(
        miss_session,
        owner,
        project_id,
        9,
        {"title": "新标题", "revision": 10, "node_count": 33, "document": {}},
    )
    assert missing is None


async def test_restore_returns_missing_when_project_deleted_concurrently(
    sqlite_db: tuple[AsyncEngine, _SqliteDatabase],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证恢复前存在但更新前被并发删除时返回缺失而非冲突。

    Args: sqlite_db, monkeypatch。
    """
    _engine, db = sqlite_db
    owner = uuid4()
    project_id = await _seed_project(db, owner, _doc("并发删除"))
    service = ProjectService(
        cast("Database", db),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-del"),
    )
    original_find_version = crud.find_version

    async def delete_during_find_version(
        session: AsyncSession, target_project_id: UUID, revision: int
    ) -> Version | None:
        """读取目标快照后模拟并发删除项目。

        Args: session, target_project_id, revision。
        """
        version = await original_find_version(
            session, target_project_id, revision
        )
        await crud.remove_project(session, owner, target_project_id)
        return version

    monkeypatch.setattr(crud, "find_version", delete_during_find_version)

    with pytest.raises(ProjectMissing, match="不存在或不可访问"):
        await service.restore(
            owner,
            project_id,
            HierarchyRestore(revision=1, target_revision=1),
        )


async def test_append_version_snapshot_trims_versions_beyond_history_limit(
    sqlite_db: tuple[AsyncEngine, _SqliteDatabase],
) -> None:
    """验证版本快照写入后仅保留最近上限条不可变历史。Args: sqlite_db。"""
    _engine, db = sqlite_db
    owner = uuid4()
    project_id = await _seed_project(db, owner, _doc("裁剪测试"))
    dumped = _doc("裁剪测试").model_dump(mode="json", by_alias=True)

    async with db.session() as session:
        await ensure_project_exists(session, owner, project_id)
        for revision in range(2, HISTORY_LIMIT + 3):
            await crud.append_version_snapshot(
                session,
                project_id=project_id,
                revision=revision,
                document=dumped,
            )
        revisions = list(
            await session.scalars(
                select(Version.revision)
                .where(Version.project_id == project_id)
                .order_by(Version.revision.asc())
            )
        )
    assert len(revisions) == HISTORY_LIMIT
    assert revisions[0] == 3
    assert revisions[-1] == HISTORY_LIMIT + 2


async def test_container_exposes_singleton_project_service(
    settings: Settings,
) -> None:
    """验证容器预装配项目服务单例且请求依赖直接复用该实例。

    Args: settings。
    """
    container = build_container(settings)
    try:
        assert isinstance(container.projects, ProjectService)
        assert container.projects.database is container.database
        assert container.projects.idempotency is container.idempotency
        assert get_service(container) is container.projects
        assert get_service(container) is get_service(container)
    finally:
        await container.database.dispose()
        await container.cache.close()


def test_version_model_omits_redundant_single_column_project_index() -> None:
    """验证版本模型仅保留复合唯一约束而不再定义冗余单列项目索引。"""
    index_names = {index.name for index in Version.__table__.indexes}
    assert "ix_hierarchy_versions_project_id" not in index_names
    unique_columns = [
        tuple(column.name for column in constraint.columns)
        for constraint in Version.__table__.constraints
        if isinstance(constraint, UniqueConstraint)
    ]
    assert ("project_id", "revision") in unique_columns


def _load_migration_0003() -> ModuleType:
    """加载移除冗余索引的迁移脚本模块。"""
    path = (
        Path(__file__).resolve().parents[2]
        / "migrations"
        / "versions"
        / "0003_drop_redundant_version_project_index.py"
    )
    spec = importlib.util.spec_from_file_location(
        "hierarchy_migration_0003", path
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_0003_handles_postgresql_and_mysql_dialects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 0003 收缩迁移在 PostgreSQL 与 MySQL 下均支持可逆升降级。

    Args: monkeypatch。
    """
    migration = _load_migration_0003()
    assert migration.revision == "hierarchy_0003"
    assert migration.down_revision == "hierarchy_0002"

    pg_calls: list[tuple[str, Any]] = []
    pg_context = SimpleNamespace(
        dialect=SimpleNamespace(name="postgresql"),
        as_sql=False,
        autocommit_block=nullcontext,
    )
    monkeypatch.setattr(migration.op, "get_context", lambda: pg_context)
    monkeypatch.setattr(
        migration.op, "execute", lambda sql: pg_calls.append(("execute", sql))
    )
    monkeypatch.setattr(
        migration.op,
        "drop_index",
        lambda name, **kwargs: pg_calls.append(("drop_index", (name, kwargs))),
    )
    monkeypatch.setattr(
        migration.op,
        "create_index",
        lambda name, table, cols, **kwargs: pg_calls.append(
            ("create_index", (name, table, cols, kwargs))
        ),
    )

    migration.upgrade()
    assert ("execute", "SET lock_timeout = '3s'") in pg_calls
    assert (
        "drop_index",
        (
            "ix_hierarchy_versions_project_id",
            {
                "table_name": "hierarchy_versions",
                "schema": "hierarchy",
                "if_exists": True,
                "postgresql_concurrently": True,
            },
        ),
    ) in pg_calls

    pg_calls.clear()
    migration.downgrade()
    assert any(kind == "create_index" for kind, _ in pg_calls)

    mysql_calls: list[tuple[str, Any]] = []
    mysql_context = SimpleNamespace(
        dialect=SimpleNamespace(name="mysql"),
        as_sql=False,
    )
    fake_bind = SimpleNamespace(
        get_execution_options=lambda: {
            "schema_translate_map": {"hierarchy": "dt_hierarchy"}
        }
    )
    present_indexes: list[dict[str, str]] = [
        {"name": "ix_hierarchy_versions_project_id"}
    ]
    inspected_schemas: list[str] = []

    class _FakeInspector:
        """提供可控索引列表的测试检查器。"""

        def get_indexes(
            self, _table: str, *, schema: str
        ) -> list[dict[str, str]]:
            """记录查询模式名并返回预设索引列表。Args: _table, schema。"""
            inspected_schemas.append(schema)
            return list(present_indexes)

    monkeypatch.setattr(migration.op, "get_context", lambda: mysql_context)
    monkeypatch.setattr(migration.op, "get_bind", lambda: fake_bind)
    monkeypatch.setattr(
        migration,
        "set_migration_timeouts",
        lambda _bind, **kwargs: mysql_calls.append(("timeouts", kwargs)),
    )
    monkeypatch.setattr(migration.sa, "inspect", lambda _b: _FakeInspector())
    monkeypatch.setattr(
        migration.op,
        "drop_index",
        lambda name, **kwargs: mysql_calls.append(
            ("drop_index", (name, kwargs))
        ),
    )
    monkeypatch.setattr(
        migration.op,
        "create_index",
        lambda name, table, cols, **kwargs: mysql_calls.append(
            ("create_index", (name, table, cols, kwargs))
        ),
    )

    migration.upgrade()
    assert inspected_schemas == ["dt_hierarchy"]
    assert (
        "drop_index",
        (
            "ix_hierarchy_versions_project_id",
            {"table_name": "hierarchy_versions", "schema": "hierarchy"},
        ),
    ) in mysql_calls

    mysql_calls.clear()
    present_indexes.clear()
    migration.downgrade()
    assert (
        "create_index",
        (
            "ix_hierarchy_versions_project_id",
            "hierarchy_versions",
            ["project_id"],
            {"schema": "hierarchy"},
        ),
    ) in mysql_calls
