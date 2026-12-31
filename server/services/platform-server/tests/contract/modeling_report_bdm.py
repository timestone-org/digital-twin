"""能管取数算子报告契约测试夹具。"""

from collections.abc import Mapping
from dataclasses import replace
from typing import Any

from platform_server.apps.modeling.operators import Frame, Provenance
from platform_server.apps.modeling.operators.base import PREFETCHED_KEY

BDM_COLUMNS = 10  # 能管取数报告夹具的列数上限
type Case = tuple[dict[str, Any], dict[str, Any]]


def bdm_frames(numeric: Frame, categorical: Frame) -> dict[str, Frame]:
    """生成满足列数限制且带截断标记的能管输入帧。

    Args: numeric, categorical。
    """
    return {
        "bdm_number": replace(
            numeric,
            columns=numeric.columns[:BDM_COLUMNS],
            rows=tuple(row[:BDM_COLUMNS] for row in numeric.rows),
            provenance=Provenance(is_truncated=True),
        ),
        "bdm_string": replace(
            categorical, provenance=Provenance(is_truncated=True)
        ),
    }


def bdm_loads(pool: Mapping[str, Frame]) -> tuple[Case, ...]:
    """构造数值与文本两类能管取数算子的报告输入配置。Args: pool。"""
    return tuple(
        (
            {PREFETCHED_KEY: pool[f"bdm_{value_type}"]},
            {
                "identifiers": [
                    column.key for column in pool[f"bdm_{value_type}"].columns
                ],
                "since": "-366d",
                "value_type": value_type,
                "row_limit": pool[f"bdm_{value_type}"].row_count,
            },
        )
        for value_type in ("number", "string")
    )
