"""OPC UA 服务内部端点客户端，提供节点解析与批量写值能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from pydantic import BaseModel, ValidationError

from lib.logging import current_traceparent, get_logger

_logger = get_logger("platform.opcua")

RESOLVE_PATH = "/internal/v1/opcua/nodes:resolve"  # 节点解析内部接口路径
WRITE_PATH = "/internal/v1/opcua/nodes:write"  # 节点写值内部接口路径


class OpcuaCallFailed(Exception):
    """调用 OPC UA 内部服务失败异常。"""


@dataclass(frozen=True)
class ResolvedNode:
    """节点解析结果。"""

    id: uuid.UUID
    is_found: bool
    identifier: str | None
    node_id: str | None
    data_type: str | None
    is_writable: bool


@dataclass(frozen=True)
class NodeWrite:
    """单条节点写值请求。"""

    id: uuid.UUID
    value: object


@dataclass(frozen=True)
class WriteResult:
    """单条节点写值结果。"""

    id: uuid.UUID
    is_written: bool
    identifier: str | None
    value: object | None
    error: str | None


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
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化 OPC UA 客户端。Args: base_url, service_key, timeout_s。"""
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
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
        data = await self._post(RESOLVE_PATH, payload, action="resolve")
        receipt = _receipt(_ResolveData, data, action="resolve")
        return [_resolved(item) for item in receipt.items]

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
        data = await self._post(
            WRITE_PATH, payload, action="write", key=idempotency_key
        )
        receipt = _receipt(_WriteData, data, action="write")
        return [_written(item) for item in receipt.items]

    async def _post(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        action: str,
        key: str | None = None,
    ) -> dict[str, Any]:
        """发送内部请求并解析响应数据。Args: path, payload, action, key。"""
        try:
            client = self._client()
            response = await client.post(
                path, json=payload, headers=self._headers(key)
            )
            response.raise_for_status()
            return _envelope_data(response.json())
        except (httpx.HTTPError, ValidationError, ValueError) as error:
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
    model: type[ModelT], data: dict[str, Any], *, action: str
) -> ModelT:
    """将响应数据校验为回执模型。Args: model, data, action。"""
    try:
        return model.model_validate(data)
    except ValidationError as error:
        _logger.error(
            "opcua_call_failed",
            "opcua-server 回执格式不对",
            action=action,
            error_type=type(error).__name__,
        )
        raise OpcuaCallFailed("opcua-server 回执格式不对") from error


def _reason(error: Exception) -> str:
    """将调用异常转换为面向用户的失败原因。Args: error。"""
    if isinstance(error, httpx.HTTPStatusError):
        return f"opcua-server 回了 {error.response.status_code}"
    if isinstance(error, httpx.TimeoutException):
        return "opcua-server 超时未响应"
    return "opcua-server 不可达"


def _envelope_data(body: object) -> dict[str, Any]:
    """从统一响应信封中提取 data 字段。Args: body。"""
    return _Envelope.model_validate(body).data


class _Envelope(BaseModel):
    """统一响应信封模型。"""

    data: dict[str, Any]


class _ResolvedItem(BaseModel):
    """节点解析回执项。"""

    id: uuid.UUID
    is_found: bool
    identifier: str | None = None
    node_id: str | None = None
    data_type: str | None = None
    is_writable: bool = False


class _ResolveData(BaseModel):
    """节点解析回执载荷。"""

    items: list[_ResolvedItem]


class _WriteItem(BaseModel):
    """节点写值回执项。"""

    id: uuid.UUID
    is_written: bool
    identifier: str | None = None
    value: object | None = None
    error: str | None = None


class _WriteData(BaseModel):
    """节点写值回执载荷。"""

    items: list[_WriteItem]


def _resolved(item: _ResolvedItem) -> ResolvedNode:
    """将解析回执项转换为节点定义对象。Args: item。"""
    return ResolvedNode(
        id=item.id,
        is_found=item.is_found,
        identifier=item.identifier,
        node_id=item.node_id,
        data_type=item.data_type,
        is_writable=item.is_writable,
    )


def _written(item: _WriteItem) -> WriteResult:
    """将写值回执项转换为写值结果对象。Args: item。"""
    return WriteResult(
        id=item.id,
        is_written=item.is_written,
        identifier=item.identifier,
        value=item.value,
        error=item.error,
    )
