"""同网关跨服务（OPC UA / 层级图 / 知识库 / AI 助手）MCP 清单与缓存。"""

import asyncio
import time
from collections.abc import Mapping
from dataclasses import dataclass
from http import HTTPStatus
from typing import Any, cast

import httpx

_PROBE_TIMEOUT_S = 1.5  # 探测单个同源服务契约的超时秒数
_FULL_TTL_S = 300.0  # 全部同源服务均可用时的契约缓存秒数
_PARTIAL_TTL_S = 30.0  # 存在未部署服务时的重探测间隔秒数


@dataclass(frozen=True)
class ExternalServiceSpec:
    """描述同网关下一个可按需接入 MCP 的业务服务。"""

    name: str
    group: str
    api_prefix: str
    openapi_path: str
    description: str
    routes: Mapping[str, str]


_OPCUA_ROUTES: dict[str, str] = {  # OPC UA 服务端管理与节点操作路由
    "instances": "get post",
    "instances/port-pool": "get",
    "instances/{instance_id}": "get put delete",
    "instances/{instance_id}:start": "post",
    "instances/{instance_id}:stop": "post",
    "instances/{instance_id}:restart": "post",
    "instances/{instance_id}/nodes": "get post",
    "instances/{instance_id}/nodes/{node_id}": "get put delete",
    "instances/{instance_id}/nodes/{node_id}/value": "get",
    "instances/{instance_id}/nodes/{node_id}:write": "post",
    "instances/{instance_id}/sessions": "get",
    "instances/{instance_id}/credentials": "get post",
    "instances/{instance_id}/credentials/{credential_id}": "delete",
    "instances/{instance_id}/trusted-certificates": "get post",
    "instances/{instance_id}/trusted-certificates/{certificate_id}": "delete",
    "runtime-params": "get",
    "runtime-params/opcua": "put",
    "runtime-params/opcua:reset": "post",
}

_HIERARCHY_ROUTES: dict[str, str] = {  # 计量层级图项目与版本管理路由
    "capabilities": "get",
    "projects": "get post",
    "projects/{project_id}": "get put delete",
    "projects/{project_id}/versions": "get",
    "projects/{project_id}:restore": "post",
}

_KNOWLEDGE_ROUTES: dict[str, str] = (
    {  # 知识库管理、来源同步、重嵌与检索问答路由
        "capabilities": "get",
        "knowledge-bases": "get post",
        "knowledge-bases/{base_id}": "get patch delete",
        "knowledge-bases/{base_id}/chunks/{chunk_id}": "get",
        "knowledge-bases/{base_id}:search": "post",
        "knowledge-bases/{base_id}:ask": "post",
        "knowledge-bases/{base_id}/sources": "get post",
        "knowledge-bases/{base_id}/sources:preview": "post",
        "sources/{source_id}": "patch delete",
        "sources/{source_id}:sync": "post",
        "knowledge-bases/{base_id}/reembeddings": "get post",
        "knowledge-bases/{base_id}/reembeddings:preview": "post",
        "knowledge-bases/{base_id}/reembeddings/{job_id}": "get",
        "knowledge-bases/{base_id}/reembeddings/{job_id}:cancel": "post",
        "documents": "get post",
        "documents:upload-ticket": "post",
        "documents/{document_id}": "get delete",
        "documents/{document_id}:reparse": "post",
        "chat-sessions": "get post",
        "chat-sessions/{session_id}": "get patch delete",
        "runtime-params": "get",
        "runtime-params/knowledge": "put",
        "runtime-params/knowledge:reset": "post",
    }
)

_ASSISTANT_ROUTES: dict[str, str] = {  # AI 助手能力、工作流建议与运行参数路由
    "capabilities": "get",
    "attachments:parse": "post",
    "workflow-proposals:generate": "post",
    "sessions": "get",
    "sessions/{session_id}": "get delete",
    "runtime-params": "get",
    "runtime-params/assistant": "put",
    "runtime-params/assistant:reset": "post",
}

EXTERNAL_SERVICES: tuple[ExternalServiceSpec, ...] = (  # 同网关跨服务注册表
    ExternalServiceSpec(
        name="opcua",
        group="opcua",
        api_prefix="/api/v1/opcua",
        openapi_path="/api/v1/opcua/openapi.json",
        description=(
            "OPC UA 服务端实例、端口池、启停控制、地址空间节点读写、"
            "上位机凭据/证书、会话与推送参数"
        ),
        routes=_OPCUA_ROUTES,
    ),
    ExternalServiceSpec(
        name="hierarchy",
        group="hierarchy",
        api_prefix="/api/v1/hierarchy",
        openapi_path="/api/v1/hierarchy/openapi.json",
        description="计量层级图能力、项目文档保存、版本历史与恢复",
        routes=_HIERARCHY_ROUTES,
    ),
    ExternalServiceSpec(
        name="knowledge",
        group="knowledge",
        api_prefix="/api/v1/knowledge",
        openapi_path="/api/v1/knowledge/openapi.json",
        description=(
            "知识库管理、文档直传与重解析、平台来源绑定与同步、"
            "整库重嵌、语义检索问答、对话会话与运行参数"
        ),
        routes=_KNOWLEDGE_ROUTES,
    ),
    ExternalServiceSpec(
        name="assistant",
        group="assistant",
        api_prefix="/api/v1/assistant",
        openapi_path="/api/v1/assistant/openapi.json",
        description=(
            "AI 助手能力探测、附件文本解析、建模工作流智能提案、"
            "历史会话只读查看与运行参数"
        ),
        routes=_ASSISTANT_ROUTES,
    ),
)

EXTERNAL_GROUP_DESCRIPTIONS: dict[str, str] = {  # 跨服务分组说明
    spec.group: spec.description for spec in EXTERNAL_SERVICES
}

EXTERNAL_OPERATION_NAMES: dict[tuple[str, str, str], str] = {  # 跨服务操作短名
    ("opcua", "instances", "get"): "list_instances",
    ("opcua", "instances", "post"): "create_instance",
    ("opcua", "instances/port-pool", "get"): "get_port_pool",
    ("opcua", "instances/{instance_id}", "get"): "get_instance",
    ("opcua", "instances/{instance_id}", "put"): "update_instance",
    ("opcua", "instances/{instance_id}", "delete"): "delete_instance",
    ("opcua", "instances/{instance_id}:start", "post"): "start_instance",
    ("opcua", "instances/{instance_id}:stop", "post"): "stop_instance",
    ("opcua", "instances/{instance_id}:restart", "post"): "restart_instance",
    ("opcua", "instances/{instance_id}/nodes", "get"): "list_nodes",
    ("opcua", "instances/{instance_id}/nodes", "post"): "create_node",
    ("opcua", "instances/{instance_id}/nodes/{node_id}", "get"): "get_node",
    ("opcua", "instances/{instance_id}/nodes/{node_id}", "put"): "update_node",
    ("opcua", "instances/{instance_id}/nodes/{node_id}", "delete"): (
        "delete_node"
    ),
    ("opcua", "instances/{instance_id}/nodes/{node_id}/value", "get"): (
        "read_node_value"
    ),
    ("opcua", "instances/{instance_id}/nodes/{node_id}:write", "post"): (
        "write_node_value"
    ),
    ("opcua", "instances/{instance_id}/sessions", "get"): "list_sessions",
    ("opcua", "instances/{instance_id}/credentials", "get"): "list_credentials",
    ("opcua", "instances/{instance_id}/credentials", "post"): (
        "create_credential"
    ),
    (
        "opcua",
        "instances/{instance_id}/credentials/{credential_id}",
        "delete",
    ): "delete_credential",
    ("opcua", "instances/{instance_id}/trusted-certificates", "get"): (
        "list_trusted_certificates"
    ),
    ("opcua", "instances/{instance_id}/trusted-certificates", "post"): (
        "add_trusted_certificate"
    ),
    (
        "opcua",
        "instances/{instance_id}/trusted-certificates/{certificate_id}",
        "delete",
    ): "delete_trusted_certificate",
    ("opcua", "runtime-params", "get"): "list_runtime_params",
    ("opcua", "runtime-params/opcua", "put"): "update_runtime_params",
    ("opcua", "runtime-params/opcua:reset", "post"): "reset_runtime_params",
    ("hierarchy", "capabilities", "get"): "get_capabilities",
    ("hierarchy", "projects", "get"): "list_projects",
    ("hierarchy", "projects", "post"): "create_project",
    ("hierarchy", "projects/{project_id}", "get"): "get_project",
    ("hierarchy", "projects/{project_id}", "put"): "save_project",
    ("hierarchy", "projects/{project_id}", "delete"): "delete_project",
    ("hierarchy", "projects/{project_id}/versions", "get"): "list_versions",
    ("hierarchy", "projects/{project_id}:restore", "post"): "restore_project",
    ("knowledge", "capabilities", "get"): "get_capabilities",
    ("knowledge", "knowledge-bases", "get"): "list_bases",
    ("knowledge", "knowledge-bases", "post"): "create_base",
    ("knowledge", "knowledge-bases/{base_id}", "get"): "get_base",
    ("knowledge", "knowledge-bases/{base_id}", "patch"): "update_base",
    ("knowledge", "knowledge-bases/{base_id}", "delete"): "delete_base",
    ("knowledge", "knowledge-bases/{base_id}/chunks/{chunk_id}", "get"): (
        "read_chunk"
    ),
    ("knowledge", "knowledge-bases/{base_id}:search", "post"): "search_base",
    ("knowledge", "knowledge-bases/{base_id}:ask", "post"): "ask_base",
    ("knowledge", "knowledge-bases/{base_id}/sources", "get"): "list_sources",
    ("knowledge", "knowledge-bases/{base_id}/sources", "post"): "add_source",
    ("knowledge", "knowledge-bases/{base_id}/sources:preview", "post"): (
        "preview_source"
    ),
    ("knowledge", "sources/{source_id}", "patch"): "update_source",
    ("knowledge", "sources/{source_id}", "delete"): "detach_source",
    ("knowledge", "sources/{source_id}:sync", "post"): "sync_source",
    ("knowledge", "knowledge-bases/{base_id}/reembeddings", "get"): (
        "list_reembeddings"
    ),
    ("knowledge", "knowledge-bases/{base_id}/reembeddings", "post"): (
        "start_reembedding"
    ),
    ("knowledge", "knowledge-bases/{base_id}/reembeddings:preview", "post"): (
        "preview_reembedding"
    ),
    ("knowledge", "knowledge-bases/{base_id}/reembeddings/{job_id}", "get"): (
        "get_reembedding"
    ),
    (
        "knowledge",
        "knowledge-bases/{base_id}/reembeddings/{job_id}:cancel",
        "post",
    ): "cancel_reembedding",
    ("knowledge", "documents", "get"): "list_documents",
    ("knowledge", "documents", "post"): "register_document",
    ("knowledge", "documents:upload-ticket", "post"): "issue_upload_ticket",
    ("knowledge", "documents/{document_id}", "get"): "get_document",
    ("knowledge", "documents/{document_id}", "delete"): "delete_document",
    ("knowledge", "documents/{document_id}:reparse", "post"): (
        "reparse_document"
    ),
    ("knowledge", "chat-sessions", "get"): "list_chat_sessions",
    ("knowledge", "chat-sessions", "post"): "create_chat_session",
    ("knowledge", "chat-sessions/{session_id}", "get"): "get_chat_session",
    ("knowledge", "chat-sessions/{session_id}", "patch"): "update_chat_session",
    ("knowledge", "chat-sessions/{session_id}", "delete"): (
        "delete_chat_session"
    ),
    ("knowledge", "runtime-params", "get"): "list_runtime_params",
    ("knowledge", "runtime-params/knowledge", "put"): "update_runtime_params",
    ("knowledge", "runtime-params/knowledge:reset", "post"): (
        "reset_runtime_params"
    ),
    ("assistant", "capabilities", "get"): "get_capabilities",
    ("assistant", "attachments:parse", "post"): "parse_attachment",
    ("assistant", "workflow-proposals:generate", "post"): (
        "generate_workflow_proposal"
    ),
    ("assistant", "sessions", "get"): "list_sessions",
    ("assistant", "sessions/{session_id}", "get"): "get_session",
    ("assistant", "sessions/{session_id}", "delete"): "delete_session",
    ("assistant", "runtime-params", "get"): "list_runtime_params",
    ("assistant", "runtime-params/assistant", "put"): "update_runtime_params",
    ("assistant", "runtime-params/assistant:reset", "post"): (
        "reset_runtime_params"
    ),
}

EXTERNAL_OPERATION_SUMMARIES: dict[str, str] = {  # 跨服务中文摘要补充
    "opcua.list_runtime_params": "OPC UA 服务端推送运行参数列表",
    "opcua.update_runtime_params": "修改 OPC UA 服务端推送运行参数",
    "opcua.reset_runtime_params": "恢复 OPC UA 服务端推送运行参数默认值",
    "hierarchy.get_capabilities": "查询计量层级图服务能力",
    "hierarchy.list_projects": "计量层级图项目列表",
    "hierarchy.create_project": "新建计量层级图项目",
    "hierarchy.get_project": "计量层级图项目详情与完整图文档",
    "hierarchy.save_project": "保存计量层级图项目（带乐观版本）",
    "hierarchy.delete_project": "删除计量层级图项目",
    "hierarchy.list_versions": "查询计量层级图项目历史保存版本",
    "hierarchy.restore_project": "恢复计量层级图项目到指定历史版本",
    "knowledge.list_bases": "知识库列表",
    "knowledge.get_base": "知识库详情",
    "knowledge.delete_base": "删除知识库",
    "knowledge.read_chunk": "读取知识库文档块正文窗口",
    "knowledge.list_sources": "知识库平台来源列表",
    "knowledge.add_source": "为知识库绑定平台数据来源",
    "knowledge.list_documents": "知识库文档列表",
    "knowledge.get_document": "知识库文档详情",
    "knowledge.delete_document": "删除知识库文档",
    "knowledge.list_runtime_params": "知识库运行参数列表",
    "knowledge.update_runtime_params": "修改知识库运行参数",
    "knowledge.reset_runtime_params": "恢复知识库运行参数默认值",
    "assistant.list_runtime_params": "AI 助手运行参数列表",
    "assistant.update_runtime_params": "修改 AI 助手运行参数",
    "assistant.reset_runtime_params": "恢复 AI 助手运行参数默认值",
}

EXTERNAL_READ_POST_OPERATIONS: frozenset[str] = frozenset(  # 跨服务只读 POST
    {
        "knowledge.search_base",
        "knowledge.ask_base",
        "knowledge.preview_source",
        "knowledge.preview_reembedding",
        "assistant.parse_attachment",
        "assistant.generate_workflow_proposal",
    }
)

EXTERNAL_ALIASES: dict[str, tuple[str, ...]] = {  # 跨服务检索别名
    "opcua.create_instance": (
        "OPCUA服务端",
        "上位机",
        "发布服务",
        "创建OPCUA实例",
    ),
    "opcua.create_node": ("OPCUA节点", "地址空间", "预测下发节点"),
    "opcua.write_node_value": ("OPCUA写值", "写上位机节点"),
    "opcua.start_instance": ("启动OPCUA", "启停实例"),
    "opcua.list_trusted_certificates": ("信任证书", "上位机证书", "X509证书"),
    "opcua.add_trusted_certificate": ("信任证书", "上位机证书", "X509证书"),
    "hierarchy.create_project": ("层级图", "计量层级图", "计量拓扑"),
    "hierarchy.save_project": ("保存层级图", "编辑层级图"),
    "knowledge.create_base": ("知识库", "建知识库"),
    "knowledge.issue_upload_ticket": ("知识库上传", "上传文档", "知识库文档"),
    "knowledge.register_document": ("知识库上传", "知识库文档", "文档入库"),
    "knowledge.search_base": ("知识库检索", "搜文档", "查知识库"),
    "knowledge.ask_base": ("知识库问答", "问知识库"),
    "knowledge.add_source": ("知识库来源", "同步台账到知识库"),
    "knowledge.sync_source": ("同步知识库", "来源同步"),
    "assistant.generate_workflow_proposal": (
        "智能建模",
        "生成工作流建议",
        "工作流提案",
    ),
}

_OPCUA_OPERATE_OPS = frozenset(  # 需 opcua:operate 权限的写操作
    {
        "opcua.start_instance",
        "opcua.stop_instance",
        "opcua.restart_instance",
        "opcua.write_node_value",
    }
)
_OPCUA_MANAGE_READ_OPS = frozenset(  # 需 opcua:manage 的敏感读操作
    {"opcua.list_credentials", "opcua.list_trusted_certificates"}
)
_KNOWLEDGE_USE_OPS = frozenset(  # 需 knowledge:use 权限的操作
    {
        "knowledge.get_capabilities",
        "knowledge.list_bases",
        "knowledge.get_base",
        "knowledge.read_chunk",
        "knowledge.search_base",
        "knowledge.ask_base",
        "knowledge.list_sources",
        "knowledge.list_documents",
        "knowledge.get_document",
        "knowledge.list_chat_sessions",
        "knowledge.create_chat_session",
        "knowledge.get_chat_session",
        "knowledge.update_chat_session",
        "knowledge.delete_chat_session",
    }
)
_KNOWLEDGE_WRITE_OPS = frozenset(  # 需 knowledge:write 权限的写操作
    {
        "knowledge.issue_upload_ticket",
        "knowledge.register_document",
        "knowledge.delete_document",
        "knowledge.reparse_document",
        "knowledge.sync_source",
    }
)


def _opcua_guard_codes(name: str, *, is_read_only: bool) -> list[str]:
    """返回 OPC UA 操作所需权限码。Args: name, is_read_only。"""
    if name in _OPCUA_OPERATE_OPS:
        return ["opcua:operate"]
    if name in _OPCUA_MANAGE_READ_OPS or not is_read_only:
        return ["opcua:manage"]
    return ["opcua:view"]


def _knowledge_guard_codes(name: str) -> list[str]:
    """返回知识库操作所需权限码。Args: name。"""
    if name in _KNOWLEDGE_USE_OPS:
        return ["knowledge:use"]
    if name in _KNOWLEDGE_WRITE_OPS:
        return ["knowledge:write"]
    return ["knowledge:manage"]


def _assistant_guard_codes(name: str, *, is_read_only: bool) -> list[str]:
    """返回 AI 助手操作所需权限码。Args: name, is_read_only。"""
    _ = is_read_only
    if name == "assistant.generate_workflow_proposal":
        return ["modeling:manage", "modeling:view"]
    if "runtime_params" in name:
        return ["assistant:manage"]
    return ["assistant:use"]


def external_guards_for(
    name: str, *, is_read_only: bool
) -> list[dict[str, object]]:
    """返回跨服务操作在边缘与目标服务对应的权限组说明。

    Args: name, is_read_only。
    """
    service = name.split(".", 1)[0]
    if service == "opcua":
        codes = _opcua_guard_codes(name, is_read_only=is_read_only)
    elif service == "hierarchy":
        codes = ["hierarchy:view" if is_read_only else "hierarchy:manage"]
    elif service == "knowledge":
        codes = _knowledge_guard_codes(name)
    elif service == "assistant":
        codes = _assistant_guard_codes(name, is_read_only=is_read_only)
    else:
        return []
    return [{"codes": codes, "mode": "all"}]


def external_service_for_operation(name: str) -> ExternalServiceSpec | None:
    """按操作名反查所属跨服务规格（即便该服务当前未部署）。Args: name。"""
    group, _, short = name.partition(".")
    for spec in EXTERNAL_SERVICES:
        if spec.group != group:
            continue
        for suffix, methods in spec.routes.items():
            for method in methods.split():
                mapped = EXTERNAL_OPERATION_NAMES.get((group, suffix, method))
                if mapped == short:
                    return spec
    return None


class ExternalSchemaCache:
    """按需经边缘网关拉取并缓存已部署同源服务的 OpenAPI 契约。"""

    def __init__(self) -> None:
        """初始化跨服务契约缓存与并发锁。"""
        self._lock = asyncio.Lock()
        self._schemas: dict[str, Mapping[str, Any]] = {}
        self._expires_at = 0.0
        self._version = 0

    @property
    def version(self) -> int:
        """返回已加载跨服务契约集合的版本序号。"""
        return self._version

    async def load(
        self, client: httpx.AsyncClient
    ) -> dict[str, Mapping[str, Any]]:
        """返回缓存或最新探测到的已部署同源服务 OpenAPI 字典。

        Args: client。
        """
        now = time.monotonic()
        if now < self._expires_at:
            return dict(self._schemas)
        async with self._lock:
            now = time.monotonic()
            if now < self._expires_at:
                return dict(self._schemas)
            results = await asyncio.gather(
                *(self._fetch_one(client, spec) for spec in EXTERNAL_SERVICES),
                return_exceptions=True,
            )
            fresh: dict[str, Mapping[str, Any]] = {}
            for spec, outcome in zip(EXTERNAL_SERVICES, results, strict=True):
                if isinstance(outcome, Mapping):
                    fresh[spec.name] = outcome
            if fresh != self._schemas:
                self._schemas = fresh
                self._version += 1
            ttl = (
                _FULL_TTL_S
                if len(fresh) == len(EXTERNAL_SERVICES)
                else _PARTIAL_TTL_S
            )
            self._expires_at = time.monotonic() + ttl
            return dict(self._schemas)

    async def _fetch_one(
        self, client: httpx.AsyncClient, spec: ExternalServiceSpec
    ) -> Mapping[str, Any] | None:
        """探测并读取单个同源服务的 OpenAPI 文档。Args: client, spec。"""
        try:
            response = await client.get(
                spec.openapi_path, timeout=_PROBE_TIMEOUT_S
            )
        except (httpx.RequestError, TimeoutError):
            return None
        if response.status_code != HTTPStatus.OK:
            return None
        try:
            payload: object = response.json()
        except ValueError:
            return None
        if not isinstance(payload, dict):
            return None
        data = cast(dict[str, Any], payload)
        components = data.get("components")
        if (
            isinstance(data.get("paths"), dict)
            and isinstance(components, dict)
            and isinstance(
                cast(dict[str, Any], components).get("schemas"), dict
            )
        ):
            return data
        return None
