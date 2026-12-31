"""以同一套 L3 契约用例在真实 PostgreSQL 与 MySQL 上验证关系型数据库适配层。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta, timezone

import pytest
from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    select,
    text,
)
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    Database,
    DbErrorKind,
    DialectSql,
    NamespaceConfig,
    RowLockMode,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    acquire_tx_lock,
    classify_db_error,
    clock_now_expr,
    count_where,
    delete_matching,
    ensure_tx_lock_table_sync,
    icontains_ci,
    insert_if_absent,
    json_array_default,
    json_contains,
    json_object_default,
    json_text,
    lock_rows,
    make_declarative_base,
    nulls_first,
    portable_array,
    portable_json,
    portable_key_string,
    portable_uuid,
    text_array_default,
    update_matching,
    upsert_do_nothing,
    upsert_do_update,
    utc_datetime,
)

LOGICAL_SCHEMA = "lib_contract_rel"  # 逻辑测试模式名
Base = make_declarative_base(LOGICAL_SCHEMA)


class ContractParent(UuidPrimaryKeyMixin, TimestampMixin, Base):  # type: ignore[misc]  # 动态声明基类
    """用于验证多方言列类型、约束、默认值与大小写语义的父表模型。"""

    __tablename__ = "contract_parents"
    __table_args__ = (
        UniqueConstraint("code", name="uq_contract_parents_code"),
        CheckConstraint("length(code) > 0", name="code_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(meta_json) = 'object'",
                mysql="JSON_TYPE(meta_json) = 'OBJECT'",
            ),
            name="meta_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="code ~ '^[A-Za-z0-9_]+$'",
                mysql="REGEXP_LIKE(code, '^[A-Za-z0-9_]+$')",
            ),
            name="code_chars",
        ),
    )

    code: Mapped[str] = mapped_column(portable_key_string(64), nullable=False)
    rank: Mapped[int | None] = mapped_column(Integer, nullable=True)
    event_at: Mapped[datetime | None] = mapped_column(
        utc_datetime(), nullable=True
    )
    meta_json: Mapped[dict[str, object]] = mapped_column(
        portable_json(),
        nullable=False,
        default=dict,
        server_default=json_object_default(),
    )
    items_json: Mapped[list[object]] = mapped_column(
        portable_json(),
        nullable=False,
        default=list,
        server_default=json_array_default(),
    )
    tags: Mapped[list[str]] = mapped_column(
        portable_array(String),
        nullable=False,
        default=list,
        server_default=text_array_default(),
    )
    ref_ids: Mapped[tuple[uuid.UUID, ...]] = mapped_column(
        portable_array(portable_uuid(), is_frozen=True, is_uuid_items=True),
        nullable=False,
        default=tuple,
    )


class ContractChild(UuidPrimaryKeyMixin, Base):  # type: ignore[misc]  # 动态声明基类
    """用于验证跨方言外键约束与错误分类的子表模型。"""

    __tablename__ = "contract_children"

    parent_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey(
            f"{LOGICAL_SCHEMA}.contract_parents.id", ondelete="RESTRICT"
        ),
        nullable=False,
    )
    label: Mapped[str] = mapped_column(String(64), nullable=False)


@pytest.fixture
async def contract_db(
    relational_target: tuple[str, str],
) -> AsyncIterator[Database]:
    """在目标方言中准备独立物理命名空间及全部契约表并在结束后销毁。

    Args: relational_target。
    """
    dialect_name, dsn = relational_target
    suffix = uuid.uuid4().hex[:8]
    ns_config = NamespaceConfig(
        mode=("multi_database" if dialect_name == "mysql" else "multi_schema"),
        prefix=f"t{suffix}_",
    )
    physical = ns_config.resolve(LOGICAL_SCHEMA)
    translate_map = ns_config.translate_map((LOGICAL_SCHEMA,))
    handle = Database(
        dsn=dsn,
        dialect=dialect_name,
        schema_translate_map=translate_map,
    )
    async with handle.engine.begin() as conn:
        await conn.execute(text(handle.dialect.ensure_namespace_sql(physical)))
    async with handle.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        if not handle.dialect.capabilities.has_advisory_xact_lock:
            await conn.run_sync(
                lambda sync_conn: ensure_tx_lock_table_sync(
                    sync_conn, schema=physical
                )
            )
    yield handle
    drop_sql = (
        f"DROP DATABASE IF EXISTS `{physical}`"
        if dialect_name == "mysql"
        else f'DROP SCHEMA IF EXISTS "{physical}" CASCADE'
    )
    async with handle.engine.begin() as conn:
        await conn.execute(text(drop_sql))
    await handle.dispose()


async def test_types_case_sensitivity_utc_and_json_arrays_roundtrip(
    contract_db: Database,
) -> None:
    """验证 UUID、2099 年微秒 UTC、大小写敏感键、JSON 与数组往返一致。

    Args: contract_db。
    """
    shanghai = timezone(timedelta(hours=8))
    future_local = datetime(2099, 12, 31, 23, 59, 59, 654321, tzinfo=shanghai)
    expected_utc = future_local.astimezone(UTC)
    ref_one, ref_two = uuid.uuid4(), uuid.uuid4()

    async with contract_db.session() as session:
        first = ContractParent(
            code="Temp_1",
            rank=None,
            event_at=future_local,
            meta_json={"zone": "A1", "active": True},
            tags=["alpha", "beta"],
            ref_ids=(ref_one, ref_two),
        )
        second = ContractParent(
            code="temp_1",
            rank=10,
            event_at=None,
            meta_json={"zone": "B2", "active": False},
            tags=["gamma"],
            ref_ids=(),
        )
        session.add_all([first, second])
        await session.flush()
        assert first.created_at.tzinfo is not None
        assert first.updated_at.tzinfo is not None

    async with contract_db.session() as session:
        rows = (
            await session.scalars(
                select(ContractParent).order_by(
                    *nulls_first(
                        ContractParent.rank,
                        dialect_name=contract_db.dialect_name,
                    )
                )
            )
        ).all()
        assert [row.code for row in rows] == ["Temp_1", "temp_1"]
        assert rows[0].event_at == expected_utc
        assert rows[0].tags == ["alpha", "beta"]
        assert rows[0].ref_ids == (ref_one, ref_two)
        assert rows[0].items_json == []

        matched = (
            await session.scalars(
                select(ContractParent).where(
                    icontains_ci(ContractParent.code, "TEMP_"),
                    json_contains(
                        ContractParent.meta_json,
                        {"active": True},
                        dialect_name=contract_db.dialect_name,
                    ),
                )
            )
        ).all()
        assert [row.code for row in matched] == ["Temp_1"]

        zone_val = await session.scalar(
            select(
                json_text(
                    ContractParent.meta_json,
                    "zone",
                    dialect_name=contract_db.dialect_name,
                )
            ).where(ContractParent.code == "Temp_1")
        )
        assert zone_val == "A1"

        active_count = await session.scalar(
            select(count_where(ContractParent.rank.is_not(None)))
        )
        assert int(active_count or 0) == 1

        now_val = await session.scalar(select(clock_now_expr(session)))
        assert now_val is not None


async def test_upserts_dml_and_error_classification_match_across_dialects(
    contract_db: Database,
) -> None:
    """验证幂等插入、冲突更新、条件更新删除及唯一/外键/检查错误分类。

    Args: contract_db。
    """
    row_id = uuid.uuid4()
    async with contract_db.session() as session:
        inserted = await insert_if_absent(
            session,
            ContractParent,
            {
                "id": row_id,
                "code": "Node_1",
                "meta_json": {"v": 1},
                "items_json": [],
                "tags": [],
                "ref_ids": (),
            },
            index_elements=[ContractParent.code],
        )
        assert inserted is True
        duplicate = await insert_if_absent(
            session,
            ContractParent,
            {
                "id": uuid.uuid4(),
                "code": "Node_1",
                "meta_json": {"v": 2},
                "items_json": [],
                "tags": [],
                "ref_ids": (),
            },
            index_elements=[ContractParent.code],
        )
        assert duplicate is False
        assert (
            await upsert_do_nothing(
                session,
                ContractParent,
                [
                    {
                        "id": uuid.uuid4(),
                        "code": "Node_1",
                        "meta_json": {},
                        "items_json": [],
                        "tags": [],
                        "ref_ids": (),
                    },
                    {
                        "id": uuid.uuid4(),
                        "code": "Node_2",
                        "meta_json": {},
                        "items_json": [],
                        "tags": [],
                        "ref_ids": (),
                    },
                ],
                index_elements=[ContractParent.code],
            )
            == 1
        )
        await upsert_do_update(
            session,
            ContractParent,
            {
                "id": uuid.uuid4(),
                "code": "Node_1",
                "rank": 99,
                "meta_json": {"v": 3},
                "items_json": [],
                "tags": [],
                "ref_ids": (),
            },
            index_elements=[ContractParent.code],
            set_={"rank": 99},
        )
        updated = await update_matching(
            session,
            ContractParent,
            [ContractParent.code == "Node_1", ContractParent.rank == 99],
            {"rank": 100},
        )
        assert updated == 1

    with pytest.raises(IntegrityError) as unique_exc:
        async with contract_db.session() as session:
            session.add(ContractParent(code="Node_1", meta_json={}))
    classified_unique = classify_db_error(
        unique_exc.value, dialect_name=contract_db.dialect_name
    )
    assert classified_unique.kind == DbErrorKind.UNIQUE_VIOLATION
    assert classified_unique.constraint_name == "uq_contract_parents_code"

    with pytest.raises(IntegrityError) as fk_exc:
        async with contract_db.session() as session:
            session.add(ContractChild(parent_id=uuid.uuid4(), label="orphan"))
    classified_fk = classify_db_error(
        fk_exc.value, dialect_name=contract_db.dialect_name
    )
    assert classified_fk.kind == DbErrorKind.FK_VIOLATION

    with pytest.raises(DBAPIError) as ck_exc:
        async with contract_db.session() as session:
            session.add(ContractParent(code="bad-code!", meta_json={}))
    classified_ck = classify_db_error(
        ck_exc.value, dialect_name=contract_db.dialect_name
    )
    assert classified_ck.kind == DbErrorKind.CHECK_VIOLATION

    async with contract_db.session() as session:
        deleted = await delete_matching(
            session, ContractParent, [ContractParent.code == "Node_2"]
        )
        assert deleted == 1


async def test_concurrent_tx_locks_row_locks_and_session_locks(
    contract_db: Database,
) -> None:
    """验证事务互斥锁双连接争用、提交释放、行锁与会话锁契约。

    Args: contract_db。
    """
    async with contract_db.session() as session:
        session.add(ContractParent(code="LockTarget", rank=1, meta_json={}))

    async with contract_db.session() as holder:
        assert (
            await acquire_tx_lock(
                holder,
                "contract:mutex",
                is_try_only=True,
                schema=LOGICAL_SCHEMA,
            )
            is True
        )
        async with contract_db.session() as contender:
            assert (
                await acquire_tx_lock(
                    contender,
                    "contract:mutex",
                    is_try_only=True,
                    schema=LOGICAL_SCHEMA,
                )
                is False
            )

        locked_row = await holder.scalar(
            lock_rows(
                select(ContractParent).where(
                    ContractParent.code == "LockTarget"
                ),
                dialect_name=contract_db.dialect_name,
                mode=RowLockMode.EXCLUSIVE,
            )
        )
        assert locked_row is not None
        async with contract_db.session() as skipper:
            skipped = await skipper.scalar(
                lock_rows(
                    select(ContractParent).where(
                        ContractParent.code == "LockTarget"
                    ),
                    dialect_name=contract_db.dialect_name,
                    mode=RowLockMode.EXCLUSIVE,
                    is_skip_locked=True,
                )
            )
            assert skipped is None

    async with contract_db.session() as after_commit:
        assert (
            await acquire_tx_lock(
                after_commit,
                "contract:mutex",
                is_try_only=True,
                schema=LOGICAL_SCHEMA,
            )
            is True
        )

    acq_sql, acq_params = contract_db.dialect.session_lock_acquire_sql(
        "contract:session-lock", timeout_s=0
    )
    rel_sql, rel_params = contract_db.dialect.session_lock_release_sql(
        "contract:session-lock"
    )
    async with contract_db.engine.connect() as conn_a:
        got_a = await conn_a.scalar(text(acq_sql), acq_params)
        assert contract_db.dialect.is_session_lock_acquired(got_a) is True
        async with contract_db.engine.connect() as conn_b:
            got_b = await conn_b.scalar(text(acq_sql), acq_params)
            assert contract_db.dialect.is_session_lock_acquired(got_b) is False
        await conn_a.execute(text(rel_sql), rel_params)
        await conn_a.commit()
