"""提供外部 MCP 服务器客户端与工具目录管理能力。"""

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any, cast

import httpx

from lib.logging import get_logger
from lib.resilience import CircuitBreaker

_logger = get_logger("assistant.upstream.mcp")

_DISCOVER = "tools/list"  # 获取工具列表方法名
_INVOKE = "tools/call"  # 调用工具方法名
_ANNOTATIONS = "annotations"  # 工具注解字段名
_READ_ONLY_HINT = "readOnlyHint"  # 只读提示字段名


class McpUnavailable(RuntimeError):
    """表示指定 MCP 服务器当前不可用。"""


@dataclass(frozen=True)
class McpServer:
    """描述一路外部 MCP 服务器配置。"""

    name: str
    url: str
    is_auth_required: bool = False  # 是否需要携带鉴权头


@dataclass(frozen=True)
class McpToolInfo:
    """描述 MCP 服务器声明的单个工具元数据。"""

    server: str
    tool: str
    description: str
    input_schema: dict[str, Any]
    has_read_only_hint: bool = False  # 是否声明为只读

    @property
    def is_read_only(self) -> bool:
        """判断该工具是否明确声明为只读。"""
        return self.has_read_only_hint


class McpClient:
    """通过 HTTP 调用外部 MCP 服务器。"""

    def __init__(self, *, timeout_s: float) -> None:
        """初始化客户端超时配置。Args: timeout_s。"""
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    def use_transport(self, transport: httpx.AsyncBaseTransport) -> None:
        """替换底层传输层供测试注入，须在首次调用前设置。

        Args: transport。
        """
        self._transport = transport

    async def close(self) -> None:
        """关闭客户端并释放占用的网络资源。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    async def list_tools(
        self, server: McpServer, token: str | None
    ) -> list[McpToolInfo]:
        """查询指定服务器提供的工具清单。

        Args: server, token。
        """
        body = await self._rpc(server, token, _DISCOVER, {})
        listed = body.get("tools")
        rows = cast("list[object]", listed) if isinstance(listed, list) else []
        return [
            info
            for info in (_tool_of(server.name, row) for row in rows)
            if info is not None
        ]

    async def call_tool(
        self,
        server: McpServer,
        token: str | None,
        tool: str,
        arguments: dict[str, Any],
    ) -> Any:
        """调用指定服务器上的工具并返回执行结果。

        Args: server, token, tool, arguments。
        """
        return await self._rpc(
            server, token, _INVOKE, {"name": tool, "arguments": arguments}
        )

    async def _rpc(
        self,
        server: McpServer,
        token: str | None,
        method: str,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        """向指定服务器发起单次 RPC 调用并返回结果对象。

        Args: server, token, method, params。
        """
        client = self._client()
        headers = {"content-type": "application/json"}
        if token:
            headers["authorization"] = f"Bearer {token}"
        payload = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        }
        try:
            reply = await client.post(server.url, json=payload, headers=headers)
            reply.raise_for_status()
            body = reply.json()
        except (httpx.HTTPError, json.JSONDecodeError) as error:
            raise McpUnavailable(
                f"{server.name} 没答上来：{type(error).__name__}"
            ) from error
        if not isinstance(body, dict):
            raise McpUnavailable(f"{server.name} 回了一段读不懂的东西")
        envelope = cast("dict[str, Any]", body)
        if "error" in envelope:
            raise McpUnavailable(f"{server.name} 回了一条错误")
        result = envelope.get("result")
        if not isinstance(result, dict):
            raise McpUnavailable(f"{server.name} 没有返回有效执行结果")
        return cast("dict[str, Any]", result)

    def _client(self) -> httpx.AsyncClient:
        """获取已配置的异步 HTTP 客户端实例。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                timeout=self._timeout_s, transport=self._transport
            )
        return self._http


@dataclass
class McpCatalog:
    """维护已接入的 MCP 服务器及其可用工具目录。"""

    client: McpClient
    servers: tuple[McpServer, ...]
    tokens: dict[str, str]
    breakers: dict[str, CircuitBreaker]
    _found: dict[str, tuple[McpToolInfo, ...]] = field(  # 已发现工具缓存
        default_factory=dict[str, tuple[McpToolInfo, ...]]
    )

    async def refresh(self) -> None:
        """刷新全部已配置服务器的工具目录。"""
        answers = await asyncio.gather(
            *(self._ask(server) for server in self.servers)
        )
        for server, found in zip(self.servers, answers, strict=True):
            self._found[server.name] = found

    async def refresh_server(self, name: str) -> None:
        """仅刷新指定服务器的工具目录。

        Args: name。
        """
        server = next((one for one in self.servers if one.name == name), None)
        self._found[name] = () if server is None else await self._ask(server)

    def tools(self) -> tuple[McpToolInfo, ...]:
        """返回当前已发现的全部工具。"""
        return tuple(
            info
            for server in self.servers
            for info in self._found.get(server.name, ())
        )

    def find(self, server: str, tool: str) -> McpToolInfo | None:
        """按服务器名和工具名查找工具定义。

        Args: server, tool。
        """
        return next(
            (one for one in self._found.get(server, ()) if one.tool == tool),
            None,
        )

    async def call(
        self, server: str, tool: str, arguments: dict[str, Any]
    ) -> Any:
        """调用指定服务器上的工具。

        Args: server, tool, arguments。
        """
        found = next((one for one in self.servers if one.name == server), None)
        if found is None:
            raise McpUnavailable(f"没有 {server} 这一路 MCP")
        breaker = self.breakers[server]
        probe_token = breaker.guard()
        try:
            reply = await self.client.call_tool(
                found, self.tokens.get(server), tool, arguments
            )
        except McpUnavailable:
            breaker.record_failure("call")
            raise
        except BaseException:
            _hand_back(breaker, probe_token=probe_token)
            raise
        breaker.record_success()
        return reply

    async def _ask(self, server: McpServer) -> tuple[McpToolInfo, ...]:
        """查询单路服务器的工具列表，失败时返回空元组。

        Args: server。
        """
        breaker = self.breakers[server.name]
        allowed, probe_token = breaker.acquire()
        if not allowed:
            return ()
        try:
            listed = await self.client.list_tools(
                server, self.tokens.get(server.name)
            )
        except McpUnavailable:
            breaker.record_failure("list")
            _logger.warning(
                "mcp_list_failed", "MCP 工具目录拉取失败", server=server.name
            )
            return ()
        except BaseException:
            _hand_back(breaker, probe_token=probe_token)
            raise
        breaker.record_success()
        return tuple(listed)


def _hand_back(breaker: CircuitBreaker, *, probe_token: int | None) -> None:
    """在未记录成败退出时归还本次探测租约。

    Args: breaker, probe_token。
    """
    if probe_token is not None:
        breaker.release_probe(probe_token)


def _tool_of(server: str, row: object) -> McpToolInfo | None:
    """将服务器返回的工具记录解析为工具信息，格式无效时返回 None。

    Args: server, row。
    """
    if not isinstance(row, dict):
        return None
    raw = cast("dict[str, Any]", row)
    name = raw.get("name")
    if not isinstance(name, str) or not name:
        return None
    schema = raw.get("inputSchema")
    annotations = raw.get(_ANNOTATIONS)
    marks = (
        cast("dict[str, Any]", annotations)
        if isinstance(annotations, dict)
        else {}
    )
    hint = marks.get(_READ_ONLY_HINT) is True
    return McpToolInfo(
        server=server,
        tool=name,
        description=str(raw.get("description") or ""),
        input_schema=(
            cast("dict[str, Any]", schema) if isinstance(schema, dict) else {}
        ),
        has_read_only_hint=hint,
    )
