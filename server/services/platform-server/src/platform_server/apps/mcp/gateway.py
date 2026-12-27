"""只向部署的边缘网关提交登记操作，目标路径重新执行闸 1 与闸 2。"""

import asyncio
import http.cookiejar
import json
import re
from dataclasses import dataclass
from typing import Annotated, Literal, NoReturn, cast

import httpx
from pydantic import BaseModel, ConfigDict, Field, JsonValue

from lib.logging import current_traceparent
from platform_server.apps.mcp.catalog import Operation
from platform_server.apps.mcp.feedback import InputIssue

MAX_RESULT_BYTES = 4 * 1024 * 1024  # 单次响应体字节上限
EDGE_BUDGET = 18  # 边缘网关请求超时秒数
_MCP_CLIENT_TIMEOUT_S = 16.0  # 共享边缘 HTTP 客户端请求超时秒数
_SEGMENT = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._:+-]{0,127}")  # 路径段正则


def build_mcp_http_client(
    base_url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    timeout_s: float = _MCP_CLIENT_TIMEOUT_S,
) -> httpx.AsyncClient:
    """构造禁存 Cookie、禁跟随重定向且无默认凭据的边缘客户端。

    Args: base_url, transport, timeout_s。
    """
    cookies = http.cookiejar.CookieJar(
        policy=http.cookiejar.DefaultCookiePolicy(allowed_domains=())
    )
    return httpx.AsyncClient(
        base_url=base_url,
        trust_env=False,
        follow_redirects=False,
        cookies=cookies,
        timeout=timeout_s,
        transport=transport,
    )


class Arguments(BaseModel):
    """所有 MCP 工具参数模型的严格基类。"""

    model_config = ConfigDict(extra="forbid", strict=True)


class WriteExecute(Arguments):
    """表示写操作的通用调用参数。"""

    operation: str = Field(
        description=(
            "已登记的平台操作名（形如 group.action），"
            "先用 platform_discover 获取，"
            "再用 platform_describe(operation=...) 看契约。"
        )
    )
    path: dict[str, str] = Field(
        default_factory=dict,
        description=(
            "路径参数键值对，" "须逐项匹配 describe 的 pathTemplate 占位符。"
        ),
    )
    query: dict[str, str | int | float | bool | list[str]] = Field(
        default_factory=dict,
        description=(
            "查询参数键值对，" "仅接受 describe 中 in=query 声明的键。"
        ),
    )
    body: JsonValue = Field(
        default=None,
        description=(
            "JSON 请求体，" "按 describe 的 body 与 components.schemas 构造。"
        ),
    )
    idempotency_key: (
        Annotated[str, Field(pattern=r"^[A-Za-z0-9._:-]{1,128}$")] | None
    ) = Field(
        default=None,
        description=(
            "稳定幂等键。describe 标明 idempotencyKey='required' 时必填；"
            "design.apply_node_edits 必须为 UUID。"
        ),
    )


class Execute(WriteExecute):
    """表示支持大纲过滤的只读操作调用参数。"""

    view: Literal["full", "outline"] = Field(
        default="full",
        description=(
            "仅用于大屏读取（read_dashboard / list_nodes / "
            "read_node_outline）：outline 返回省略 config_json 的"
            "轻量结构并支持过滤。"
        ),
    )
    region: (
        Literal["top-left", "top-right", "bottom-left", "bottom-right"] | None
    ) = Field(
        default=None,
        description=(
            "大屏象限过滤器，仅在 view='outline' 时可用，" "按节点中心估算。"
        ),
    )
    module_type: str | None = Field(
        default=None,
        description="按模块类型过滤大屏节点，仅在 view='outline' 时可用。",
    )
    client_key: str | None = Field(
        default=None,
        description=(
            "按稳定 client_key 精准过滤大屏节点，"
            "仅在 view='outline' 时可用。"
        ),
    )


@dataclass(frozen=True)
class Outcome:
    """封装边缘网关单次调用的状态码与结果。"""

    status: int
    value: JsonValue
    command_id: str | None = None

    @property
    def has_failed(self) -> bool:
        """判断下游 HTTP 状态码是否表示失败。"""
        return not httpx.codes.is_success(self.status)


def _path(op: Operation, args: WriteExecute) -> str:
    """校验并填充操作路径模板参数。Args: op, args。"""
    names = set(re.findall(r"{(\w+)}", op.path))
    for field in sorted(names - args.path.keys()):
        raise InputIssue(f"path.{field}", f"缺少路径参数 {field}", "missing")
    for key, value in args.path.items():
        if key not in names or ".." in value or not _SEGMENT.fullmatch(value):
            raise InputIssue(
                f"path.{key}", "路径参数必须逐项匹配详情中的标识符"
            )
    return op.path.format_map(args.path)


def _check(op: Operation, args: WriteExecute) -> None:
    """校验查询参数、请求体与幂等键契约。Args: op, args。"""
    params = op.spec.get("parameters", [])
    allowed = {p["name"] for p in params if p["in"] == "query"}
    if args.query.keys() - allowed:
        raise InputIssue(
            "query." + sorted(args.query.keys() - allowed)[0],
            "存在未声明的查询参数",
        )
    for parameter in params:
        if (
            parameter["in"] == "query"
            and parameter.get("required")
            and parameter["name"] not in args.query
        ):
            raise InputIssue(
                "query." + parameter["name"], "缺少必填查询参数", "missing"
            )
    if op.spec.get("requestBody", {}).get("required") and args.body is None:
        raise InputIssue("body", "需要 JSON 请求体", "missing")
    if args.body is not None and "requestBody" not in op.spec:
        raise ValueError("该操作不接受 body")
    if op.requires_idempotency_key and not args.idempotency_key:
        raise InputIssue(
            "idempotency_key", "该操作需要稳定的 idempotency_key", "missing"
        )
    if args.idempotency_key and not any(
        p["name"].lower() == "idempotency-key" for p in params
    ):
        raise ValueError("该操作不支持 idempotency_key")


async def request_operation(
    client: httpx.AsyncClient,
    op: Operation,
    args: WriteExecute,
    *,
    authorization: str | None = None,
) -> Outcome:
    """提交一次固定路由请求，保留业务状态码。

    Args: client, op, args, authorization。
    """
    _check(op, args)
    headers = {
        "Accept": "application/json",
        "traceparent": current_traceparent(),
    }
    if authorization is not None:
        headers["Authorization"] = authorization
    if args.idempotency_key:
        headers["Idempotency-Key"] = args.idempotency_key
    params = httpx.QueryParams(args.query)
    async with (
        asyncio.timeout(EDGE_BUDGET),
        client.stream(
            op.method.upper(),
            _path(op, args),
            params=params,
            json=args.body,
            headers=headers,
        ) as response,
    ):
        buffer = bytearray()
        async for chunk in response.aiter_bytes():
            if len(buffer) + len(chunk) > MAX_RESULT_BYTES:
                raise ValueError(
                    "结果过大，请分页读取；写操作请先核对已保存状态"
                )
            buffer.extend(chunk)
        return Outcome(
            response.status_code,
            _decode(response, buffer),
            command_id=response.headers.get("modeling-command-id"),
        )


def _reject_json_constant(token: str) -> NoReturn:
    """拒绝非标准 JSON 数值常量。Args: token。"""
    raise ValueError(f"网关返回非法 JSON 常量：{token}")


def _decode(response: httpx.Response, body: bytearray) -> JsonValue:
    """解析并校验边缘网关返回的 JSON 响应体。Args: response, body。"""
    if not body:
        return None
    if "application/json" not in response.headers.get("content-type", ""):
        if response.is_success:
            raise ValueError("网关没有返回平台 JSON 响应")
        return {"message": f"网关返回 HTTP {response.status_code}"}
    return cast(
        JsonValue, json.loads(body, parse_constant=_reject_json_constant)
    )
