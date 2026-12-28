"""OPC UA 服务内部端点客户端，提供节点解析与批量写值能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

from lib.logging import current_traceparent, get_logger
from lib.web import SUCCESS_CODE, ApiResponse

_logger = get_logger("platform.opcua")

RESOLVE_PATH = "/internal/v1/opcua/nodes:resolve"  # 节点解析内部接口路径
WRITE_PATH = "/internal/v1/opcua/nodes:write"  # 节点写值内部接口路径


class OpcuaCallFailed(Exception):
    """调用 OPC UA 内部服务失败异常。"""


class ResolvedNode(BaseModel):
    """节点解析结果。"""

    model_config = ConfigDict(frozen=True)

    id: uuid.UUID
    is_found: bool
    identifier: str | None = None
    node_id: str | None = None
    data_type: str | None = None
    is_writable: bool = False


@dataclass(frozen=True)
class NodeWrite:
    """单条节点写值请求。"""

    id: uuid.UUID
    value: object


class WriteResult(BaseModel):
    """单条节点写值结果。"""

    model_config = ConfigDict(frozen=True)

    id: uuid.UUID
    is_written: bool
    identifier: str | None = None
    value: object | None = None
    error: str | None = None


class NodeWriter(Protocol):
    """节点解析与写值协议。"""

    async def resolve(
        self, *, instance_id: uuid.UUID, node_ids: Sequence[uuid.UUID]
    ) -> list[ResolvedNode]:
        """批量解析节点定义。Args: instance_id, node_ids。"""
        ...

    async def write(
        self,
        *,
        instance_id: uuid.UUID,
        items: Sequence[NodeWrite],
        idempotency_key: str | None = None,
    ) -> list[WriteResult]:
        """批量写入节点值。Args: instance_id, items, idempotency_key。"""
        ...


class OpcuaClient:
    """OPC UA 服务内部端点客户端。"""

    def __init__(
        self,
        *,
        base_url: str,
        service_key: str,
        timeout_s: float,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        """初始化 OPC UA 客户端。

        Args: base_url, service_key, timeout_s, transport。
        """
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport = transport
        self._http: httpx.AsyncClient | None = None

    async def resolve(
        self, *, instance_id: uuid.UUID, node_ids: Sequence[uuid.UUID]
    ) -> list[ResolvedNode]:
        """批量解析节点定义并保持返回顺序。Args: instance_id, node_ids。"""
        if not node_ids:
            return []
        payload = {
            "instance_id": str(instance_id),
            "ids": [str(node_id) for node_id in node_ids],
        }
        body = await self._post(RESOLVE_PATH, payload, action="resolve")
        return _receipt(ApiResponse[_ResolveData], body, action="resolve").items

    async def write(
        self,
        *,
        instance_id: uuid.UUID,
        items: Sequence[NodeWrite],
        idempotency_key: str | None = None,
    ) -> list[WriteResult]:
        """批量写入节点值并保持返回顺序。

        Args: instance_id, items, idempotency_key。
        """
        if not items:
            return []
        payload = {
            "instance_id": str(instance_id),
            "items": [
                {"id": str(item.id), "value": item.value} for item in items
            ],
        }
        body = await self._post(
            WRITE_PATH, payload, action="write", key=idempotency_key
        )
        return _receipt(ApiResponse[_WriteData], body, action="write").items

    async def _post(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        action: str,
        key: str | None = None,
    ) -> object:
        """发送内部请求并返回解析后的响应体。

        Args: path, payload, action, key。
        """
        try:
            client = self._client()
            response = await client.post(
                path, json=payload, headers=self._headers(key)
            )
            response.raise_for_status()
            return response.json()
        except (httpx.HTTPError, ValueError) as error:
            _logger.error(
                "opcua_call_failed",
                "调用 opcua-server 失败",
                action=action,
                error_type=type(error).__name__,
            )
            raise OpcuaCallFailed(_reason(error)) from error

    def _client(self) -> httpx.AsyncClient:
        """获取或初始化复用 HTTP 客户端。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http

    async def close(self) -> None:
        """关闭客户端并释放资源。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    def _headers(self, key: str | None) -> dict[str, str]:
        """构造内部服务调用请求头。Args: key。"""
        headers = {
            "X-Service-Key": self._service_key,
            "traceparent": current_traceparent(),
        }
        if key is not None:
            headers["Idempotency-Key"] = key
        return headers


def _receipt[ModelT: BaseModel](
    envelope_type: type[ApiResponse[ModelT]],
    body: object,
    *,
    action: str,
) -> ModelT:
    """按统一响应信封校验并提取非空回执载荷。

    Args: envelope_type, body, action。
    """
    try:
        envelope = envelope_type.model_validate(body)
    except ValidationError as error:
        _logger.error(
            "opcua_call_failed",
            "opcua-server 回执格式不对",
            action=action,
            error_type=type(error).__name__,
        )
        raise OpcuaCallFailed("opcua-server 回执格式不对") from error
    if envelope.code != SUCCESS_CODE or envelope.data is None:
        _logger.error(
            "opcua_call_failed",
            "opcua-server 回执格式不对",
            action=action,
            error_type="InvalidEnvelope",
        )
        raise OpcuaCallFailed("opcua-server 回执格式不对")
    return envelope.data


def _reason(error: Exception) -> str:
    """将调用异常转换为面向用户的失败原因。Args: error。"""
    if isinstance(error, httpx.HTTPStatusError):
        return f"opcua-server 回了 {error.response.status_code}"
    if isinstance(error, httpx.TimeoutException):
        return "opcua-server 超时未响应"
    return "opcua-server 不可达"


class _ResolveData(BaseModel):
    """节点解析回执载荷。"""

    items: list[ResolvedNode]


class _WriteData(BaseModel):
    """节点写值回执载荷。"""

    items: list[WriteResult]
