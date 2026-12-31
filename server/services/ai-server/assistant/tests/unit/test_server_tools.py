"""验证服务端工具分派、未知工具拒绝与公式工具契约。"""

import json
from collections.abc import Callable

import httpx
import pytest

from ai_assistant.apps.chat.services.tools.execution import (
    ToolExecutionError,
    ToolExecutor,
)
from ai_assistant.apps.chat.services.tools.providers.server import (
    ServerTools,
    UnknownServerTool,
)
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from ai_assistant.apps.chat.skills import default_catalog
from ai_assistant.upstream import PlatformClient

Handler = Callable[[httpx.Request], httpx.Response]

HEADERS = {"X-Auth-User-Id": "u1", "X-Auth-Sig": "s1"}  # 测试用鉴权请求头


def _pages(batches: list[list[object]]) -> Handler:
    """构造按顺序返回分页结果的模拟处理器。

    Args: batches。
    """
    served = iter(batches)

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回下一批模拟分页数据，耗尽后返回空页。

        Args: _request。
        """
        items = next(served, [])
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {
                    "items": items,
                    "page": 1,
                    "size": 200,
                    "total": len(items),
                },
            },
        )

    return handler


def _tools(handler: Handler) -> ServerTools:
    """构造绑定模拟传输层的服务端工具调用器。

    Args: handler。
    """
    client = PlatformClient(base_url="http://platform.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(handler))
    return ServerTools(platform=client, headers=dict(HEADERS))


async def test_loading_a_skill_returns_its_full_instructions() -> None:
    """验证加载已存在技能会返回其完整说明正文。"""
    executor = ToolExecutor(TOOL_SPECS, default_catalog().skills, ServerTools())
    result = await executor("skills.load", {"name": "dashboard-binding"})
    assert isinstance(result, dict)
    assert result["ok"] is True
    assert "## 工作顺序" in str(result["instructions"])


async def test_loading_an_unknown_skill_returns_a_recoverable_error() -> None:
    """验证加载不存在的技能会抛出可修正的工具执行错误。"""
    executor = ToolExecutor(TOOL_SPECS, default_catalog().skills, ServerTools())
    with pytest.raises(ToolExecutionError, match="invalid_arguments"):
        await executor("skills.load", {"name": "no-such-skill"})


async def test_an_unknown_tool_name_is_refused_loudly() -> None:
    """验证调用未注册的工具名会显式抛出未知工具异常。"""
    with pytest.raises(UnknownServerTool):
        await ServerTools()("nothing.like_this", {})


async def test_a_search_without_a_keyword_is_refused_gently() -> None:
    """验证缺少有效关键词时点位搜索直接返回空列表。"""
    tools = _tools(_pages([[]]))
    got = await tools("points.search", {"keyword": "  "})
    assert isinstance(got, dict)
    assert got["points"] == []


async def test_listing_sources_narrows_to_what_matters() -> None:
    """验证列出数据源时仅保留核心摘要字段。"""
    tools = _tools(
        _pages([[{"id": "s1", "code": "scada", "name": "示例SCADA", "x": 1}]])
    )
    got = await tools("points.list_sources", {})
    assert isinstance(got, dict)
    sources = got["sources"]
    assert isinstance(sources, list)
    assert sources[0] == {
        "id": "s1",
        "code": "scada",
        "name": "示例SCADA",
        "description": None,
    }


async def test_validating_a_dashboard_passes_the_report_through() -> None:
    """验证大屏校验工具会透传上游校验报告。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回模拟的大屏校验失败报告。

        Args: _request。
        """
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"is_valid": False, "issues": [{"code": "x"}]},
            },
        )

    tools = _tools(handler)
    got = await tools(
        "dashboard.validate",
        {"dashboard_id": "0190a000-0000-7000-8000-0000000000d1"},
    )
    assert got == {"is_valid": False, "issues": [{"code": "x"}]}


async def test_validating_without_a_dashboard_id_is_refused() -> None:
    """验证大屏校验缺少大屏标识时会被拒绝。"""
    tools = _tools(_pages([[]]))
    with pytest.raises(UnknownServerTool):
        await tools("dashboard.validate", {})


async def test_without_an_upstream_the_tools_say_they_cannot() -> None:
    """验证未接入业务服务时点位查询工具会显式报错。"""
    with pytest.raises(UnknownServerTool):
        await ServerTools()("points.list_sources", {})


async def test_resolving_points_is_reachable_by_its_registered_name() -> None:
    """验证点位解析工具可通过已注册名称正常分派调用。"""
    tools = _tools(_pages([[]]))
    got = await tools("points.resolve", {"node_keys": []})
    assert isinstance(got, dict)
    assert got["points"] == []


def _functions(rows: list[dict[str, object]]) -> Handler:
    """构造返回公式函数目录的模拟处理器。

    Args: rows。
    """

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回包含规则、列定义与函数列表的目录响应。

        Args: _request。
        """
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {
                    "categories": [{"value": "math", "label": "数学"}],
                    "functions": rows,
                    "operators": [],
                    "window_units": [],
                    "rules": ["四则运算里任一值为空，整条为空"],
                    "columns": [{"key": "本期", "name": "本期值"}],
                    "tables": [],
                    "library": ["同比增长率"],
                },
            },
        )

    return handler


def _function(name: str, description: str) -> dict[str, object]:
    """构造单条公式函数元数据样本。

    Args: name, description。
    """
    return {
        "name": name,
        "category": "series",
        "signature": f"{name}(x, n)",
        "description": description,
        "example": f"{name}({{本期}}, 1)",
        "args": ["x", "步数"],
        "min_args": 1,
        "max_args": 2,
    }


async def test_the_function_list_starts_without_examples() -> None:
    """验证默认公式目录不包含函数示例字段。"""
    tools = _tools(_functions([_function("PREV", "取前若干行的值")]))
    got = await tools(
        "formula.catalog", {"table_id": "0190a000-0000-7000-8000-000000000001"}
    )
    assert isinstance(got, dict)
    functions = got["functions"]
    assert isinstance(functions, list)
    assert "example" not in functions[0]
    assert functions[0]["signature"] == "PREV(x, n)"


async def test_the_nine_evaluation_rules_are_never_dropped() -> None:
    """验证公式目录保留求值规则并按分节参数返回列清单。"""
    tools = _tools(_functions([_function("PREV", "取前若干行的值")]))
    got = await tools(
        "formula.catalog", {"table_id": "0190a000-0000-7000-8000-000000000001"}
    )
    assert isinstance(got, dict)
    assert got["rules"] == ["四则运算里任一值为空，整条为空"]
    assert "columns" not in got
    columns = await tools(
        "formula.catalog",
        {
            "table_id": "0190a000-0000-7000-8000-000000000001",
            "section": "columns",
        },
    )
    assert columns["columns"] == [{"key": "本期", "name": "本期值"}]


async def test_a_keyword_narrows_to_matches_and_adds_the_examples() -> None:
    """验证带关键词查询公式目录时过滤匹配项并附带示例。"""
    tools = _tools(
        _functions(
            [_function("PREV", "取前若干行的值"), _function("SUM", "求和")]
        )
    )
    got = await tools(
        "formula.catalog",
        {"table_id": "0190a000-0000-7000-8000-000000000001", "keyword": "求和"},
    )
    assert isinstance(got, dict)
    functions = got["functions"]
    assert isinstance(functions, list)
    assert [one["name"] for one in functions] == ["SUM"]
    assert functions[0]["example"] == "SUM({本期}, 1)"


async def test_a_keyword_that_matches_nothing_says_do_not_invent_one() -> None:
    """验证关键词无匹配公式时返回空列表并给出提示。"""
    tools = _tools(_functions([_function("PREV", "取前若干行的值")]))
    got = await tools(
        "formula.catalog",
        {"table_id": "0190a000-0000-7000-8000-000000000001", "keyword": "涨跌"},
    )
    assert isinstance(got, dict)
    assert got["functions"] == []
    assert "不要自己编" in str(got["note"])


async def test_a_broken_formula_comes_back_as_an_answer_not_a_failure() -> None:
    """验证非法公式校验结果作为正常响应内容返回而非抛错。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """校验请求路径并返回公式语法错误响应。

        Args: request。
        """
        assert request.url.path.endswith("/formula:validate")
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"is_ok": False, "error": "未知函数 FOO"},
            },
        )

    got = await _tools(handler)(
        "formula.validate",
        {
            "table_id": "0190a000-0000-7000-8000-000000000001",
            "formula": "FOO(1)",
        },
    )
    assert got == {"is_ok": False, "error": "未知函数 FOO"}


async def test_a_trial_run_carries_the_sample_values_over() -> None:
    """验证公式预览会将样本值与列键一并转发至上游。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言预览请求载荷并返回模拟计算结果。

        Args: request。
        """
        body = json.loads(request.content)
        assert body["values"] == {"本期": 120}
        assert body["column_key"] == "增量"
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"is_ok": True, "value": 20, "history_refs": ["PREV"]},
            },
        )

    got = await _tools(handler)(
        "formula.preview",
        {
            "table_id": "0190a000-0000-7000-8000-000000000001",
            "formula": "{本期} - PREV({本期}, 1)",
            "column_key": "增量",
            "values": {"本期": 120},
        },
    )
    assert isinstance(got, dict)
    assert got["value"] == 20


async def test_a_trial_run_without_sample_values_still_sends_the_grid() -> None:
    """验证公式预览未传样本值时仍携带空值映射。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """断言空样本值映射并返回模拟预览结果。

        Args: request。
        """
        assert json.loads(request.content)["values"] == {}
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"is_ok": True, "value": None},
            },
        )

    got = await _tools(handler)(
        "formula.preview",
        {
            "table_id": "0190a000-0000-7000-8000-000000000001",
            "formula": "{本期}",
        },
    )
    assert isinstance(got, dict)
    assert got["is_ok"] is True


async def test_a_missing_table_id_is_refused_before_the_call() -> None:
    """验证公式目录缺少表标识时在调用上游前即拒绝请求。"""
    with pytest.raises(UnknownServerTool):
        await _tools(_functions([]))("formula.catalog", {})
