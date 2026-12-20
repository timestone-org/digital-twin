"""定义台账公式目录、依赖、校验与试算的请求响应模型。"""

from typing import Any

from pydantic import Field

from platform_server.apps.dataset.models import MAX_FORMULA_LENGTH
from platform_server.apps.dataset.protocols import ColumnSource, ColumnType
from platform_server.apps.dataset.schemas.common import (
    ColumnKey,
    InputModel,
    OutputModel,
)

MAX_PREVIEW_VALUES = 200  # 试算单次最大样例值数量


class FormulaPrevDepOut(OutputModel):
    """跨行依赖项模型。"""

    key: str
    steps: int


class FormulaWindowDepOut(OutputModel):
    """时间窗依赖项模型。"""

    func: str
    key: str
    window: str


class FormulaWholeDepOut(OutputModel):
    """整列聚合依赖项模型。"""

    func: str
    key: str


class FormulaExternalDepOut(OutputModel):
    """跨表直接依赖项模型。"""

    table: str
    key: str


class FormulaDepsOut(OutputModel):
    """公式解析后的依赖集合响应模型。"""

    same_row: list[str]
    prev: list[FormulaPrevDepOut]
    window: list[FormulaWindowDepOut]
    whole: list[FormulaWholeDepOut]
    external: list[FormulaExternalDepOut]
    #: 公式引用的模型标识列表
    model: list[str]
    # 本表被引用的列键并集
    referenced_keys: list[str]


class CatalogChoiceOut(OutputModel):
    """目录可选项响应模型，用于分类、运算符与时间窗单位。"""

    value: str
    label: str


class CatalogFunctionOut(OutputModel):
    """公式目录中的函数描述响应模型。"""

    name: str
    category: str
    signature: str
    description: str
    example: str
    args: list[str]
    min_args: int
    # 不限参数个数时为空
    max_args: int | None


class FormulaColumnOut(OutputModel):
    """公式中可引用的台账列描述模型。"""

    key: str
    name: str
    unit: str | None
    data_type: ColumnType
    source: ColumnSource


class FormulaTableOut(OutputModel):
    """公式中可跨表引用的台账描述模型。"""

    code: str
    name: str


class FormulaFunctionsOut(OutputModel):
    """公式目录响应模型，聚合函数、运算符、可引用列与台账信息。"""

    categories: list[CatalogChoiceOut]
    functions: list[CatalogFunctionOut]
    operators: list[CatalogChoiceOut]
    window_units: list[CatalogChoiceOut]
    rules: list[str]
    columns: list[FormulaColumnOut]
    tables: list[FormulaTableOut]
    # 启用中的库公式标识
    library: list[str]


class FormulaValidateIn(InputModel):
    """公式校验请求模型，提供目标列键时同步校验依赖环。"""

    formula: str = Field(min_length=1, max_length=MAX_FORMULA_LENGTH)
    column_key: ColumnKey | None = None


class FormulaValidateOut(OutputModel):
    """公式校验响应模型，承载校验结论、依赖与记号表示。"""

    is_ok: bool
    error: str | None = None
    deps: FormulaDepsOut | None = None
    # 公式记号结构，不可渲染时为空
    notation: dict[str, Any] | None = None
    notation_text: str | None = None


class FormulaPreviewIn(InputModel):
    """公式试算请求模型。"""

    formula: str = Field(min_length=1, max_length=MAX_FORMULA_LENGTH)
    column_key: ColumnKey | None = None
    values: dict[str, Any] = Field(
        default_factory=dict, max_length=MAX_PREVIEW_VALUES
    )


class FormulaPreviewOut(OutputModel):
    """公式试算响应模型。"""

    is_ok: bool
    value: Any = None
    error: str | None = None
    # 引用但未提供值的列键列表
    missing: list[str] = Field(default_factory=list)
    # 是否建议改用 SUM 函数处理缺失值
    should_suggest_sum: bool = False
    # 试算中按空处理的历史引用列表
    history_refs: list[str] = Field(default_factory=list)
