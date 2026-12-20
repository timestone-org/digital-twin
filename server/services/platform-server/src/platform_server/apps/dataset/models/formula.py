"""定义公式库条目的 ORM 模型与约束常量（docs/DATASET_DESIGN.md §5.11）。"""

from typing import Any

from sqlalchemy import Boolean, CheckConstraint, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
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
_CODE_CHECK = f"""code ~ '{CODE_PATTERN.replace("'", "''")}'"""


class DatasetFormula(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示全局可复用的单条公式库定义。"""

    __tablename__ = "dataset_formulas"

    code: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(Text, nullable=False)
    expression: Mapped[str] = mapped_column(Text, nullable=False)
    params_json: Mapped[list[Any]] = mapped_column(JSONB, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_builtin: Mapped[bool] = mapped_column(Boolean, nullable=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)

    __table_args__ = (
        UniqueConstraint("code"),
        CheckConstraint("length(code) BETWEEN 1 AND 64", name="code_sized"),
        CheckConstraint(_CODE_CHECK, name="code_has_no_formula_token"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            f"length(category) BETWEEN 1 AND {MAX_CATEGORY_LENGTH}",
            name="category_sized",
        ),
        CheckConstraint(
            f"length(expression) BETWEEN 1 AND {MAX_FORMULA_LENGTH}",
            name="expression_sized",
        ),
        CheckConstraint(
            "jsonb_typeof(params_json) = 'array'", name="params_are_an_array"
        ),
    )
