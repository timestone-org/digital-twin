"""预测后处理算子的全目录最坏负载。"""

from typing import Any

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    registry,
)


def scored_row(
    row: int, *, classes: int, has_proba: bool
) -> tuple[CellValue, ...]:
    """打分帧的一行。概率那一路把 1000 个不同的概率值都摆出来。

    Args: row, classes, has_proba。
    """
    if classes:
        return (float(row % classes), float(row * 7 // 3 % classes))
    if has_proba:
        chance = (row * 37 % 1000) / 1000.0
        return (float(row % 2), 1.0 if chance >= 0.5 else 0.0, chance)
    return (float(row) + 0.5, float(row) * 1.001 - 0.7)


def compliance_inputs(scored: Frame) -> dict[str, Frame]:
    """为每个打分时刻配一条开机前达标记录。Args: scored。"""
    column = FrameColumn("instant_compliance", "开机前已达标", "number")
    facts = Frame(
        columns=(column,),
        rows=tuple((float(i % 2),) for i in range(scored.row_count)),
        index=scored.index,
    )
    return {"scored": scored, "facts": facts}


def postprocess_loads(
    pool: dict[str, Frame],
) -> dict[str, tuple[tuple[dict[str, Any], dict[str, Any]], ...]]:
    """从共享帧中为各后处理算子补齐所需的输入端口。Args: pool。"""
    loads: dict[str, tuple[tuple[dict[str, Any], dict[str, Any]], ...]] = {}
    for code in registry.codes():
        if registry.get(code).CATEGORY != "postprocess":
            continue
        inputs = {"scored": pool["regression_scored"]}
        if code == "hvac_compliance_zero":
            inputs["facts"] = pool["compliance_facts"]
        loads[code] = ((inputs, {}),)
    return loads
