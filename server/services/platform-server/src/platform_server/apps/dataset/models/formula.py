"""定义公式库条目的 ORM 模型与约束常量（docs/DATASET_DESIGN.md §5.11）。"""

from typing import Any

from sqlalchemy import Boolean, CheckConstraint, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_json,
    portable_key_string,
)
from platform_server.apps.dataset.models.base import Base
from platform_server.apps.dataset.models.column import (
    KEY_PATTERN,
    MAX_FORMULA_LENGTH,
)

CODE_PATTERN = KEY_PATTERN  # 库公式标识合法字符模式
MAX_FX_PARAMS = 8  # 单条库公式最大形参数
MAX_CATEGORY_LENGTH = 32  # 公式分类最大长度
DEFAULT_CATEGORY = "custom"  # 默认公式分类

# 库公式标识数据库校验表达式
_PG_CODE_PATTERN = CODE_PATTERN.replace("'", "''")
_MYSQL_CODE_PATTERN = CODE_PATTERN.replace("\\", "\\\\").replace("'", "''")
_CODE_CHECK = DialectSql(
    postgresql=f"code ~ '{_PG_CODE_PATTERN}'",
    mysql=f"REGEXP_LIKE(code, '{_MYSQL_CODE_PATTERN}')",
)


class DatasetFormula(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示全局可复用的单条公式库定义。"""

    __tablename__ = "dataset_formulas"

    code: Mapped[str] = mapped_column(portable_key_string(64), nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(Text, nullable=False)
    expression: Mapped[str] = mapped_column(Text, nullable=False)
    params_json: Mapped[list[Any]] = mapped_column(
        portable_json(), nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_builtin: Mapped[bool] = mapped_column(Boolean, nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)

    __table_args__ = (
        UniqueConstraint("code"),
        CheckConstraint(
            DialectSql(
                postgresql="length(code) BETWEEN 1 AND 64",
                mysql="char_length(code) BETWEEN 1 AND 64",
            ),
            name="code_sized",
        ),
        CheckConstraint(_CODE_CHECK, name="code_has_no_formula_token"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"length(category) BETWEEN 1 AND {MAX_CATEGORY_LENGTH}"
                ),
                mysql=(
                    f"char_length(category) BETWEEN 1 AND {MAX_CATEGORY_LENGTH}"
                ),
            ),
            name="category_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"length(expression) BETWEEN 1 AND {MAX_FORMULA_LENGTH}"
                ),
                mysql=(
                    "char_length(expression) BETWEEN 1 AND "
                    f"{MAX_FORMULA_LENGTH}"
                ),
            ),
            name="expression_sized",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(params_json) = 'array'",
                mysql="JSON_TYPE(params_json) = 'ARRAY'",
            ),
            name="params_are_an_array",
        ),
    )
