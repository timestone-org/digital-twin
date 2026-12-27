"""服务端工具在执行前校验参数，失败提示说明状态与恢复方式。"""

import json
from pathlib import Path
from typing import Any

import pytest

from ai_assistant.apps.chat.services.intent.select import specs_for
from ai_assistant.apps.chat.services.tools.execution import (
    ToolExecutionError,
    ToolExecutor,
    validate_arguments,
)
from ai_assistant.apps.chat.services.tools.guides import OUTPUT_GUIDES
from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from ai_assistant.apps.chat.skills import default_catalog
from llmcore.tools.shapes import ToolSpec


async def _must_not_run(name: str, arguments: dict[str, Any]) -> object:
    """断言测试期间不应调用业务工具。

    Args: name, arguments。
    """
    raise AssertionError(f"不应调用业务工具 {name}：{arguments}")


def _executor() -> ToolExecutor:
    """构造绑定孪生编辑工作面与编辑权限的测试执行器。"""
    skills = default_catalog().select(
        "twin-editor", codes=frozenset({"dashboard:edit"})
    )
    return ToolExecutor(
        specs_for("twin-editor", [], skills=skills), skills, _must_not_run
    )


@pytest.mark.parametrize(
    ("name", "arguments"),
    [
        ("points.detail", {}),
        ("points.detail", {"node_key": 42}),
        ("points.detail", {"node_key": "a:b", "extra": True}),
        (
            "skills.read_resource",
            {"name": "twin-configure", "path": "x", "limit": True},
        ),
    ],
)
async def test_schema_errors_are_returned_before_execution(
    name: str, arguments: dict[str, Any]
) -> None:
    """验证参数结构校验失败会在执行前返回可修正错误。

    Args: name, arguments。
    """
    with pytest.raises(ToolExecutionError) as caught:
        await _executor()(name, arguments)
    result = json.loads(str(caught.value))
    assert result["code"] == "invalid_arguments"
    assert result["execution"] == "not_started"
    assert "修正" in result["next_action"]


async def test_skill_load_enforces_the_current_page_and_permission_scope() -> (
    None
):
    """验证技能加载受当前工作面与权限范围约束。"""
    with pytest.raises(ToolExecutionError, match="可用技能"):
        await _executor()("skills.load", {"name": "formula-author"})
    result = await _executor()("skills.load", {"name": "twin-configure"})
    assert result["name"] == "twin-configure"
    assert "references/entity-contracts.md" in result["resources"]
    assert "## 部件的易错口径" not in result["instructions"]


async def test_describe_uses_the_actual_tool_schema_and_output_semantics() -> (
    None
):
    """验证工具自述返回真实入参约束与输出语义。"""
    result = await _executor()("tools.describe", {"name": "points.detail"})
    assert result["input_schema"]["required"] == ["node_key"]
    assert "点位" in result["output"]
    assert result["runs_on"] == "server"


def test_every_builtin_tool_has_a_result_guide() -> None:
    """验证每个内建工具都有对应的结果说明。"""
    assert {spec.name for spec in TOOL_SPECS} == {
        name for name, _ in OUTPUT_GUIDES
    }


@pytest.mark.parametrize("error_type", [RuntimeError, ValueError])
async def test_execution_failure_keeps_unknown_state_and_hides_raw_details(
    error_type: type[Exception],
) -> None:
    """验证执行异常会标记未知状态、禁止重试并隐藏内部详情。

    Args: error_type。
    """

    async def failed(_name: str, _arguments: dict[str, Any]) -> object:
        """模拟抛出指定异常的工具执行。

        Args: _name, _arguments。
        """
        raise error_type("postgres://password@private")

    executor = ToolExecutor(TOOL_SPECS, (), failed)
    with pytest.raises(ToolExecutionError) as caught:
        await executor(
            "memory.remember", {"title": "口径", "body": "日统计用业务时区"}
        )
    result = json.loads(str(caught.value))
    assert result["execution"] == "unknown"
    assert result["retryable"] is False
    assert "private" not in str(caught.value)


async def test_known_parameter_errors_keep_the_repair_instruction() -> None:
    """验证已知参数错误保留修正提示并标记未开始执行。"""
    executor = ToolExecutor(TOOL_SPECS, (), ServerTools().run)
    with pytest.raises(ToolExecutionError) as caught:
        await executor("points.detail", {"node_key": "bad"})
    result = json.loads(str(caught.value))
    assert "数据源id" in result["message"]
    assert result["execution"] == "not_started"


async def test_schema_external_references_never_open_a_network_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证外部架构引用在校验时不会发起网络访问。

    Args: monkeypatch。
    """
    visited: list[str] = []

    def unsafe_open(url: str) -> object:
        """记录并阻止任何意外的网络访问。

        Args: url。
        """
        visited.append(url)
        raise AssertionError("schema 校验不应访问网络")

    monkeypatch.setattr("urllib.request.urlopen", unsafe_open)
    spec = ToolSpec(
        name="mcp.demo.read",
        description="读取",
        parameters={"$ref": "https://example.test/schema.json"},
        runs_on="server",
    )
    executor = ToolExecutor((spec,), (), _must_not_run)
    with pytest.raises(ToolExecutionError) as caught:
        await executor(spec.name, {})
    result = json.loads(str(caught.value))
    assert result["code"] == "invalid_tool_schema"
    assert visited == []


async def test_chunk_window_never_clips_while_claiming_end() -> None:
    """验证分块结果超预算时不会在声称末尾的情况下截断内容。"""

    async def read(_name: str, _arguments: dict[str, Any]) -> object:
        """模拟返回超出预算的完整分块正文。

        Args: _name, _arguments。
        """
        return {"text": "原文" * 2000, "has_more": False, "next_offset": None}

    executor = ToolExecutor(TOOL_SPECS, (), read, result_reserve_chars=512)
    with pytest.raises(ToolExecutionError, match="完整"):
        await executor.run_with_budget(
            "knowledge.read_chunk", {"base_id": "b", "chunk_id": "c"}, 1000
        )


async def test_chunk_read_validates_once_before_clamping_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证分块读取仅做一次参数校验并在通过后按预算钳位 limit。

    Args: monkeypatch。
    """
    calls = 0
    seen_limits: list[int] = []

    def counting_validate(spec: ToolSpec, arguments: dict[str, Any]) -> None:
        """统计参数校验调用次数并执行原校验逻辑。Args: spec, arguments。"""
        nonlocal calls
        calls += 1
        validate_arguments(spec, arguments)

    async def read(_name: str, arguments: dict[str, Any]) -> object:
        """记录实际收到的 limit 并返回精简结果。Args: _name, arguments。"""
        seen_limits.append(int(arguments["limit"]))
        return {"text": "ok", "has_more": False, "next_offset": None}

    monkeypatch.setattr(
        "ai_assistant.apps.chat.services.tools.execution.validate_arguments",
        counting_validate,
    )
    executor = ToolExecutor(TOOL_SPECS, (), read, result_reserve_chars=256)
    out = await executor.run_with_budget(
        "knowledge.read_chunk",
        {"base_id": "b", "chunk_id": "c", "limit": 5000},
        2000,
    )
    assert json.loads(out)["text"] == "ok"
    assert calls == 1
    assert seen_limits == [720]
    with pytest.raises(ToolExecutionError, match="invalid_arguments"):
        await executor.run_with_budget(
            "knowledge.read_chunk",
            {"base_id": "b", "chunk_id": "c", "limit": 999999},
            2000,
        )
    unavailable = ToolExecutor((), (), read, result_reserve_chars=256)
    with pytest.raises(ToolExecutionError, match="tool_unavailable"):
        await unavailable.run_with_budget(
            "knowledge.read_chunk", {"base_id": "b", "chunk_id": "c"}, 2000
        )


def test_config_path_accepts_the_browser_array_index_fixture() -> None:
    """验证配置路径参数接受浏览器夹具中的数组下标段。"""
    fixture = json.loads(
        (Path(__file__).parents[1] / "fixtures/config_path.json").read_text()
    )
    spec = next(one for one in TOOL_SPECS if one.name == fixture["name"])
    validate_arguments(spec, fixture["arguments"])
    assert fixture["arguments"]["path"] == ["indicators", 0, "name"]


def test_whole_canvas_read_accepts_an_explicit_null_scope() -> None:
    """验证整屏读取工具接受显式空值节点范围。"""
    spec = next(
        one for one in TOOL_SPECS if one.name == "dashboard.read_values"
    )
    validate_arguments(
        spec, {"node_id": None, "keyword": "温度", "offset": 0, "limit": 2}
    )
    assert "null" in spec.parameters["properties"]["node_id"]["type"]


@pytest.mark.parametrize(
    "path", [[], ["indicators", -1], [True], [0.5], [9007199254740992]]
)
def test_config_path_rejects_invalid_field_or_index_segments(
    path: list[object],
) -> None:
    """验证配置路径参数会拒绝非法的字段或下标片段。

    Args: path。
    """
    spec = next(one for one in TOOL_SPECS if one.name == "dashboard.set_config")
    with pytest.raises(ToolExecutionError):
        validate_arguments(spec, {"node_id": "radar", "path": path, "value": 1})
