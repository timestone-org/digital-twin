"""验证运行参数枚举集合在登记项与对外契约间保持一致。"""

from typing import Any, get_args

from platform_server.apps.runtime_params.catalog import (
    CATALOG,
    ParamDanger,
    ParamKind,
    ParamTier,
)
from platform_server.apps.runtime_params.schemas import RuntimeParamOut

# 运行参数出参模式定义
SCHEMA: dict[str, Any] = RuntimeParamOut.model_json_schema()


def declared_enum(field: str) -> set[str]:
    """提取指定出参字段在模式中声明的枚举取值。Args: field。"""
    node: dict[str, Any] = SCHEMA["properties"][field]
    branches: list[dict[str, Any]] = node.get("anyOf", [node])
    members: set[str] = set()
    for branch in branches:
        members |= set(branch.get("enum", []))
    return members


def used(field: str) -> set[str]:
    """汇总所有登记项在指定字段上实际使用的非空取值。Args: field。"""
    return {
        value
        for specs in CATALOG.values()
        for spec in specs
        if (value := getattr(spec, field)) is not None
    }


def test_every_registered_value_is_inside_its_closed_set() -> None:
    """验证所有登记项取值均落在各自枚举闭合集合内。"""
    assert used("kind") <= set(get_args(ParamKind))
    assert used("tier") <= set(get_args(ParamTier))
    assert used("danger") <= set(get_args(ParamDanger))


def test_the_closed_sets_reach_the_wire_as_enums() -> None:
    """验证各枚举闭合集合均完整导出到对外接口模式中。"""
    assert declared_enum("kind") == set(get_args(ParamKind))
    assert declared_enum("tier") == set(get_args(ParamTier))
    assert declared_enum("danger") == set(get_args(ParamDanger))


def test_both_switch_directions_are_actually_registered() -> None:
    """验证两种开关危险方向均存在实际登记项覆盖。"""
    assert {"off", "on"} <= used("danger")
