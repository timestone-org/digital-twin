"""只向部署的边缘网关提交登记操作，目标路径重新执行闸 1 与闸 2。"""

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Annotated, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, JsonValue, TypeAdapter

from lib.logging import current_traceparent
from platform_server.apps.mcp.catalog import Operation
from platform_server.apps.mcp.feedback import InputIssue

MAX_RESULT_BYTES = 4 * 1024 * 1024
EDGE_BUDGET = 18
_SEGMENT = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}")
_JSON: TypeAdapter[JsonValue] = TypeAdapter(JsonValue)


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Execute(Arguments):
    operation: str
    path: dict[str, str] = Field(default_factory=dict)
    query: dict[str, str | int | bool | list[str]] = Field(default_factory=dict)
    body: JsonValue = None
    view: Literal["full", "outline"] = "full"
    region: (
        Literal["top-left", "top-right", "bottom-left", "bottom-right"] | None
    ) = None
    module_type: str | None = None
    client_key: str | None = None
    idempotency_key: (
        Annotated[str, Field(pattern=r"^[A-Za-z0-9._:-]{1,128}$")] | None
    ) = None


@dataclass(frozen=True)
class Outcome:
    status: int
    value: JsonValue

    @property
    def has_failed(self) -> bool:
        return not httpx.codes.is_success(self.status)


def _path(op: Operation, args: Execute) -> str:
    names = set(re.findall(r"{(\w+)}", op.path))
    for field in sorted(names - args.path.keys()):
        raise InputIssue(f"path.{field}", f"缺少路径参数 {field}", "missing")
    for key, value in args.path.items():
        if key not in names or not _SEGMENT.fullmatch(value):
            raise InputIssue(
                f"path.{key}", "路径参数必须逐项匹配详情中的标识符"
            )
    return op.path.format_map(args.path)


def _check(op: Operation, args: Execute) -> None:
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
    if op.keyed and not op.is_read_only and not args.idempotency_key:
        raise InputIssue(
            "idempotency_key", "该操作需要稳定的 idempotency_key", "missing"
        )
    if args.idempotency_key and not any(
        p["name"].lower() == "idempotency-key" for p in params
    ):
        raise ValueError("该操作不支持 idempotency_key")


async def request_operation(
    client: httpx.AsyncClient, op: Operation, args: Execute
) -> Outcome:
    """提交一次固定路由请求，保留业务状态码。Args: client, op, args。"""
    _check(op, args)
    headers = {"traceparent": current_traceparent()}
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
        return Outcome(response.status_code, _decode(response, buffer))


def _decode(response: httpx.Response, body: bytearray) -> JsonValue:
    if not body:
        return None
    if "application/json" not in response.headers.get("content-type", ""):
        if response.is_success:
            raise ValueError("网关没有返回平台 JSON 响应")
        return {"message": f"网关返回 HTTP {response.status_code}"}
    return _JSON.validate_python(json.loads(body))
