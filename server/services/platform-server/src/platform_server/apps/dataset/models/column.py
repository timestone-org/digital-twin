"""定义台账列配置的 ORM 模型与约束常量（docs/DATASET_DESIGN.md §4.2）。"""

import uuid
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectIndex,
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
    portable_uuid,
)
from platform_server.apps.dataset.models.base import Base
from platform_server.apps.dataset.protocols import (
    AGG_FUNCS,
    COLUMN_SOURCES,
    COLUMN_TYPES,
    sql_values,
)

MAX_FORMULA_LENGTH = 2_000  # 公式原文最大长度
MAX_DECIMALS = 10  # 展示小数位上限
KEY_PATTERN = "^[^\\s@'\"(),.:{}\\[\\]]+$"  # 列标识合法字符模式
# 列标识数据库校验表达式
_PG_KEY_PATTERN = KEY_PATTERN.replace("'", "''")
_MYSQL_KEY_PATTERN = KEY_PATTERN.replace("\\", "\\\\").replace("'", "''")
_KEY_CHECK = DialectSql(
    postgresql=f"key ~ '{_PG_KEY_PATTERN}'",
    mysql=f"REGEXP_LIKE(`key`, '{_MYSQL_KEY_PATTERN}')",
)


class DatasetColumn(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一张台账中的单个列定义。"""

    __tablename__ = "dataset_columns"

    table_id: Mapped[uuid.UUID] = mapped_column(portable_uuid(), nullable=False)
    key: Mapped[str] = mapped_column(portable_key_string(64), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    unit: Mapped[str | None] = mapped_column(Text, nullable=True)
    decimals: Mapped[int | None] = mapped_column(Integer, nullable=True)
    data_type: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    agg: Mapped[str] = mapped_column(Text, nullable=False)
    node_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    formula: Mapped[str | None] = mapped_column(Text, nullable=True)
    formula_deps: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(), nullable=True
    )
    order_index: Mapped[int] = mapped_column(Integer, nullable=False)
    is_required: Mapped[bool] = mapped_column(Boolean, nullable=False)
    default_value: Mapped[Any] = mapped_column(portable_json(), nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["table_id"],
            ["platform.dataset_tables.id"],
            name="fk_dataset_columns_table_id",
            ondelete="CASCADE",
        ),
        UniqueConstraint("table_id", "key"),
        Index("ix_dataset_columns_table_id", "table_id"),
        DialectIndex(
            "ix_dataset_columns_point_node_key",
            text("platform.dataset_point_identity(node_key)"),
            mysql_expressions=("source(32)", "node_key(255)"),
            postgresql_where=text("node_key IS NOT NULL"),
        ),
        CheckConstraint(
            f"data_type IN ({sql_values(COLUMN_TYPES)})",
            name="data_type_known",
        ),
        CheckConstraint(
            f"source IN ({sql_values(COLUMN_SOURCES)})", name="source_known"
        ),
        CheckConstraint(f"agg IN ({sql_values(AGG_FUNCS)})", name="agg_known"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql="length(key) BETWEEN 1 AND 64",
                mysql="char_length(`key`) BETWEEN 1 AND 64",
            ),
            name="key_sized",
        ),
        CheckConstraint(_KEY_CHECK, name="key_has_no_formula_token"),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"formula IS NULL OR length(formula) <= "
                    f"{MAX_FORMULA_LENGTH}"
                ),
                mysql=(
                    f"formula IS NULL OR char_length(formula) <= "
                    f"{MAX_FORMULA_LENGTH}"
                ),
            ),
            name="formula_sized",
        ),
        CheckConstraint(
            f"decimals IS NULL OR decimals BETWEEN 0 AND {MAX_DECIMALS}",
            name="decimals_sane",
        ),
    )
