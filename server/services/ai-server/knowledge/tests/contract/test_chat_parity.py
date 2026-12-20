"""验证知识服务与助手侧对话契约保持一致。"""

import json
import pathlib
import re

from knowledge_server.apps.chat import enums
from knowledge_server.apps.chat.services.tools.analysis import ANALYSIS_SPECS
from knowledge_server.apps.chat.services.tools.client import (
    ASK_SPEC,
    ClientTools,
)
from knowledge_server.apps.chat.services.tools.collect import COLLECT_SPECS
from knowledge_server.apps.chat.services.tools.knowledge import KNOWLEDGE_SPECS

# 助手侧源码根目录
ASSISTANT = pathlib.Path(__file__).resolve().parents[3] / "src" / "ai_assistant"


def test_existing_tool_names_inputs_and_execution_sides_stay_compatible() -> (
    None
):
    """验证现有工具名称、参数结构与执行端保持兼容。"""
    snapshot = (
        pathlib.Path(__file__).parents[1] / "fixtures" / "chat_tool_inputs.json"
    )
    expected = json.loads(snapshot.read_text(encoding="utf-8"))
    specs = (*KNOWLEDGE_SPECS, *ANALYSIS_SPECS, *ClientTools().specs())
    assert {spec.name: spec.parameters for spec in specs} == expected
    assert {spec.name for spec in specs if spec.runs_on == "server"} == {
        "kb.list_bases",
        "kb.search",
        "kb.read_chunk",
        "analysis.compute",
    }


def _tuple_literal(source: str, name: str) -> tuple[str, ...]:
    """从源码文本中提取指定字符串元组常量。

    Args: source, name。
    """
    block = re.search(rf"^{name} = \((.*?)\)", source, re.S | re.M)
    assert block is not None, f"助手那边没有 {name}"
    return tuple(re.findall(r'"([^"]+)"', block.group(1)))


def test_the_three_closed_sets_match_the_assistant_verbatim() -> None:
    """验证消息角色、步骤类型与状态枚举与助手侧一致。"""
    source = (ASSISTANT / "apps" / "chat" / "enums.py").read_text(
        encoding="utf-8"
    )

    assert _tuple_literal(source, "MESSAGE_ROLES") == enums.MESSAGE_ROLES
    assert _tuple_literal(source, "STEP_KINDS") == enums.STEP_KINDS
    assert _tuple_literal(source, "STEP_STATES") == enums.STEP_STATES


def test_the_ask_tool_has_the_same_parameter_shape_as_the_assistant() -> None:
    """验证反问工具参数形状与助手侧一致。"""
    source = (
        ASSISTANT
        / "apps"
        / "chat"
        / "services"
        / "tools"
        / "providers"
        / "client_specs"
        / "core.py"
    ).read_text(encoding="utf-8")
    start = source.index('name="user.ask"')
    end = source.index("runs_on=", start)
    theirs = source[start:end]

    ours = ASK_SPEC.parameters
    props = ours["properties"]
    assert set(props) == {
        "question",
        "options",
        "allow_multiple",
        "allow_free_text",
    }
    assert ours["required"] == ["question", "options"]
    option = props["options"]["items"]
    assert set(option["properties"]) == {"value", "label", "hint"}
    assert option["required"] == ["value", "label"]
    for key in ("question", "options", "allow_multiple", "allow_free_text"):
        assert f'"{key}"' in theirs, f"助手的 user.ask 少了 {key}"


def test_the_ask_tool_runs_on_the_client() -> None:
    """验证反问工具声明为客户端独占执行。"""
    assert ASK_SPEC.runs_on == "client"
    assert ASK_SPEC.is_exclusive is True


def test_point_search_exposes_a_short_query_limit_to_the_model() -> None:
    """验证点位搜索查询词具有长度上下限约束。"""
    query = COLLECT_SPECS[0].parameters["properties"]["query"]
    assert query.get("maxLength") == 80
    assert query.get("minLength") == 1


def test_unknown_point_source_can_be_explicitly_null() -> None:
    """验证点位来源标识允许显式为空且非必填。"""
    source = COLLECT_SPECS[0].parameters["properties"]["source_id"]
    assert {"type": "null"} in source["anyOf"]
    assert "全零UUID" in source["description"]
    assert "source_id" not in COLLECT_SPECS[0].parameters["required"]
