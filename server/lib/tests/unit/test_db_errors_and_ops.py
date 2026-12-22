"""验证跨关系型数据库错误分类、表达式编译、DML 原语与事务锁分发契约。"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy import Column, Integer, MetaData, String, Table, select
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects import postgresql as pg_dialect
from sqlalchemy.dialects import sqlite as sqlite_dialect
from sqlalchemy.exc import DBAPIError, PendingRollbackError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DbErrorKind,
    RowLockMode,
    acquire_tx_lock,
    acquire_tx_locks,
    cast_utc_datetime,
    classify_db_error,
    classify_mysql_error,
    classify_postgres_error,
    clock_now_expr,
    commit_before_receipt,
    count_where,
    delete_matching,
    dialect_name_of,
    ensure_tx_lock_table,
    extract_constraint_name,
    icontains_ci,
    ilike_ci,
    insert_if_absent,
    json_contains,
    json_equals,
    json_text,
    lock_key_int64,
    lock_rows,
    make_declarative_base,
    nulls_first,
    nulls_last,
    portable_json,
    register_paired_session,
    register_tx_lock_table,
    trim_leading,
    update_matching,
    upsert_do_nothing,
    upsert_do_update,
)
from lib.db.commit import CommitOutcomeUnknown


class _FakePgError(Exception):
    """模拟携带 SQLSTATE 与约束名的 PostgreSQL 驱动异常。"""

    def __init__(
        self,
        sqlstate: str | None,
        *,
        pgcode: str | None = None,
        constraint_name: str | None = None,
    ) -> None:
        """初始化模拟 PostgreSQL 异常属性。

        Args: sqlstate, pgcode, constraint_name。
        """
        super().__init__(sqlstate or pgcode or "pg error")
        self.sqlstate = sqlstate
        self.pgcode = pgcode
        self.constraint_name = constraint_name


class _FakeMysqlError(Exception):
    """模拟携带整数错误号与约束文本的 MySQL 驱动异常。"""

    def __init__(self, errno: int, message: str) -> None:
        """初始化模拟 MySQL 异常参数。

        Args: errno, message。
        """
        super().__init__(errno, message)
        self.errno = errno


def _compile(expr: Any, dialect: Any) -> str:
    """在指定 SQLAlchemy 方言下编译 SQL 表达式为文本。

    Args: expr, dialect。
    """
    return str(expr.compile(dialect=dialect))


def test_error_classifier_maps_postgres_and_mysql_codes_and_constraints() -> (
    None
):
    """验证 PostgreSQL 与 MySQL 各类错误码归一化分类及约束名提取。"""
    pg_unique = DBAPIError(
        None, None, _FakePgError("23505", constraint_name="uq_users_name")
    )
    pg_result = classify_db_error(pg_unique)
    assert pg_result.kind == DbErrorKind.UNIQUE_VIOLATION
    assert pg_result.constraint_name == "uq_users_name"
    assert pg_result.is_confirmed_rollback is True

    for state, expected_kind in (
        ("23503", DbErrorKind.FK_VIOLATION),
        ("23514", DbErrorKind.CHECK_VIOLATION),
        ("23502", DbErrorKind.NOT_NULL_VIOLATION),
        ("23000", DbErrorKind.UNKNOWN),
        ("22P02", DbErrorKind.DATA_EXCEPTION),
        ("40P01", DbErrorKind.DEADLOCK),
        ("40000", DbErrorKind.UNKNOWN),
        ("55P03", DbErrorKind.LOCK_TIMEOUT),
        ("57014", DbErrorKind.STATEMENT_TIMEOUT),
        ("99999", DbErrorKind.UNKNOWN),
    ):
        pg_error = DBAPIError(None, None, _FakePgError(state))
        assert classify_postgres_error(pg_error).kind == expected_kind

    wrapped_cause = RuntimeError("outer")
    wrapped_cause.__cause__ = _FakePgError(None, pgcode="23503")
    assert (
        classify_db_error(
            DBAPIError(None, None, wrapped_cause), dialect_name="postgresql"
        ).kind
        == DbErrorKind.FK_VIOLATION
    )
    assert (
        classify_postgres_error(PendingRollbackError("x")).is_confirmed_rollback
        is True
    )
    assert (
        classify_postgres_error(RuntimeError("plain")).kind
        == DbErrorKind.UNKNOWN
    )
    assert (
        classify_postgres_error(
            DBAPIError(None, None, _FakePgError("08007"))
        ).is_outcome_unknown
        is True
    )

    my_unique = DBAPIError(
        None,
        None,
        _FakeMysqlError(1062, "Duplicate entry 'a' for key 'tbl.uq_tbl_code'"),
    )
    mysql_result = classify_db_error(my_unique)
    assert mysql_result.kind == DbErrorKind.UNIQUE_VIOLATION
    assert mysql_result.constraint_name == "uq_tbl_code"
    assert mysql_result.vendor_code == 1062
    assert mysql_result.is_confirmed_rollback is True

    my_fk = DBAPIError(
        None,
        None,
        _FakeMysqlError(
            1452,
            "Cannot add child row: CONSTRAINT `fk_child_parent` FOREIGN KEY",
        ),
    )
    assert classify_mysql_error(my_fk).constraint_name == "fk_child_parent"
    my_ck = DBAPIError(
        None,
        None,
        _FakeMysqlError(
            3819, "Check constraint 'ck_rows_positive' is violated."
        ),
    )
    assert classify_mysql_error(my_ck).constraint_name == "ck_rows_positive"
    assert classify_mysql_error(my_ck).kind == DbErrorKind.CHECK_VIOLATION

    for errno, expected_kind in (
        (1048, DbErrorKind.NOT_NULL_VIOLATION),
        (1366, DbErrorKind.DATA_EXCEPTION),
        (1213, DbErrorKind.DEADLOCK),
        (1205, DbErrorKind.LOCK_TIMEOUT),
        (3572, DbErrorKind.LOCK_TIMEOUT),
        (3024, DbErrorKind.STATEMENT_TIMEOUT),
        (9999, DbErrorKind.UNKNOWN),
    ):
        mysql_error = DBAPIError(None, None, _FakeMysqlError(errno, "msg"))
        assert (
            classify_db_error(mysql_error, dialect_name="mysql").kind
            == expected_kind
        )

    assert (
        classify_mysql_error(PendingRollbackError("x")).is_confirmed_rollback
        is True
    )
    assert (
        classify_mysql_error(RuntimeError("plain")).kind == DbErrorKind.UNKNOWN
    )
    assert (
        classify_mysql_error(
            DBAPIError(None, None, _FakeMysqlError(2013, "Lost connection"))
        ).is_outcome_unknown
        is True
    )
    assert (
        classify_db_error(PendingRollbackError("x")).is_confirmed_rollback
        is True
    )
    assert (
        classify_db_error(
            DBAPIError(
                None, None, RuntimeError("drop"), connection_invalidated=True
            )
        ).is_outcome_unknown
        is True
    )
    named_only = DBAPIError(
        None, None, _FakePgError(None, constraint_name="fk_only_named")
    )
    assert classify_db_error(named_only).constraint_name == "fk_only_named"
    assert classify_db_error(RuntimeError("other")).kind == DbErrorKind.UNKNOWN
    assert extract_constraint_name(RuntimeError("no constraint")) is None


async def test_commit_before_receipt_handles_mysql_confirmed_and_unknown() -> (
    None
):
    """验证提交前确认机制能区分 MySQL 已回滚、附属会话提交与结果未确认错误。"""
    session = AsyncMock(spec=AsyncSession)
    session.info = {}
    dup = DBAPIError(None, None, _FakeMysqlError(1062, "Duplicate"))
    session.commit.side_effect = dup
    with pytest.raises(DBAPIError) as caught:
        await commit_before_receipt(session)
    assert caught.value is dup
    session.rollback.assert_awaited_once()

    lost = DBAPIError(None, None, _FakeMysqlError(2013, "Lost connection"))
    session.commit.side_effect = lost
    with pytest.raises(CommitOutcomeUnknown):
        await commit_before_receipt(session)

    primary = AsyncMock(spec=AsyncSession)
    primary.info = {}
    secondary = AsyncMock(spec=AsyncSession)
    secondary.info = {}
    register_paired_session(primary, secondary)
    await commit_before_receipt(primary)
    primary.commit.assert_awaited_once()
    secondary.commit.assert_awaited_once()


def test_expr_and_row_lock_helpers_compile_for_both_dialects() -> None:
    """验证可移植查询表达式与行锁模式在双方的编译结果。"""
    pg = pg_dialect.dialect()
    my = mysql_dialect.dialect()
    meta = MetaData()
    tbl = Table(
        "items",
        meta,
        Column("id", Integer, primary_key=True),
        Column("name", String(64)),
        Column("rank", Integer),
        Column("payload", portable_json()),
    )
    assert "lower(items.name) LIKE" in _compile(ilike_ci(tbl.c.name, "%A%"), my)
    assert "lower(items.name) LIKE" in _compile(
        icontains_ci(tbl.c.name, "a_b"), my
    )
    assert "TRIM(LEADING" in _compile(trim_leading(tbl.c.name, "0"), pg)
    assert "TRIM(LEADING '0'" in _compile(trim_leading(tbl.c.name, "0"), my)
    assert "TRIM(LEADING '/'" in _compile(trim_leading(tbl.c.name, "/"), my)
    assert "ltrim(" in _compile(
        trim_leading(tbl.c.name, "0"), sqlite_dialect.dialect()
    )
    assert "CASE WHEN" in _compile(count_where(tbl.c.id > 0), my)
    assert "NULLS FIRST" in _compile(
        select(tbl.c.id).order_by(
            *nulls_first(tbl.c.rank, dialect_name="postgresql")
        ),
        pg,
    )
    assert "ORDER BY items.`rank` ASC" in _compile(
        select(tbl.c.id).order_by(
            *nulls_first(tbl.c.rank, dialect_name="mysql")
        ),
        my,
    )
    assert "NULLS LAST" in _compile(
        select(tbl.c.id).order_by(
            *nulls_last(tbl.c.rank, dialect_name="postgresql")
        ),
        pg,
    )
    assert "ORDER BY items.`rank` DESC" in _compile(
        select(tbl.c.id).order_by(
            *nulls_last(tbl.c.rank, dialect_name="mysql")
        ),
        my,
    )
    my_json_text = _compile(
        json_text(tbl.c.payload, "a", "b", dialect_name="mysql"), my
    )
    assert "json_unquote" in my_json_text
    assert "CASE WHEN" in my_json_text
    assert "COLLATE utf8mb4_bin" in my_json_text
    assert "utf8mb4_0900_bin" in my_json_text
    assert "->>" in _compile(
        json_text(tbl.c.payload, "a", "b", dialect_name="postgresql"), pg
    )
    assert "json_contains" in _compile(
        json_contains(tbl.c.payload, {"k": True}, dialect_name="mysql"), my
    )
    assert "json_contains(items.payload, %s, %s)" in _compile(
        json_contains(
            tbl.c.payload, [{"op": "x"}], dialect_name="mysql", path=("nodes",)
        ),
        my,
    )
    assert "@>" in _compile(
        json_contains(tbl.c.payload, {"k": True}, dialect_name="postgresql"), pg
    )
    assert "@>" in _compile(
        json_contains(
            tbl.c.payload,
            [{"op": "x"}],
            dialect_name="postgresql",
            path=("nodes",),
        ),
        pg,
    )
    compiled_eq = json_equals(
        tbl.c.payload, [["A"]], dialect_name="mysql"
    ).compile(dialect=my)
    assert "CAST(" in str(compiled_eq)
    assert list(compiled_eq.params.values()) == ['[["A"]]']
    assert "items.payload =" in _compile(
        json_equals(tbl.c.payload, [["A"]], dialect_name="postgresql"), pg
    )
    assert "TIMESTAMP WITH TIME ZONE" in _compile(
        cast_utc_datetime(tbl.c.name), pg
    )
    my_dt = _compile(cast_utc_datetime(tbl.c.name), my)
    assert "DATETIME(6)" in my_dt
    assert "'+00:00'" in my_dt
    assert "FOR KEY SHARE" in _compile(
        lock_rows(
            select(tbl), dialect_name="postgresql", mode=RowLockMode.KEY_SHARED
        ),
        pg,
    )
    assert "LOCK IN SHARE MODE" in _compile(
        lock_rows(
            select(tbl), dialect_name="mysql", mode=RowLockMode.KEY_SHARED
        ),
        my,
    )
    assert "FOR UPDATE SKIP LOCKED" in _compile(
        lock_rows(
            select(tbl),
            dialect_name="mysql",
            mode=RowLockMode.NO_KEY_UPDATE,
            is_skip_locked=True,
        ),
        my,
    )


async def test_ops_and_locks_dispatch_cleanly_on_mock_sessions() -> None:
    """验证 DML 辅助原语与事务锁在未绑定及不同方言会话上的分发行为。"""
    base = make_declarative_base("demo")

    class Item(base):  # type: ignore[misc]  # 动态声明基类
        """用于验证 DML 原语的示例模型。"""

        __tablename__ = "demo_items"
        id: Mapped[int] = mapped_column(Integer, primary_key=True)
        code: Mapped[str] = mapped_column(String(32), unique=True)

    lock_tbl = register_tx_lock_table(base.metadata)
    assert register_tx_lock_table(base.metadata) is lock_tbl
    assert isinstance(lock_key_int64("k"), int)
    assert lock_key_int64("k") == lock_key_int64("k")

    unbound = MagicMock(spec=AsyncSession)
    unbound.bind = None
    assert dialect_name_of(unbound) == "postgresql"
    assert clock_now_expr("mysql") is not None
    assert clock_now_expr(unbound) is not None

    conn = MagicMock(spec=AsyncConnection)
    conn.dialect = mysql_dialect.dialect()
    assert dialect_name_of(conn) == "mysql"

    pg_conn = AsyncMock(spec=AsyncConnection)
    pg_conn.dialect = pg_dialect.dialect()
    await ensure_tx_lock_table(pg_conn, schema="demo")
    pg_conn.run_sync.assert_not_awaited()

    my_conn = AsyncMock(spec=AsyncConnection)
    my_conn.dialect = mysql_dialect.dialect()
    await ensure_tx_lock_table(my_conn, schema="demo")
    my_conn.run_sync.assert_awaited_once()

    pg_session = AsyncMock(spec=AsyncSession)
    pg_session.bind = MagicMock(dialect=pg_dialect.dialect())
    pg_session.execute.return_value = MagicMock(rowcount=1)
    pg_session.scalar.return_value = True
    assert await upsert_do_nothing(pg_session, Item, []) == 0
    assert (
        await insert_if_absent(pg_session, Item, {"id": 1, "code": "a"}) is True
    )
    assert (
        await upsert_do_nothing(
            pg_session, Item, {"id": 1, "code": "a"}, constraint="uq_code"
        )
        == 1
    )
    assert (
        await upsert_do_nothing(
            pg_session, Item, {"id": 1, "code": "a"}, index_elements=[Item.code]
        )
        == 1
    )
    await upsert_do_update(
        pg_session,
        Item,
        {"id": 1, "code": "a"},
        index_elements=[Item.code],
        set_={"code": "b"},
    )
    assert (
        await update_matching(pg_session, Item, [Item.id == 1], {"code": "c"})
        == 1
    )
    assert await delete_matching(pg_session, Item, [Item.id == 1]) == 1
    assert await acquire_tx_lock(pg_session, "lock:a", is_try_only=True) is True
    assert await acquire_tx_lock(pg_session, "lock:a", is_shared=True) is True
    await acquire_tx_locks(pg_session, ["b", "a"])

    my_session = AsyncMock(spec=AsyncSession)
    my_session.bind = MagicMock(dialect=mysql_dialect.dialect())
    my_session.execute.return_value = MagicMock(rowcount=1)
    my_session.scalars.side_effect = [
        MagicMock(all=MagicMock(return_value=[1])),
        MagicMock(all=MagicMock(return_value=[1, 2])),
        DBAPIError(None, None, _FakeMysqlError(3572, "NOWAIT lock failed")),
    ]
    assert (
        await insert_if_absent(my_session, Item, {"id": 1, "code": "a"}) is True
    )
    await upsert_do_update(
        my_session,
        Item,
        {"id": 1, "code": "a"},
        index_elements=[Item.code],
        set_={"code": "b"},
    )
    assert await acquire_tx_lock(my_session, "x" * 160, schema="demo") is True
    await acquire_tx_locks(my_session, ["key-b", "key-a"], schema="demo")
    assert (
        await acquire_tx_lock(
            my_session, "lock:a", is_try_only=True, schema="demo"
        )
        is False
    )
    my_session.scalars.side_effect = DBAPIError(
        None, None, _FakeMysqlError(1062, "unexpected")
    )
    with pytest.raises(DBAPIError):
        await acquire_tx_lock(
            my_session, "lock:a", is_try_only=True, schema="demo"
        )

    other_session = AsyncMock(spec=AsyncSession)
    other_session.bind = MagicMock(dialect=MagicMock(name="oracle"))
    other_session.bind.dialect.name = "oracle"
    with pytest.raises(ValueError, match="暂不支持"):
        await acquire_tx_lock(other_session, "x")

    sq_session = AsyncMock(spec=AsyncSession)
    sq_session.bind = MagicMock(dialect=sqlite_dialect.dialect())
    assert await acquire_tx_lock(sq_session, "x") is True
    with pytest.raises(ValueError, match="暂不支持"):
        await upsert_do_nothing(sq_session, Item, {"id": 1, "code": "a"})
    with pytest.raises(ValueError, match="暂不支持"):
        await upsert_do_update(
            sq_session,
            Item,
            {"id": 1, "code": "a"},
            index_elements=[Item.code],
            set_={"code": "b"},
        )
