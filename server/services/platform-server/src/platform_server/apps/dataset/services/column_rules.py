"""提供台账列配置的合法性校验。"""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors.base import FieldError
from platform_server.apps.collect.services.point_catalog import (
    configured_data_type,
)
from platform_server.apps.dataset.errors import DatasetColumnInvalid
from platform_server.apps.dataset.protocols import AggFunc, ColumnSource
from timeseries import InvalidNodeKey, split_node_key

_MISSING_MESSAGE = "点位汇总列必须绑定一个点位"  # 缺少点位绑定提示
_SHAPE_MESSAGE = "点位身份的形状应为「数据源 id : 点位编码」"  # 格式提示
_NO_FORMULA_MESSAGE = "公式列必须写一条公式"  # 缺少公式表达式提示
_NUMERIC_AGGREGATION_MESSAGE = "平均和求和只支持数值点位"  # 非数值聚合提示


def check_point_binding(
    *, source: ColumnSource, node_key: str | None
) -> tuple[UUID, str] | None:
    """校验点位汇总列的点位绑定格式（docs/DATASET_DESIGN.md §4.2）。

    Args: source, node_key。
    """
    if source != "point":
        return None
    if not node_key:
        raise DatasetColumnInvalid(
            _MISSING_MESSAGE, details=(_detail("required", _MISSING_MESSAGE),)
        )
    try:
        return split_node_key(node_key)
    except InvalidNodeKey as error:
        raise DatasetColumnInvalid(
            _SHAPE_MESSAGE, details=(_detail("invalid_format", _SHAPE_MESSAGE),)
        ) from error


async def check_point_aggregate(
    session: AsyncSession, point: tuple[UUID, str] | None, agg: AggFunc
) -> None:
    """校验聚合方式与点位数据类型是否兼容。

    Args: session, point, agg。
    """
    if point is None or agg not in ("avg", "sum"):
        return
    if await configured_data_type(session, *point) in ("bool", "string"):
        raise DatasetColumnInvalid(
            _NUMERIC_AGGREGATION_MESSAGE,
            details=(
                FieldError(
                    field="agg",
                    code="numeric_point_required",
                    message=_NUMERIC_AGGREGATION_MESSAGE,
                ),
            ),
        )


def check_formula_present(*, source: ColumnSource, formula: str | None) -> None:
    """校验公式列是否已提供公式文本。

    Args: source, formula。
    """
    if source != "formula" or (formula and formula.strip()):
        return
    raise DatasetColumnInvalid(
        _NO_FORMULA_MESSAGE,
        details=(
            FieldError(
                field="formula",
                code="required",
                message=_NO_FORMULA_MESSAGE,
            ),
        ),
    )


def _detail(code: str, message: str) -> FieldError:
    """构造字段级点位校验错误详情。

    Args: code, message。
    """
    return FieldError(field="node_key", code=code, message=message)
