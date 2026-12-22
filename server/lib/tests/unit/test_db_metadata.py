"""验证 ORM 声明基类与列混入的约束命名、schema 归属及时间列契约。"""

import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Index,
    String,
    UniqueConstraint,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.orm.attributes import set_committed_value

from lib.db import (
    NAMING_CONVENTION,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    make_declarative_base,
    resolve_dialect,
)
from lib.db.engine import _fill_timestamps, _session_class_for

Base = make_declarative_base("sample")


class Widget(Base, UuidPrimaryKeyMixin, TimestampMixin):  # type: ignore[misc]  # 声明基类由工厂动态造出，pyright 看不到它是类
    """供元数据与约束命名测试使用的示例模型。"""

    __tablename__ = "sample_widgets"
    __table_args__ = (
        UniqueConstraint("code", name=None),
        CheckConstraint("length(code) > 0", name="code_nonempty"),
        Index(None, "code"),
    )

    code: Mapped[str] = mapped_column(String(32), nullable=False)


def test_declarative_base_binds_every_table_to_its_own_schema() -> None:
    """验证声明基类为表绑定指定的 schema。"""
    assert Widget.__table__.schema == "sample"


def test_naming_convention_covers_all_five_constraint_kinds() -> None:
    """验证约束命名约定覆盖主键、外键、唯一键、检查和索引。"""
    assert set(NAMING_CONVENTION) == {"pk", "fk", "uq", "ck", "ix"}


def test_primary_key_is_named_after_the_table() -> None:
    """验证主键约束名包含表名前缀。"""
    assert Widget.__table__.primary_key.name == "pk_sample_widgets"


def test_unique_and_check_constraints_get_deterministic_names() -> None:
    """验证唯一约束和检查约束生成确定性名称。"""
    names = {constraint.name for constraint in Widget.__table__.constraints}
    assert "uq_sample_widgets_code" in names
    assert "ck_sample_widgets_code_nonempty" in names


def test_indexes_get_deterministic_names() -> None:
    """验证索引生成确定性名称。"""
    assert {index.name for index in Widget.__table__.indexes} == {
        "ix_sample_widgets_code"
    }


def test_primary_key_column_is_a_uuid_defaulting_to_uuid7() -> None:
    """验证主键列默认生成 UUIDv7 标识。"""
    column = Widget.__table__.c["id"]
    assert column.primary_key
    assert column.default is not None
    generated = column.default.arg(None)  # type: ignore[union-attr]  # ColumnDefault.arg 是可调用，SQLAlchemy 的标注给的是联合类型
    assert isinstance(generated, uuid.UUID)
    assert generated.version == 7


def test_timestamps_are_timestamptz_and_never_null() -> None:
    """验证时间戳列带时区、非空且配置服务端默认值。"""
    for name in ("created_at", "updated_at"):
        column = Widget.__table__.c[name]
        assert isinstance(column.type, DateTime)
        assert column.type.timezone is True
        assert column.nullable is False
        assert column.server_default is not None


def test_updated_at_has_an_onupdate_so_the_orm_maintains_it() -> None:
    """验证更新时间列配置了更新触发默认值。"""
    assert Widget.__table__.c["updated_at"].onupdate is not None


def test_eager_defaults_is_on_so_flush_does_not_leave_them_expired() -> None:
    """验证映射器开启即时默认值加载，避免非 PG 出现未加载列触发延迟查询。"""
    assert Widget.__mapper__.eager_defaults is True


def test_mapped_columns_are_typed_as_declared() -> None:
    """验证模型与混入的映射列注解与声明一致。"""
    assert Widget.__annotations__ == {"code": Mapped[str]}
    assert UuidPrimaryKeyMixin.__annotations__["id"] == Mapped[uuid.UUID]
    assert TimestampMixin.__annotations__["created_at"] == Mapped[datetime]


def test_session_class_for_dialect_uses_hook_only_without_returning() -> None:
    """验证仅不支持 RETURNING 的方言派生带时间戳补齐钩子的会话子类。"""
    pg_cls = _session_class_for(
        resolve_dialect("postgresql+asyncpg://u:p@localhost/db")
    )
    mysql_cls = _session_class_for(
        resolve_dialect("mysql+aiomysql://u:p@localhost/db")
    )
    assert pg_cls is AsyncSession
    assert mysql_cls is not AsyncSession
    assert issubclass(mysql_cls, AsyncSession)


def test_fill_timestamps_populates_new_and_dirty_models() -> None:
    """验证非 RETURNING 钩子补齐新建与修改时间戳并保留显式赋值。"""
    fresh = Widget(code="fresh")
    earlier = datetime(2026, 1, 1, tzinfo=UTC)
    explicit = datetime(2026, 1, 2, tzinfo=UTC)
    edited = Widget(code="edited")
    set_committed_value(edited, "created_at", earlier)
    set_committed_value(edited, "updated_at", earlier)
    pinned = Widget(code="pinned")
    set_committed_value(pinned, "created_at", earlier)
    set_committed_value(pinned, "updated_at", earlier)
    pinned.updated_at = explicit

    session = MagicMock()
    session.new = {fresh, object()}
    session.dirty = {edited, pinned}
    session.is_modified.return_value = True

    _fill_timestamps(session, None, None)

    assert isinstance(fresh.created_at, datetime)
    assert isinstance(fresh.updated_at, datetime)
    assert edited.updated_at > earlier
    assert pinned.updated_at == explicit
