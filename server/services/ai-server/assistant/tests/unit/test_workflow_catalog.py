"""在有界提示内保留全目录和相关算子的参数契约。"""

import json

from ai_assistant.apps.workflow.catalog import OperatorSpec, prompt_catalog


def _operator(number: int) -> OperatorSpec:
    """构造含嵌套参数 Schema 的测试算子定义。

    Args: number。
    """
    return OperatorSpec(
        code=f"operator_{number}",
        name=f"测试算子 {number}",
        description="验证嵌套 Schema 信息",
        category="model",
        inputs=[],
        outputs=[],
        config_schema={
            "required": ["method"],
            "properties": {"method": {"$ref": "#/$defs/Method"}},
            "$defs": {"Method": {"enum": ["test_a", "test_b"]}},
        },
    )


def test_catalog_keeps_operator_names_and_prioritizes_full_schema() -> None:
    """验证算子目录在预算内保留全部算子并优先展开相关算子 Schema。"""
    operators = [_operator(one) for one in range(5)]
    budget = 900
    result = prompt_catalog(
        operators, ("operator_4",), "请使用 operator_2", budget
    )
    assert result is not None
    assert (
        len(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
        <= budget
    )
    assert [one["code"] for one in result] == [one.code for one in operators]
    assert all(one["required_config"] == ["method"] for one in result)
    assert result[4]["config_schema"] == operators[4].config_schema
    assert result[2]["config_schema"] == operators[2].config_schema
    assert "config_schema" not in result[0]


def test_catalog_exposes_a_budget_failure_instead_of_hiding_operators() -> None:
    """验证预算不足时返回空结果而不静默隐藏算子。"""
    assert prompt_catalog([_operator(1)], (), "", 20) is None
