"""验证 `user.ask` 工具规格、参数约束与描述契约。"""

from typing import Any

from ai_assistant.apps.chat.services.tools.specs import spec_of
from llmcore.tools.shapes import ToolSpec

ASK = "user.ask"  # 交互提问工具名


def _spec() -> ToolSpec:
    """获取 `user.ask` 工具规格。"""
    spec = spec_of(ASK)
    assert spec is not None
    return spec


def _properties() -> dict[str, Any]:
    """返回工具参数 schema 的属性映射。"""
    props: Any = _spec().parameters["properties"]
    return props


def _option_schema() -> dict[str, Any]:
    """返回单个选项对象的 schema 定义。"""
    item: Any = _properties()["options"]["items"]
    return item


def test_the_ask_tool_is_executed_by_the_browser() -> None:
    """验证提问工具标记为浏览器端执行。"""
    assert _spec().runs_on == "client"


def test_the_question_and_the_options_are_both_required() -> None:
    """验证 question 与 options 均为必填参数。"""
    assert set(_spec().parameters["required"]) == {"question", "options"}


def test_every_option_carries_a_value_and_a_label() -> None:
    """验证每个选项必填 value、label 并定义可选 hint。"""
    schema = _option_schema()
    assert set(schema["required"]) == {"value", "label"}
    assert "hint" in schema["properties"]


def test_the_two_switches_are_optional_booleans() -> None:
    """验证多选与自由输入开关为可选布尔参数。"""
    props = _properties()
    for name in ("allow_multiple", "allow_free_text"):
        assert props[name]["type"] == "boolean"
        assert name not in _spec().parameters["required"]


def test_every_parameter_tells_the_model_what_to_put_there() -> None:
    """验证所有顶层参数与选项字段均提供非空描述。"""
    missing = {
        name
        for name, schema in _properties().items()
        if not str(schema.get("description", "")).strip()
    }
    assert missing == set()
    assert {
        name
        for name, schema in _option_schema()["properties"].items()
        if not str(schema.get("description", "")).strip()
    } == set()


def test_the_description_pins_how_many_options_to_give() -> None:
    """验证工具描述明确选项数量范围。"""
    assert "2–6" in _spec().description


def test_the_description_says_free_text_still_needs_candidates() -> None:
    """验证工具描述要求开放输入场景仍提供常见候选。"""
    body = _spec().description
    assert "allow_free_text" in body
    assert "仍然要给几个常见候选" in body


def test_the_description_says_a_cancel_is_a_normal_result() -> None:
    """验证工具描述将用户取消定义为正常回执。"""
    body = _spec().description
    assert "is_cancelled" in body
    assert "正常回执" in body


def test_the_description_demands_a_batch_of_its_own() -> None:
    """验证工具描述要求提问工具单独成批调用。"""
    body = _spec().description
    assert "必须单独成一批" in body
    assert "取消" in body
