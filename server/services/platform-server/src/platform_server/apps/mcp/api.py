"""平台 MCP 的无状态 Streamable HTTP JSON 响应入口（ADR-0068）。"""

import asyncio
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.responses import JSONResponse, Response

from lib.errors import AppError
from lib.logging import current_traceparent, get_logger, parse_traceparent
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue, failure
from platform_server.apps.mcp.permissions import route_guards
from platform_server.apps.mcp.tools import (
    TOOL_BUDGET,
    ToolContext,
    definitions,
    invoke,
)
from platform_server.deps import get_container, require
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=API_PREFIX, tags=["platform-mcp"], dependencies=[Depends(require())]
)
_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")  # 支持的协议版本
_LIMIT = 8 * 1024 * 1024  # 请求体字节上限
_logger = get_logger("platform.mcp")
_GUIDE = (  # 首次接入引导说明
    "首次接入请先调用 platform_describe(topic='tools') "
    "获取全部 5 个工具的完整使用方法与参数细节，或调用空参数 "
    "platform_discover({}) 列出全部 12 个功能组与 9 份专题手册"
    "（tools / collection / ledger / modeling / reports / "
    "dashboard_appearance / model_effects / bindings / workflows）。"
    "调用任何业务操作前先用 platform_describe(operation=...) "
    "展开入参、前置指引与恢复策略；配置大屏模块用 "
    "platform_describe(module_type=... 或 node_id=...)。"
    "修改大屏节点时先读结构版本，用 dashboard_preview(changes=...) "
    "预览，再提交 design.apply_node_edits；回包丢失按 recovery 核对回执。"
)


class Rpc(BaseModel):
    """表示单条 JSON-RPC 请求或通知消息体。"""

    model_config = ConfigDict(strict=True)
    jsonrpc: Literal["2.0"]
    id: str | int | None = None
    method: str
    params: dict[str, Any] = Field(default_factory=dict)


class ToolCall(BaseModel):
    """表示 MCP 工具调用请求参数。"""

    model_config = ConfigDict(strict=True)
    name: str
    arguments: dict[str, Any] = Field(default_factory=dict)


def _error(
    rpc_id: str | int | None, code: int, message: str, status: int = 200
) -> Response:
    """构造 JSON-RPC 错误响应。Args: rpc_id, code, message, status。"""
    return JSONResponse(
        {
            "jsonrpc": "2.0",
            "id": rpc_id,
            "error": {"code": code, "message": message},
        },
        status_code=status,
    )


def _catalog(request: Request) -> Catalog:
    """获取或初始化平台 MCP 操作目录。Args: request。"""
    app = request.app
    if not isinstance(
        catalog := getattr(app.state, "mcp_catalog", None), Catalog
    ):
        catalog = Catalog(app.openapi(), route_guards(app.routes))
        catalog.modules = [
            m.model_dump(
                include={
                    "type",
                    "display_name",
                    "description",
                    "keywords",
                    "category",
                }
            )
            for m in get_container(request).module_catalog.modules
        ]
        app.state.mcp_catalog = catalog
    return catalog


def _transport_check(request: Request) -> Response | None:
    """校验请求来源、认证头与协议版本。Args: request。"""
    if "origin" in request.headers:
        return Response(status_code=403)
    if (
        not request.headers.get("authorization", "")
        .lower()
        .startswith("bearer ")
    ):
        return Response(status_code=401, headers={"WWW-Authenticate": "Bearer"})
    if (
        request.headers.get("mcp-protocol-version", _VERSIONS[-1])
        not in _VERSIONS
    ):
        return _error(None, -32600, "不支持该 MCP 协议版本", 400)
    return None


async def _message(request: Request) -> Rpc | Response:
    """校验请求类型并解析限定大小的 JSON-RPC 消息。Args: request。"""
    if (
        request.headers.get("content-type", "").split(";")[0].strip()
        != "application/json"
    ):
        return Response(status_code=415)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > _LIMIT:
            return Response(status_code=413)
        body.extend(chunk)
    try:
        return Rpc.model_validate_json(body)
    except ValidationError as exc:
        parse = exc.errors(include_input=False)[0]["type"] == "json_invalid"
        return _error(
            None, -32700 if parse else -32600, "无效的 JSON-RPC 消息", 400
        )


@router.post(
    "/mcp",
    response_class=JSONResponse,
    summary="平台 MCP Streamable HTTP",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {"schema": Rpc.model_json_schema()}
            },
        }
    },
    responses={
        202: {"description": "通知已接受"},
        400: {"description": "协议错误"},
        401: {"description": "凭据无效"},
        403: {"description": "来源或权限被拒绝"},
    },
)
async def mcp(
    request: Request, catalog: Annotated[Catalog, Depends(_catalog)]
) -> Response:
    """处理单条 JSON-RPC 消息。Args: request, catalog。"""
    if denied := _transport_check(request):
        return denied
    rpc = await _message(request)
    if isinstance(rpc, Response):
        return rpc
    if rpc.id is None:
        if (
            rpc.method.startswith("notifications/")
            and "id" not in rpc.model_fields_set
        ):
            return Response(status_code=202)
        return _error(None, -32600, "请求缺少有效 id", 400)
    value = await _dispatch(request, catalog, rpc)
    if isinstance(value, Response):
        return value
    return JSONResponse({"jsonrpc": "2.0", "id": rpc.id, "result": value})


async def _dispatch(
    request: Request, catalog: Catalog, rpc: Rpc
) -> dict[str, object] | Response:
    """按 JSON-RPC 方法分发并执行请求。Args: request, catalog, rpc。"""
    match rpc.method:
        case "initialize":
            version = rpc.params.get("protocolVersion")
            return {
                "protocolVersion": (
                    version if version in _VERSIONS else _VERSIONS[0]
                ),
                "capabilities": {"tools": {}},
                "serverInfo": {
                    "name": "digitaltwin-platform",
                    "version": "1.0",
                },
                "instructions": _GUIDE,
            }
        case "ping":
            return {}
        case "tools/list":
            return {"tools": definitions()}
        case "tools/call":
            try:
                call = ToolCall.model_validate(rpc.params)
            except ValidationError:
                return _error(rpc.id, -32602, "无效的工具调用")
            return await _call(request, catalog, call)
        case _:
            return _error(rpc.id, -32601, "未实现该方法")


async def _call(
    request: Request, catalog: Catalog, call: ToolCall
) -> dict[str, object]:
    """构造工具执行上下文并调用目标工具。Args: request, catalog, call。"""
    edge = str(get_container(request).settings.mcp_edge_url)
    async with httpx.AsyncClient(
        base_url=edge,
        trust_env=False,
        timeout=16,
        headers={"Authorization": request.headers["authorization"]},
    ) as client:
        context = ToolContext(
            catalog,
            client,
            request.app.state.mcp_preview_slots,
            get_container(request).module_catalog,
        )
        try:
            async with asyncio.timeout(TOOL_BUDGET):
                return await invoke(context, call.name, call.arguments)
        except (
            ValidationError,
            InputIssue,
            AppError,
            TimeoutError,
            httpx.RequestError,
            OSError,
            ValueError,
        ) as error:
            return _tool_failure(error, call, catalog)


def _tool_failure(
    error: Exception, call: ToolCall, catalog: Catalog
) -> dict[str, object]:
    """将执行异常转换为统一 MCP 失败响应。Args: error, call, catalog。"""
    if isinstance(error, ValidationError):
        fields = [
            {
                "field": ".".join(map(str, e["loc"])),
                "expected": e["msg"],
                "code": e["type"],
            }
            for e in error.errors(include_input=False)
        ]
        return failure("invalid_arguments", "请修正工具参数", fields=fields)
    if isinstance(error, InputIssue):
        return failure(
            error.code,
            str(error),
            fields=[{"field": error.field, "expected": error.expected}],
        )
    if isinstance(error, AppError):
        return failure(
            str(error.code),
            error.message,
            fields=[
                {"field": e.field, "expected": e.message, "code": e.code}
                for e in error.details
            ],
        )
    if isinstance(error, (TimeoutError, httpx.RequestError)):
        name = call.arguments.get("operation")
        hint = (
            catalog.describe(name)["recovery"]
            if isinstance(name, str) and name in catalog.operations
            else "重新读取当前状态"
        )
        return failure(
            "transport_unknown",
            "网关未返回可确认的结果",
            recovery=hint,
            trace=parse_traceparent(current_traceparent()),
        )
    if isinstance(error, OSError):
        _logger.warning("mcp_render_unavailable", "无法启动或完成浏览器渲染")
        return failure("render_unavailable", "浏览器渲染不可用")
    return failure("invalid_tool_input", str(error))


@router.api_route("/mcp", methods=["GET", "DELETE"], include_in_schema=False)
async def mcp_stream(request: Request) -> Response:
    """无状态端点不创建独立事件流。Args: request。"""
    return _transport_check(request) or Response(
        status_code=405, headers={"Allow": "POST"}
    )
