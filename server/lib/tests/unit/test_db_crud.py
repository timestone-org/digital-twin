"""验证通用 CRUD 契约：分页与计数同口径、排序白名单及不自动提交事务。"""

import uuid
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import String, select
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import CrudBase, UuidPrimaryKeyMixin, make_declarative_base
from lib.errors.base import ValidationFailed

Base = make_declarative_base("")


class Note(Base, UuidPrimaryKeyMixin):  # type: ignore[misc]  # 声明基类由工厂动态造出，pyright 看不到它是类
    """供 CRUD 契约测试使用的最小记录模型。"""

    __tablename__ = "notes"

    title: Mapped[str] = mapped_column(String(64), nullable=False)
    body: Mapped[str] = mapped_column(String(64), nullable=False, default="")


notes = CrudBase(Note)


@pytest.fixture
async def session() -> AsyncIterator[AsyncSession]:
    """创建并销毁用于单测的异步数据库会话。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with factory() as opened:
        yield opened
    await engine.dispose()


async def seed(session: AsyncSession, *titles: str) -> list[Note]:
    """向会话中写入指定标题的测试记录并刷新。Args: session, titles。"""
    rows = [Note(title=title) for title in titles]
    for row in rows:
        notes.add(session, row)
    await session.flush()
    return rows


async def test_add_then_flush_gives_an_id_without_committing(
    session: AsyncSession,
) -> None:
    """验证新增后刷新可获得主键且保持事务未提交。Args: session。"""
    row = notes.add(session, Note(title="a"))
    await session.flush()
    assert isinstance(row.id, uuid.UUID)
    assert session.in_transaction()


async def test_get_returns_the_row_by_primary_key(
    session: AsyncSession,
) -> None:
    """验证按主键查询可返回对应记录。Args: session。"""
    [row] = await seed(session, "a")
    assert await notes.get(session, row.id) is row


async def test_get_returns_none_for_an_unknown_id(
    session: AsyncSession,
) -> None:
    """验证查询不存在的主键时返回 None。Args: session。"""
    assert await notes.get(session, uuid.uuid4()) is None


async def test_delete_removes_the_row(session: AsyncSession) -> None:
    """验证删除操作可移除指定记录。Args: session。"""
    [row] = await seed(session, "a")
    await notes.delete(session, row)
    await session.flush()
    assert await notes.get(session, row.id) is None


async def test_list_page_reports_the_total_of_the_whole_filter(
    session: AsyncSession,
) -> None:
    """验证分页查询返回过滤后的总条数而非当前页条数。Args: session。"""
    await seed(session, "a", "b", "c")
    rows, total = await notes.list_page(
        session, statement=select(Note), offset=0, limit=2
    )
    assert (len(rows), total) == (2, 3)


async def test_list_page_offset_walks_the_rest(session: AsyncSession) -> None:
    """验证分页偏移量能正确返回后续记录。Args: session。"""
    await seed(session, "a", "b", "c")
    rows, _ = await notes.list_page(
        session, statement=select(Note), offset=2, limit=2
    )
    assert len(rows) == 1


async def test_count_ignores_order_by_so_it_can_reuse_the_statement(
    session: AsyncSession,
) -> None:
    """验证计数查询忽略排序子句并可复用查询语句。Args: session。"""
    await seed(session, "a", "b")
    statement = select(Note).order_by(Note.title.desc())
    assert await notes.count(session, statement=statement) == 2


async def test_apply_changes_assigns_each_named_field() -> None:
    """验证字段更新辅助方法会按名称赋值。"""
    row = Note(title="a", body="x")
    notes.apply_changes(row, {"title": "b", "body": "y"})
    assert (row.title, row.body) == ("b", "y")


async def test_order_by_whitelist_falls_back_to_the_default(
    session: AsyncSession,
) -> None:
    """验证未指定排序参数时回退到默认排序。Args: session。"""
    await seed(session, "b", "a")
    statement = notes.order_by_whitelist(
        select(Note), sort=None, allowed={}, default=(Note.title.asc(),)
    )
    rows = (await session.execute(statement)).scalars().all()
    assert [row.title for row in rows] == ["a", "b"]


async def test_order_by_whitelist_honours_the_minus_prefix(
    session: AsyncSession,
) -> None:
    """验证排序白名单支持负号前缀表示降序。Args: session。"""
    await seed(session, "a", "b")
    statement = notes.order_by_whitelist(
        select(Note),
        sort="-title",
        allowed={"title": Note.title},
        default=(Note.title.asc(),),
    )
    rows = (await session.execute(statement)).scalars().all()
    assert [row.title for row in rows] == ["b", "a"]


async def test_order_by_whitelist_accepts_several_columns(
    session: AsyncSession,
) -> None:
    """验证排序白名单支持多列组合排序。Args: session。"""
    await seed(session, "a", "b")
    statement = notes.order_by_whitelist(
        select(Note),
        sort="body, -title",
        allowed={"title": Note.title, "body": Note.body},
        default=(),
    )
    rows = (await session.execute(statement)).scalars().all()
    assert [row.title for row in rows] == ["b", "a"]


def test_order_by_whitelist_rejects_a_field_outside_the_list() -> None:
    """验证排序字段不在白名单内时抛出校验错误。"""
    with pytest.raises(ValidationFailed) as caught:
        notes.order_by_whitelist(
            select(Note), sort="password", allowed={}, default=()
        )
    assert caught.value.details[0].field == "sort"
    assert caught.value.details[0].code == "unsupported_sort_field"
