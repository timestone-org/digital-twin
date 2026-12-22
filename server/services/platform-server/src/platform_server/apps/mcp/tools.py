"""MCP 常驻工具；业务输入详情由操作目录按需提供。"""

import asyncio
import json
from collections.abc import Mapping
from dataclasses import dataclass
from http import HTTPStatus
from typing import Any, cast

import httpx
from pydantic import Field, JsonValue

from lib.auth import CallerContext
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.mcp.binding_status import ProbeOptions, probe_node
from platform_server.apps.mcp.candidates import (
    apply_full_candidate,
    candidate,
)
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import (
    Arguments,
    Execute,
    Outcome,
    WriteExecute,
    request_operation,
)
from platform_server.apps.mcp.manual import (
    Describe,
    assets_by_reference,
    module_manual,
)
from platform_server.apps.mcp.outline import select_nodes
from platform_server.apps.mcp.preview import RENDER_BUDGET, Preview, render
from platform_server.apps.mcp.topics import topic_manual

TOOL_BUDGET = 22  # 单次工具调用总预算（秒）
_PREVIEW_READ_BUDGET = TOOL_BUDGET - RENDER_BUDGET - 1  # 预览前置读取预算（秒）


class Discover(Arguments):
    """平台能力发现工具的查询参数。"""

    group: str = Field(
        default="",
        description=(
            "可选分组过滤：留空且 search 为空时列出全部 16 个功能组"
            "（含同网关 opcua / hierarchy / knowledge / assistant）、"
            "14 份专题、5 个工具、服务在线态与当前账号摘要；"
            "可填功能组名或 modules / tools / topics。"
        ),
    )
    search: str = Field(
        default="",
        description=(
            "可选关键词（中文业务说法或英文操作名，忽略大小写与空白），"
            "同时匹配操作、大屏模块、工具与专题手册。"
        ),
    )


@dataclass(frozen=True)
class Tool:
    """常驻工具的描述、参数模型与只读属性。"""

    description: str
    arguments: type[Arguments]
    is_read_only: bool = True


_TOOLS = {  # 常驻工具注册表
    "platform_discover": Tool(
        (
            "按业务说法搜索操作、模块、工具和专题手册；"
            "空参数返回全部 16 个功能组、14 份专题、5 个工具、同网关服务状态"
            "与当前账号摘要。首次接入可先调 platform_describe(topic='tools') "
            "或 topic='caller'。"
        ),
        Discover,
    ),
    "platform_describe": Tool(
        (
            "按需查详细契约与用法（四选一）："
            "topic='tools'/'caller' 查全部 5 个工具用法与当前账号权限码，"
            "topic 另支持 collection/ledger/equipment/modeling/reports/"
            "dashboard_appearance/model_effects/bindings/opcua/hierarchy/"
            "knowledge/workflows；operation 查接口入参、权限与前置指引"
            "（include_output=true 带出参）；module_type / node_id "
            "查大屏模块手册与实时槽位解析（支持 section 与 field）。"
        ),
        Describe,
    ),
    "platform_read": Tool(
        (
            "按 operation 读取业务数据或执行无副作用预检、试算与推理。"
            "先 platform_describe(operation=...)，再传 path/query/body；"
            "大屏结构可用 view='outline' 过滤。"
        ),
        Execute,
    ),
    "platform_write": Tool(
        (
            "创建、修改、删除、发布或启动异步任务。"
            "先 platform_describe(operation=...)；"
            "标明 idempotencyKey='required' 时须在顶层提供 "
            "idempotency_key。"
        ),
        WriteExecute,
        False,
    ),
    "dashboard_preview": Tool(
        (
            "将指定大屏（含未发布草稿）渲染为 PNG，"
            "支持 720p/1080p/4k/design 视口；"
            "可传 changes 局部预演或 candidate 全量候选预演"
            "（增删节点、改绑、主题与联动）、sample_values 注入模拟点位样本、"
            "focus_node_id 单节点裁切、diagnostics 视觉诊断与 "
            "probe_bindings 绑定样本核对。"
        ),
        Preview,
    ),
}


def definitions() -> list[dict[str, object]]:
    """返回全部常驻工具的定义列表。"""
    return [
        {
            "name": name,
            "description": tool.description,
            "inputSchema": tool.arguments.model_json_schema(),
            "annotations": {
                "readOnlyHint": tool.is_read_only,
                "destructiveHint": not tool.is_read_only,
            },
        }
        for name, tool in _TOOLS.items()
    ]


def result(value: object, *, has_failed: bool = False) -> dict[str, object]:
    """将工具返回值包装为 MCP 响应信封。Args: value, has_failed。"""
    return {
        "isError": has_failed,
        "content": [
            {"type": "text", "text": json.dumps(value, ensure_ascii=False)}
        ],
    }


@dataclass(frozen=True)
class ToolContext:
    """工具调用所需的目录、客户端、并发与调用者上下文。"""

    catalog: Catalog
    client: httpx.AsyncClient
    preview_slots: asyncio.Semaphore
    modules: ModuleCatalog | None = None
    caller: CallerContext | None = None


async def invoke(
    context: ToolContext, name: str, arguments: Mapping[str, Any]
) -> dict[str, object]:
    """根据工具类型分发。Args: context, name, arguments。"""
    if name == "platform_discover":
        query = Discover.model_validate(arguments)
        return result(
            context.catalog.discover(
                query.group, query.search, caller=context.caller
            )
        )
    if name == "platform_describe":
        request = Describe.model_validate(arguments)
        return await _describe(context, request)
    if name == "dashboard_preview":
        return await _preview(context, Preview.model_validate(arguments))
    if name not in {"platform_read", "platform_write"}:
        raise ValueError("未知工具")
    args: WriteExecute = (
        Execute.model_validate(arguments)
        if name == "platform_read"
        else WriteExecute.model_validate(arguments)
    )
    op = context.catalog.lookup(args.operation)
    legacy_validation = name == "platform_write" and op.name in {
        "reports.validate",
        "modeling.validate_pipeline",
    }
    if not legacy_validation and op.is_read_only != (name == "platform_read"):
        raise ValueError("读写工具与操作不匹配")
    if isinstance(args, Execute):
        if args.view == "outline" or op.name == "design.read_node_outline":
            return await _outline(context, args)
        if args.region or args.module_type or args.client_key:
            raise InputIssue("view", "结构过滤条件需使用 view=outline")
    outcome = await request_operation(context.client, op, args)
    if args.operation == "design.list_module_types" and not outcome.has_failed:
        return result(_module_index(outcome.value))
    return _business_result(outcome)


def _business_result(outcome: Outcome) -> dict[str, object]:
    """将业务操作结果转换为 MCP 响应与错误详情。Args: outcome。"""
    payload: dict[str, object] = {
        "http_status": outcome.status,
        "response": outcome.value,
    }
    if outcome.command_id:
        payload["command_id"] = outcome.command_id
    reply = result(payload, has_failed=outcome.has_failed)
    if outcome.has_failed:
        envelope = outcome.value if isinstance(outcome.value, dict) else {}
        error_detail: dict[str, object] = {
            "http_status": outcome.status,
            "code": envelope.get("code"),
            "message": envelope.get("message"),
            "fields": envelope.get("details") or [],
            "trace_id": envelope.get("trace_id"),
            "recovery": (
                "先核对回执与基础版本"
                if outcome.status == HTTPStatus.CONFLICT
                else "按操作详情的 recovery 处理"
            ),
        }
        if outcome.command_id:
            error_detail["command_id"] = outcome.command_id
        reply["structuredContent"] = {"error": error_detail}
    return reply


def _module_index(value: JsonValue) -> object:
    """提取大屏模块清单摘要列表。Args: value。"""
    if not isinstance(value, dict) or not isinstance(
        data := value.get("data"), dict
    ):
        raise ValueError("模块目录形状无效")
    modules = data.get("modules")
    if not isinstance(modules, list):
        raise ValueError("模块清单缺失")
    return [
        {k: m.get(k) for k in ("type", "display_name", "category")}
        for m in modules
        if isinstance(m, dict)
    ]


async def _preview(context: ToolContext, preview: Preview) -> dict[str, object]:
    """获取大屏文档并触发预览渲染。Args: context, preview。"""
    if context.preview_slots.locked():
        raise ValueError("渲染任务繁忙，请稍后再读")
    async with context.preview_slots:
        deadline_s = asyncio.get_running_loop().time() + _PREVIEW_READ_BUDGET
        op = context.catalog.lookup("design.read_dashboard")
        args = Execute(
            operation=op.name, path={"dashboard_id": str(preview.dashboard_id)}
        )
        async with asyncio.timeout_at(deadline_s):
            outcome = await request_operation(context.client, op, args)
        if outcome.has_failed:
            return _business_result(outcome)
        if not isinstance(outcome.value, dict) or not isinstance(
            doc := outcome.value.get("data"), dict
        ):
            raise ValueError("大屏文档形状无效")
        return await _render_document(context, preview, doc, deadline_s)


async def _render_document(
    context: ToolContext,
    preview: Preview,
    doc: dict[str, Any],
    deadline_s: float,
) -> dict[str, object]:
    """按预览选项执行渲染与绑定核对。

    Args: context, preview, doc, deadline_s。
    """
    if preview.changes and preview.candidate:
        raise InputIssue("candidate", "changes 与 candidate 不可同时传入")
    diff: list[dict[str, object]] = []
    change_summary: dict[str, object] | None = None
    warnings: list[str] = []
    if preview.changes:
        if context.modules is None:
            raise ValueError("模块清单尚未就绪")
        doc, diff = candidate(doc, preview.changes, context.modules)
    elif preview.candidate:
        if context.modules is None:
            raise ValueError("模块清单尚未就绪")
        full = apply_full_candidate(doc, preview.candidate, context.modules)
        doc = full.document
        diff = full.diff
        change_summary = full.change_summary
        warnings = full.warnings
    extra = bool(
        preview.changes
        or preview.candidate
        or preview.focus_node_id
        or preview.focus_entity_id
        or preview.should_diagnose
        or preview.should_probe_bindings
        or preview.sample_values
    )
    probe = None
    if preview.should_probe_bindings:
        target = next(
            (n for n in doc["nodes"] if n["id"] == str(preview.focus_node_id)),
            None,
        )
        if target is None:
            raise InputIssue("focus_node_id", "绑定核对需要本屏的目标节点")
        probe = await probe_node(
            context.catalog,
            context.client,
            target,
            deadline_s=deadline_s,
            options=ProbeOptions(
                authoring=context.catalog.authoring,
                offset=preview.probe_offset,
                limit=preview.probe_limit,
                entity_id=preview.probe_entity_id,
                field_key=preview.probe_field_key,
            ),
        )
    view = (doc, preview.viewport, str(context.client.base_url))
    content = (
        await render(*view, options=preview) if extra else await render(*view)
    )
    response: dict[str, object] = {"isError": False, "content": content}
    if extra:
        structured = _preview_structured(
            doc, content, diff, probe, preview, change_summary, warnings
        )
        response["structuredContent"] = structured
    return response


def _preview_structured(
    doc: dict[str, Any],
    content: list[dict[str, object]],
    diff: list[dict[str, object]],
    probe: object,
    preview: Preview,
    change_summary: dict[str, object] | None,
    warnings: list[str],
) -> dict[str, object]:
    """组装扩展预览返回的结构化摘要、绑定重映射、影响与警告字段。

    Args: doc, content, diff, probe, preview, change_summary, warnings。
    """
    structured: dict[str, object] = {
        "base_version": doc["row_version"],
        "persisted": False,
        "diff": assets_by_reference(diff),
        "visual": json.loads(str(content[-1]["text"])),
        "binding_status": probe,
    }
    remaps: list[object] = []
    impacts: list[object] = []
    for item in diff:
        raw_remaps = item.get("binding_remaps")
        if isinstance(raw_remaps, list):
            remaps.extend(cast(list[object], raw_remaps))
        raw_impacts = item.get("impact")
        if isinstance(raw_impacts, list):
            impacts.extend(cast(list[object], raw_impacts))
    if remaps:
        structured["binding_remaps"] = remaps
    if impacts:
        structured["impact"] = impacts
    if change_summary is not None:
        structured["change_summary"] = change_summary
    if warnings:
        structured["warnings"] = warnings
    if preview.sample_values:
        structured["sample_value_count"] = len(preview.sample_values)
    return structured


async def _describe(context: ToolContext, args: Describe) -> dict[str, object]:
    """查询操作、主题或模块手册详情。Args: context, args。"""
    if args.operation:
        return result(
            context.catalog.describe(
                args.operation, should_include_output=args.should_include_output
            )
        )
    if args.topic:
        return result(
            topic_manual(
                args.topic,
                context.catalog.authoring,
                caller=context.caller,
                service_status=context.catalog.service_status,
            )
        )
    node = None
    module = args.module_type
    if args.node_id:
        request = Execute(
            operation="design.read_node", path={"node_id": str(args.node_id)}
        )
        out = await request_operation(
            context.client, context.catalog.lookup(request.operation), request
        )
        if out.has_failed:
            return _business_result(out)
        node = _document(out)
        module = node["module_type"]
    request = Execute(
        operation="design.read_module_type", path={"module_type": str(module)}
    )
    out = await request_operation(
        context.client, context.catalog.lookup(request.operation), request
    )
    if out.has_failed:
        return _business_result(out)
    return result(module_manual(_document(out), node, args, context.catalog))


def _document(out: Outcome) -> dict[str, Any]:
    """提取业务响应信封中的文档对象。Args: out。"""
    if not isinstance(out.value, dict) or not isinstance(
        data := out.value.get("data"), dict
    ):
        raise ValueError("业务文档形状无效")
    return data


async def _outline(context: ToolContext, args: Execute) -> dict[str, object]:
    """按结构视图过滤条件查询大屏节点大纲。Args: context, args。"""
    if args.operation not in {
        "design.read_dashboard",
        "design.list_nodes",
        "design.read_node_outline",
    }:
        raise InputIssue("operation", "仅大屏或节点列表支持结构视图")
    source = context.catalog.lookup(args.operation)
    if source.name == "design.list_nodes":
        if set(args.query) != {"dashboard_id"} or args.path:
            raise InputIssue("query.dashboard_id", "需要且仅接受 dashboard_id")
        path = {"dashboard_id": str(args.query["dashboard_id"])}
    else:
        if args.query:
            raise InputIssue("query", "结构视图使用顶层过滤器")
        path = args.path
    request = Execute(
        operation="design.read_node_outline",
        path=path,
        body=args.body,
        idempotency_key=args.idempotency_key,
    )
    out = await request_operation(
        context.client, context.catalog.lookup(request.operation), request
    )
    if out.has_failed:
        return _business_result(out)
    return result(select_nodes(_document(out), args))
