"""预测后处理算子的全目录最坏负载。"""

from typing import Any

from platform_server.apps.modeling.operators import Frame, FrameColumn, registry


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
