"""验证外部 MCP 工具目录发现、命名规范、授权过滤与故障隔离契约。"""

import asyncio
from collections.abc import Callable

import httpx
import pytest

from ai_assistant.apps.chat.services.intent.select import specs_for
from ai_assistant.apps.chat.services.tools.mcp_policy import (
    CONFIRMATION_CAPABILITY,
    McpWritePolicy,
)
from ai_assistant.apps.chat.services.tools.providers.mcp import (
    BadToolName,
    McpTools,
    canonical_name,
    split_name,
)
from ai_assistant.apps.chat.services.tools.registry import (
    ProviderDeps,
    build_registry,
)
from ai_assistant.upstream import McpCatalog, McpClient, McpServer
from lib.resilience import CircuitBreaker
from lib.testing.clock import FrozenClock
from llmcore.codex import wire_names
from llmcore.tools.registry import DuplicateTool, registry_of

Handler = Callable[[httpx.Request], httpx.Response]

# 天气测试服务
WEATHER = McpServer(name="weather", url="http://weather.test/mcp")
NOTES = McpServer(name="notes", url="http://notes.test/mcp")  # 笔记测试服务


def _tool(name: str, *, is_read_only: bool = True) -> dict[str, object]:
    """构造测试用 MCP 工具描述对象。

    Args: name, is_read_only。
    """
    body: dict[str, object] = {
        "name": name,
        "description": "拿个数",
        "inputSchema": {"type": "object", "properties": {}, "required": []},
    }
    if is_read_only:
        body["annotations"] = {"readOnlyHint": True}
    return body


def _reply(tools: list[dict[str, object]]) -> httpx.Response:
    """构造返回指定工具清单的模拟响应。

    Args: tools。
    """
    return httpx.Response(
        200, json={"jsonrpc": "2.0", "id": 1, "result": {"tools": tools}}
    )


def _catalog(
    handler: Handler, servers: tuple[McpServer, ...] = (WEATHER,)
) -> McpCatalog:
    """创建绑定模拟传输层的 MCP 工具目录实例。

    Args: handler, servers。
    """
    client = McpClient(timeout_s=1)
    client.use_transport(httpx.MockTransport(handler))
    return McpCatalog(
        client=client,
        servers=servers,
        tokens={},
        breakers={
            one.name: CircuitBreaker(
                name=f"mcp:{one.name}", failure_threshold=2, reset_after_s=60
            )
            for one in servers
        },
    )


async def test_a_read_only_tool_shows_up_under_a_dotted_name() -> None:
    """验证只读工具以点分规范名暴露为服务端工具。"""
    catalog = _catalog(lambda _request: _reply([_tool("forecast")]))
    await catalog.refresh()
    specs = McpTools(catalog=catalog).specs()
    assert [one.name for one in specs] == ["mcp.weather.forecast"]
    assert specs[0].runs_on == "server"


async def test_a_write_tool_stays_out_of_the_listing_until_allowed() -> None:
    """验证未获完整授权的写工具不会出现在工具清单中。"""
    catalog = _catalog(
        lambda _request: _reply([_tool("set_alert", is_read_only=False)])
    )
    await catalog.refresh()
    assert McpTools(catalog=catalog).specs() == ()
    allowed = McpTools(
        catalog=catalog, write_allowed=frozenset({"mcp.weather.set_alert"})
    )
    assert allowed.specs() == ()


async def test_allowlisted_write_cannot_execute_without_user_confirmation() -> (
    None
):
    """验证仅在白名单中而未经用户确认的写工具拒绝执行。"""
    dispatched: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """按请求类型记录写调用或返回工具清单。

        Args: request。
        """
        if b"tools/call" in request.content:
            dispatched.append("write")
            return httpx.Response(200, json={"result": {"ok": True}})
        return _reply([_tool("set_alert", is_read_only=False)])

    catalog = _catalog(handler)
    await catalog.refresh()
    tools = McpTools(
        catalog=catalog, write_allowed=frozenset({"mcp.weather.set_alert"})
    )
    with pytest.raises(LookupError):
        await tools.run("mcp.weather.set_alert", {})
    assert dispatched == []


def _authorized_tools(catalog: McpCatalog, codes: frozenset[str]) -> McpTools:
    """构造带写策略与指定业务权限码的 MCP 工具提供者。

    Args: catalog, codes。
    """
    return McpTools(
        catalog=catalog,
        write_allowed=frozenset({"mcp.weather.set_alert"}),
        write_policies={
            "mcp.weather.set_alert": McpWritePolicy(
                required_codes=frozenset({"dashboard:view", "dashboard:edit"}),
                target_parameter="dashboard_id",
                impact="更新指定大屏的测试标签",
            )
        },
        codes=codes,
    )


@pytest.mark.parametrize(
    "codes",
    [
        frozenset(),
        frozenset({"assistant:use"}),
        frozenset({"assistant:manage"}),
        frozenset({"llm:manage"}),
        frozenset({"dashboard:edit"}),
    ],
)
async def test_deployment_policy_does_not_grant_missing_business_permissions(
    codes: frozenset[str],
) -> None:
    """验证部署策略不能为缺少业务权限的调用方授予写工具。

    Args: codes。
    """
    catalog = _catalog(
        lambda _request: _reply([_tool("set_alert", is_read_only=False)])
    )
    await catalog.refresh()
    assert _authorized_tools(catalog, codes).specs() == ()


@pytest.mark.parametrize("reported", [None, [], ["mcp.weather.set_alert"]])
async def test_old_clients_cannot_receive_mcp_write_calls(
    reported: list[str] | None,
) -> None:
    """验证未声明确认能力的客户端不会收到 MCP 写工具规格。

    Args: reported。
    """
    catalog = _catalog(
        lambda _request: _reply([_tool("set_alert", is_read_only=False)])
    )
    await catalog.refresh()
    extra = _authorized_tools(
        catalog, frozenset({"dashboard:view", "dashboard:edit"})
    ).specs()
    assert not any(
        one.name == "mcp.weather.set_alert"
        for one in specs_for("unknown", reported, extra=extra)
    )


async def test_authorized_write_waits_for_exclusive_trusted_confirmation() -> (
    None
):
    """验证已授权写工具须经独占客户端确认且不可直接服务端执行。"""
    catalog = _catalog(
        lambda _request: _reply([_tool("set_alert", is_read_only=False)])
    )
    await catalog.refresh()
    extra = _authorized_tools(
        catalog, frozenset({"dashboard:view", "dashboard:edit"})
    ).specs()
    selected = specs_for("unknown", [CONFIRMATION_CAPABILITY], extra=extra)
    assert selected[-1].runs_on == "client"
    assert selected[-1].is_exclusive is True
    with pytest.raises(LookupError):
        await _authorized_tools(
            catalog, frozenset({"dashboard:view", "dashboard:edit"})
        ).run("mcp.weather.set_alert", {})


async def test_remote_read_only_hint_cannot_demote_a_declared_write() -> None:
    """验证远端只读提示不能将已声明的写工具降级为只读执行。"""
    catalog = _catalog(lambda _request: _reply([_tool("set_alert")]))
    await catalog.refresh()
    tools = _authorized_tools(
        catalog, frozenset({"dashboard:view", "dashboard:edit"})
    )
    assert tools.specs()[0].runs_on == "client"
    with pytest.raises(LookupError):
        await tools.run("mcp.weather.set_alert", {})


async def test_read_only_execution_is_preserved() -> None:
    """验证只读工具可正常在服务端执行并返回结果。"""
    dispatched: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """按请求类型返回只读结果或工具清单。

        Args: request。
        """
        if b"tools/call" in request.content:
            dispatched.append("read")
            return httpx.Response(
                200,
                json={
                    "result": {"content": [{"type": "text", "text": "read-ok"}]}
                },
            )
        return _reply([_tool("forecast")])

    catalog = _catalog(handler)
    await catalog.refresh()
    result = await McpTools(catalog=catalog).run("mcp.weather.forecast", {})
    assert "read-ok" in str(result)
    assert dispatched == ["read"]


async def test_a_tool_without_the_read_only_hint_counts_as_a_write() -> None:
    """验证缺少只读标记的工具默认按写工具处理。"""
    catalog = _catalog(
        lambda _request: _reply([_tool("wipe", is_read_only=False)])
    )
    await catalog.refresh()
    assert McpTools(catalog=catalog).specs() == ()


async def test_one_dead_server_does_not_take_the_others_with_it() -> None:
    """验证单个外部服务故障不会影响其他服务的工具发现。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """模拟指定服务连接失败并返回其余服务清单。

        Args: request。
        """
        if "weather" in str(request.url):
            raise httpx.ConnectError("down")
        return _reply([_tool("list")])

    catalog = _catalog(handler, servers=(WEATHER, NOTES))
    await catalog.refresh()
    names = [one.name for one in McpTools(catalog=catalog).specs()]
    assert names == ["mcp.notes.list"]


async def test_a_dead_servers_breaker_opens_and_the_others_stay_closed() -> (
    None
):
    """验证故障服务的断路器独立打开而不影响其他服务。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """模拟指定服务连接失败并返回其余服务清单。

        Args: request。
        """
        if "weather" in str(request.url):
            raise httpx.ConnectError("down")
        return _reply([_tool("list")])

    catalog = _catalog(handler, servers=(WEATHER, NOTES))
    await catalog.refresh()
    await catalog.refresh()
    assert not catalog.breakers["weather"].acquire()[0]
    assert catalog.breakers["notes"].acquire()[0]


async def test_a_broken_row_is_dropped_and_the_rest_survive() -> None:
    """验证格式异常的单条工具记录会被丢弃且不影响其余记录。"""
    catalog = _catalog(
        lambda _request: _reply([{"no": "name"}, _tool("forecast")])
    )
    await catalog.refresh()
    names = [one.name for one in McpTools(catalog=catalog).specs()]
    assert names == ["mcp.weather.forecast"]


async def test_running_an_unlisted_tool_is_refused() -> None:
    """验证调用不在允许清单内的工具会被拒绝。"""
    catalog = _catalog(
        lambda _request: _reply([_tool("set_alert", is_read_only=False)])
    )
    await catalog.refresh()
    with pytest.raises(LookupError):
        await McpTools(catalog=catalog).run("mcp.weather.set_alert", {})


def test_names_use_dots_so_the_subscription_route_can_round_trip() -> None:
    """验证点分规范工具名可经过线名编解码无损往返。"""
    name = canonical_name("weather", "get_forecast")
    assert name == "mcp.weather.get_forecast"
    assert wire_names.from_wire(wire_names.to_wire(name)) == name


def test_a_name_with_double_underscore_is_refused() -> None:
    """验证包含双下划线的工具名会被拒绝。"""
    with pytest.raises(BadToolName):
        canonical_name("weather", "get__forecast")


def test_a_name_with_a_dot_is_refused() -> None:
    """验证服务名或工具名片段中包含点号时会被拒绝。"""
    with pytest.raises(BadToolName):
        canonical_name("wea.ther", "forecast")


def test_split_only_claims_its_own_names() -> None:
    """验证工具名拆分仅识别合法的 MCP 规范名。"""
    assert split_name("mcp.weather.forecast") == ("weather", "forecast")
    assert split_name("points.search") is None
    assert split_name("mcp.weather") is None


async def test_the_mcp_specs_land_at_the_very_end_of_the_registry() -> None:
    """验证外部 MCP 工具规格追加在注册表末尾。"""
    catalog = _catalog(lambda _request: _reply([_tool("forecast")]))
    await catalog.refresh()
    registry = build_registry(ProviderDeps(mcp=catalog))
    assert registry.specs[-1].name == "mcp.weather.forecast"
    assert registry.specs_of("mcp") == (registry.specs[-1],)


async def test_an_mcp_tool_that_shadows_a_builtin_name_is_caught() -> None:
    """验证重复注册同名 MCP 工具会在装配期抛出异常。"""
    catalog = _catalog(lambda _request: _reply([_tool("forecast")]))
    await catalog.refresh()
    clash = McpTools(catalog=catalog)
    with pytest.raises(DuplicateTool):
        registry_of((clash, clash))


async def test_no_mcp_configured_leaves_the_registry_exactly_as_it_was() -> (
    None
):
    """验证未配置外部 MCP 服务时工具注册表保持不变。"""
    catalog = _catalog(lambda _request: _reply([]), servers=())
    assert (
        build_registry(ProviderDeps(mcp=catalog)).specs
        == build_registry().specs
    )


async def test_the_selector_appends_the_round_only_specs() -> None:
    """验证工具选择器将额外传入的 MCP 工具规格附加在末尾。"""
    catalog = _catalog(lambda _request: _reply([_tool("forecast")]))
    await catalog.refresh()
    extra = McpTools(catalog=catalog).specs()
    picked = specs_for("dashboard-editor", [], extra=extra)
    assert picked[-1].name == "mcp.weather.forecast"
    assert specs_for("dashboard-editor", [])[-1].name != "mcp.weather.forecast"


async def test_the_servers_are_asked_side_by_side() -> None:
    """验证目录刷新会并发请求多个外部 MCP 服务。"""
    notes_asked = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        """协调两路请求并发到达并返回各自工具清单。

        Args: request。
        """
        if "weather" in str(request.url):
            await notes_asked.wait()
            return _reply([_tool("now")])
        notes_asked.set()
        return _reply([_tool("list")])

    catalog = _catalog(
        handler, servers=(WEATHER, NOTES)
    )  # pyright: ignore[reportArgumentType]
    await asyncio.wait_for(catalog.refresh(), timeout=2)
    names = [one.name for one in McpTools(catalog=catalog).specs()]
    assert names == ["mcp.weather.now", "mcp.notes.list"]


def _crashing(request: httpx.Request) -> httpx.Response:
    """模拟传输层抛出未预期运行时异常。

    Args: request。
    """
    del request
    raise RuntimeError("传输层自己崩了")


def _half_open(catalog: McpCatalog) -> CircuitBreaker:
    """将指定目录的天气服务断路器置为半开状态。

    Args: catalog。
    """
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="mcp:weather", failure_threshold=1, reset_after_s=60, clock=clock
    )
    breaker.record_failure("t")
    clock.advance(61)
    catalog.breakers["weather"] = breaker
    return breaker


async def test_a_call_probe_that_crashes_is_handed_back() -> None:
    """验证工具调用探测发生意外异常时会归还半开探测资格。"""
    catalog = _catalog(_crashing)
    breaker = _half_open(catalog)
    with pytest.raises(RuntimeError):
        await catalog.call("weather", "temp", {})
    assert breaker.acquire()[0] is True


async def test_a_listing_probe_that_crashes_is_handed_back() -> None:
    """验证清单刷新探测发生意外异常时会归还半开探测资格。"""
    catalog = _catalog(_crashing)
    breaker = _half_open(catalog)
    with pytest.raises(RuntimeError):
        await catalog.refresh_server("weather")
    assert breaker.acquire()[0] is True


async def test_a_crash_while_closed_neither_counts_nor_opens() -> None:
    """验证断路器关闭状态下的意外异常不计入失败也不触发熔断。"""
    catalog = _catalog(_crashing)
    breaker = catalog.breakers["weather"]
    for _ in range(3):
        with pytest.raises(RuntimeError):
            await catalog.call("weather", "temp", {})
    assert breaker.state == "closed"
