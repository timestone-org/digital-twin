"""台账列表默认排序、死代码清理与关键保留能力契约。"""

import inspect
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import httpx
from sqlalchemy import CheckConstraint, MetaData, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    create_async_engine,
)
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import DefaultClause

from lib.auth import CallerContext
from lib.db import CrudBase
from lib.web import PageParams, create_app
from platform_server import deps as platform_deps
from platform_server.apps.dataset import services as dataset_services
from platform_server.apps.dataset.api import dataset_tables
from platform_server.apps.dataset.catalog import DATASET_VIEW
from platform_server.apps.dataset.crud import (
    DatasetRecordStore,
    RecordCrud,
    TdengineRecordStore,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.crud import table as table_crud_module
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.services import (
    analysis_provider,
    table_service,
)
from platform_server.apps.dataset.services.bucket_grid import (
    BucketGrid,
    BucketSelection,
)
from platform_server.apps.dataset.services.live_publisher import (
    DatabaseDatasetLookup,
    DatasetLookup,
)
from platform_server.settings import API_PREFIX, DB_SCHEMA

VIEWER_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000d1")  # 测试只读用户 ID
BASE_TS = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 示例基准时刻


def _dataset_sqlite_metadata() -> MetaData:
    """将台账定义表与列定义表复制为 SQLite 可建表的元数据。"""
    metadata = MetaData()
    for table_name in ("dataset_tables", "dataset_columns"):
        source = DatasetTable.metadata.tables[f"{DB_SCHEMA}.{table_name}"]
        copied = source.to_metadata(metadata)
        copied.indexes.clear()
        for constraint in list(copied.constraints):
            if isinstance(constraint, CheckConstraint):
                copied.constraints.remove(constraint)
        for column in copied.columns:
            default = column.server_default
            if isinstance(default, DefaultClause) and "now()" in str(
                default.arg
            ):
                column.server_default = DefaultClause(text("CURRENT_TIMESTAMP"))
    return metadata


async def _open_dataset_sqlite() -> AsyncEngine:
    """创建包含台账与列定义表的内存 SQLite 异步引擎。"""
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        execution_options={"schema_translate_map": {DB_SCHEMA: None}},
    )
    async with engine.begin() as connection:
        await connection.run_sync(_dataset_sqlite_metadata().create_all)
    return engine


def _make_table(code: str, name: str) -> DatasetTable:
    """构造测试用台账定义 ORM 实例。Args: code, name。"""
    return DatasetTable(
        code=code,
        name=name,
        description=None,
        collect_mode="manual",
        collect_interval_ms=60_000,
        retention_days=None,
        is_enabled=True,
        created_at=BASE_TS,
        updated_at=BASE_TS,
    )


def _make_column(table_id: uuid.UUID, key: str) -> DatasetColumn:
    """构造测试用台账列定义 ORM 实例。Args: table_id, key。"""
    return DatasetColumn(
        table_id=table_id,
        key=key,
        name=key,
        data_type="number",
        source="manual",
        agg="avg",
        order_index=0,
        is_required=False,
        created_at=BASE_TS,
        updated_at=BASE_TS,
    )


def test_dataset_dead_code_removed_and_guardrails_preserved() -> None:
    """验证台账模块已移除零调用死代码且保留关键公开能力。"""
    assert not hasattr(table_crud_module, "SORTABLE")
    assert "sort" not in inspect.signature(table_service.list_tables).parameters

    assert not hasattr(record_crud, "count_by_table")
    assert not hasattr(DatasetRecordStore, "count_by_table")
    assert not hasattr(TdengineRecordStore, "count_by_table")
    assert not hasattr(record_crud, "add")
    assert not issubclass(RecordCrud, CrudBase)
    assert not isinstance(record_crud, CrudBase)

    assert not hasattr(DatasetLookup, "code_map")
    assert not hasattr(DatabaseDatasetLookup, "code_map")
    assert hasattr(table_crud, "code_to_id")
    assert hasattr(table_crud, "all_codes")
    assert hasattr(table_crud, "get_by_code")

    assert not hasattr(analysis_provider, "registered_providers")
    assert "registered_providers" not in analysis_provider.__all__
    assert not hasattr(dataset_services, "registered_providers")
    assert "registered_providers" not in dataset_services.__all__

    assert not hasattr(BucketSelection, "take")
    assert not hasattr(BucketGrid, "ceil")
    assert not hasattr(BucketGrid, "count")
    assert hasattr(BucketSelection, "count")


async def test_list_tables_orders_by_default_code_via_service_and_route() -> (
    None
):
    """验证台账列表服务与路由按默认编码升序稳定分页并支持关键词筛选。"""
    engine = await _open_dataset_sqlite()
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            table_z = _make_table("tbl_z", "蒸汽台账")
            table_a = _make_table("tbl_a", "用电台账")
            table_m = _make_table("tbl_m", "用水台账")
            session.add_all([table_z, table_a, table_m])
            await session.flush()
            session.add(_make_column(table_a.id, "kwh"))
            await session.commit()

        async with AsyncSession(engine, expire_on_commit=False) as session:
            page = await table_service.list_tables(
                session, keyword=None, page=PageParams(page=1, size=10)
            )
            filtered = await table_service.list_tables(
                session, keyword="用电", page=PageParams(page=1, size=10)
            )
        assert page.total == 3
        assert [item.code for item in page.items] == [
            "tbl_a",
            "tbl_m",
            "tbl_z",
        ]
        assert [item.column_count for item in page.items] == [1, 0, 0]
        assert [item.code for item in filtered.items] == ["tbl_a"]

        app = create_app(
            title="Dataset Table List Test",
            prefix=API_PREFIX,
            routers=(dataset_tables.router,),
        )
        caller = CallerContext(
            user_id=VIEWER_ID,
            username="viewer",
            role="viewer",
            permissions=frozenset({DATASET_VIEW}),
        )

        async def yield_session() -> AsyncIterator[AsyncSession]:
            """向路由注入内存 SQLite 测试会话。"""
            async with AsyncSession(engine, expire_on_commit=False) as session:
                yield session

        app.dependency_overrides[platform_deps.get_session] = yield_session
        app.dependency_overrides[platform_deps.get_caller] = lambda: caller

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver"
        ) as client:
            response = await client.get(f"{API_PREFIX}/dataset-tables")
            filtered_response = await client.get(
                f"{API_PREFIX}/dataset-tables", params={"q": "tbl_m"}
            )
        assert response.status_code == 200
        body = response.json()["data"]
        assert body["total"] == 3
        assert [item["code"] for item in body["items"]] == [
            "tbl_a",
            "tbl_m",
            "tbl_z",
        ]
        assert [item["column_count"] for item in body["items"]] == [1, 0, 0]
        assert filtered_response.status_code == 200
        assert [
            item["code"] for item in filtered_response.json()["data"]["items"]
        ] == ["tbl_m"]
    finally:
        await engine.dispose()
