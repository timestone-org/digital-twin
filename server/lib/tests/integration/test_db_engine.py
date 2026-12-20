"""验证数据库引擎的事务边界、模式隔离与探活契约。"""

import uuid
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import String, select, text
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import Database, UuidPrimaryKeyMixin, make_declarative_base

SCHEMA = "lib_engine_test"  # 测试专用数据库模式名
Base = make_declarative_base(SCHEMA)


class Row(Base, UuidPrimaryKeyMixin):  # type: ignore[misc]  # 声明基类由工厂动态造出，pyright 看不到它是类
    """用于验证数据库会话与模式隔离的测试表模型。"""

    __tablename__ = "rows"

    label: Mapped[str] = mapped_column(String(32), nullable=False)


class Boom(RuntimeError):
    """用于触发事务回滚路径的测试异常。"""


@pytest.fixture
async def database(postgres_dsn: str) -> AsyncIterator[Database]:
    """提供建好独立测试模式的数据库连接句柄并在结束后清理。

    Args: postgres_dsn。
    """
    handle = Database(dsn=postgres_dsn, search_path=SCHEMA)
    async with handle.engine.begin() as connection:
        await connection.execute(
            text(f'CREATE SCHEMA IF NOT EXISTS "{SCHEMA}"')
        )
        await connection.run_sync(Base.metadata.create_all)
    yield handle
    async with handle.engine.begin() as connection:
        await connection.execute(text(f'DROP SCHEMA "{SCHEMA}" CASCADE'))
    await handle.dispose()


async def labels(database: Database) -> list[str]:
    """查询并返回测试表中所有记录的排序标签列表。

    Args: database。
    """
    async with database.session() as session:
        rows = (await session.execute(select(Row))).scalars().all()
        return sorted(row.label for row in rows)


async def test_session_commits_on_a_clean_exit(database: Database) -> None:
    """验证会话上下文正常退出时自动提交写入。

    Args: database。
    """
    async with database.session() as session:
        session.add(Row(label="kept"))
    assert await labels(database) == ["kept"]


async def write_then_fail(database: Database) -> None:
    """在会话内写入并刷新后抛出异常以测试回滚。

    Args: database。
    """
    async with database.session() as session:
        session.add(Row(label="dropped"))
        await session.flush()
        raise Boom


async def test_session_rolls_back_when_the_block_raises(
    database: Database,
) -> None:
    """验证会话上下文内抛出异常时自动回滚写入。

    Args: database。
    """
    with pytest.raises(Boom):
        await write_then_fail(database)
    assert await labels(database) == []


async def flush_for_id_then_fail(database: Database) -> None:
    """刷新新实体获取主键后抛出异常以验证未提前提交。

    Args: database。
    """
    async with database.session() as session:
        row = Row(label="tmp")
        session.add(row)
        await session.flush()
        assert isinstance(row.id, uuid.UUID)
        raise Boom


async def test_flush_hands_back_an_id_without_committing(
    database: Database,
) -> None:
    """验证刷新操作可生成主键且不会提前提交事务。

    Args: database。
    """
    with pytest.raises(Boom):
        await flush_for_id_then_fail(database)
    assert await labels(database) == []


async def test_search_path_puts_tables_in_the_owning_schema(
    database: Database,
) -> None:
    """验证建表位置遵循配置的数据库模式搜索路径。

    Args: database。
    """
    async with database.engine.connect() as connection:
        found = await connection.execute(
            text(
                "SELECT table_schema FROM information_schema.tables"
                " WHERE table_name = 'rows'"
            )
        )
        assert SCHEMA in [row[0] for row in found]


async def test_ping_is_true_when_the_database_answers(
    database: Database,
) -> None:
    """验证数据库可达时探活返回真。

    Args: database。
    """
    assert await database.ping() is True


async def test_ping_returns_false_instead_of_raising() -> None:
    """验证数据库不可达时探活返回假而非抛异常。"""
    unreachable = Database(
        dsn="postgresql+asyncpg://nobody:nobody@127.0.0.1:1/none"
    )
    assert await unreachable.ping() is False
    await unreachable.dispose()
