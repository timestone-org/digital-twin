"""验证共享工具执行器的参数校验、错误脱敏与输出预算裁剪契约。"""

import json
from typing import Any

import pytest

from lib.errors import AppError
from llmcore.tools.execution import ToolExecutionError, ToolExecutor, failure
from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

SPEC = ToolSpec(  # 测试用工具声明
    name="records.read",
    description="Read one record",
    parameters=object_schema({"id": string_schema("Record ID")}, ["id"]),
    runs_on="server",
)


@pytest.mark.parametrize(
    ("error", "code", "execution"),
    [
        (UnknownTool("invalid identity"), "invalid_arguments", "not_started"),
        (
            AppError("record unavailable"),
            "dependency_or_business_error",
            "unknown",
        ),
        (
            RuntimeError("postgres://private-password@host"),
            "tool_failed",
            "unknown",
        ),
        (
            failure(
                "out_of_scope", "outside scope", "select a permitted record"
            ),
            "out_of_scope",
            "not_started",
        ),
    ],
)
async def test_failure_reports_repair_and_never_leaks_unexpected_details(
    error: Exception, code: str, execution: str
) -> None:
    """验证工具执行失败返回标准错误结构且不泄漏敏感异常详情。

    Args: error, code, execution。
    """

    async def run(_name: str, _args: dict[str, Any]) -> object:
        """抛出参数化的测试异常。

        Args: _name, _args。
        """
        raise error

    with pytest.raises(ToolExecutionError) as caught:
        await ToolExecutor((SPEC,), (), run).run_with_budget(
            "records.read", {"id": "one"}, 500
        )
    result = json.loads(str(caught.value))
    assert result["code"] == code
    assert result["execution"] == execution
    assert result["retryable"] is False
    assert result["next_action"]
    assert "private-password" not in str(caught.value)


async def test_schema_failure_does_not_execute_or_fetch_external_references(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模式校验失败时拒绝执行工具且不发起外部引用请求。

    Args: monkeypatch。
    """

    async def run(_name: str, _args: dict[str, Any]) -> object:
        """断言校验失败时不会调用工具执行器。

        Args: _name, _args。
        """
        raise AssertionError("The runner must not start")

    def fetch(_url: object) -> object:
        """断言校验期间不会访问外部网络。

        Args: _url。
        """
        raise AssertionError("Network access is forbidden during validation")

    monkeypatch.setattr("urllib.request.urlopen", fetch)
    external = ToolSpec(
        name="records.read",
        description="read",
        parameters={"$ref": "https://example.test/private-schema"},
        runs_on="server",
    )
    with pytest.raises(ToolExecutionError, match="invalid_tool_schema"):
        await ToolExecutor((external,), (), run)(external.name, {})
    with pytest.raises(ToolExecutionError, match="invalid_arguments"):
        await ToolExecutor((SPEC,), (), run)(SPEC.name, {"id": 42})


async def test_valid_call_preserves_the_business_result() -> None:
    """验证合法工具调用原样返回业务结果对象。"""

    async def run(_name: str, arguments: dict[str, Any]) -> object:
        """返回包含输入标识的模拟业务结果。

        Args: _name, arguments。
        """
        return {"id": arguments["id"], "value": "observed"}

    assert await ToolExecutor((SPEC,), (), run)(SPEC.name, {"id": "one"}) == {
        "id": "one",
        "value": "observed",
    }


@pytest.mark.parametrize("reserve", [0, 160])
async def test_business_results_honor_the_continuation_reserve(
    reserve: int,
) -> None:
    """验证业务结果在配置预留字符预算时按上限截断并附带提示。

    Args: reserve。
    """
    observed = {"id": "one", "text": "observed evidence\n" * 200}

    async def run(_name: str, _arguments: dict[str, Any]) -> object:
        """返回预设的超长业务结果对象。

        Args: _name, _arguments。
        """
        return observed

    executor = ToolExecutor((SPEC,), (), run, result_reserve_chars=reserve)
    result = await executor.run_with_budget(SPEC.name, {"id": "one"}, 500)
    if reserve == 0:
        assert result is observed
    else:
        assert isinstance(result, str)
        assert len(result) <= 500 - reserve
        assert "observed evidence" in result
        assert "已截断" in result
