"""提供重排响应行列表到降序得分列表的公共解析能力。"""

from collections.abc import Sequence
from typing import cast

from llmcore.rerank.ports import (
    RerankScore,
    RerankShapeUnreadable,
)


def scores_of_rows(
    rows: object, *, score_keys: Sequence[str], size: int
) -> list[RerankScore]:
    """将响应中的结果行列表解析为按得分降序排列的重排结果。

    Args: rows, score_keys, size。
    """
    if not isinstance(rows, list):
        raise RerankShapeUnreadable("重排端点没有回一串结果")
    made = [
        _score_of(one, score_keys=score_keys, size=size)
        for one in cast("list[object]", rows)
    ]
    seen = {one.index for one in made}
    if len(seen) != len(made):
        raise RerankShapeUnreadable("重排端点把同一个下标回了不止一次")
    made.sort(key=lambda one: one.score, reverse=True)
    return made


def _score_of(
    row: object, *, score_keys: Sequence[str], size: int
) -> RerankScore:
    """解析单条重排结果行。

    Args: row, score_keys, size。
    """
    if not isinstance(row, dict):
        raise RerankShapeUnreadable("重排结果里有一行不是对象")
    fields = cast("dict[str, object]", row)
    index = fields.get("index")
    if not isinstance(index, int) or isinstance(index, bool):
        raise RerankShapeUnreadable("重排结果里有一行没有下标")
    if not 0 <= index < size:
        raise RerankShapeUnreadable(f"重排端点回了越界的下标 {index}")
    return RerankScore(index=index, score=_number_of(fields, score_keys))


def _number_of(fields: dict[str, object], keys: Sequence[str]) -> float:
    """按候选键顺序从结果行中提取数值型分数。

    Args: fields, keys。
    """
    for key in keys:
        found = fields.get(key)
        if isinstance(found, (int, float)) and not isinstance(found, bool):
            return float(found)
    raise RerankShapeUnreadable("重排结果里有一行没有分数")
