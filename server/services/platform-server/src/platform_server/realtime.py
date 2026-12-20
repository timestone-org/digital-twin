"""实时推送中心内部端点客户端，提供主题登记、授权管理与推送能力。"""

from typing import Any, Protocol

import httpx
from pydantic import BaseModel, ValidationError

from lib.logging import current_traceparent, get_logger

_logger = get_logger("platform.realtime")

TOPICS_PATH = "/internal/v1/realtime/topics"  # 主题管理内部接口路径
PUBLISH_PATH = "/internal/v1/realtime/publish"  # 消息推送内部接口路径
GRANTS_PATH = "/internal/v1/realtime/public-grants"  # 匿名授权内部接口路径


class FramePublisher(Protocol):
    """实时帧推送协议。"""

    async def publish(
        self,
        *,
        topic: str,
        items: list[dict[str, Any]],
        traceparent: str | None = None,
    ) -> bool:
        """推送一批主题数据。Args: topic, items, traceparent。"""
        ...


class TopicRegistrar(Protocol):
    """主题登记与对账协议。"""

    async def declare(
        self, *, topic: str, required_code: str, publisher: str
    ) -> bool:
        """登记主题及订阅所需权限码。Args: topic, required_code, publisher。"""
        ...

    async def topics(self, publisher: str) -> list[str] | None:
        """列出推送方已登记的主题。Args: publisher。"""
        ...

    async def revoke(self, topic: str) -> bool:
        """注销指定主题。Args: topic。"""
        ...


class PublicGrantRegistrar(Protocol):
    """公开票据匿名授权管理协议。"""

    async def declare_grant(
        self, *, ticket_hash: str, topic: str, publisher: str
    ) -> bool:
        """登记匿名订阅授权。Args: ticket_hash, topic, publisher。"""
        ...

    async def grants(self, publisher: str) -> list[str] | None:
        """列出推送方已登记的匿名授权指纹。Args: publisher。"""
        ...

    async def revoke_grant(self, ticket_hash: str) -> bool:
        """注销指定票据的匿名授权。Args: ticket_hash。"""
        ...


class RealtimeClient:
    """实时推送中心内部端点客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化实时推送客户端。Args: base_url, service_key, timeout_s。"""
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    async def declare(
        self, *, topic: str, required_code: str, publisher: str
    ) -> bool:
        """登记主题及订阅所需权限码。Args: topic, required_code, publisher。"""
        return await self._post(
            TOPICS_PATH,
            {
                "topic": topic,
                "required_code": required_code,
                "publisher": publisher,
            },
            action="declare",
        )

    async def topics(self, publisher: str) -> list[str] | None:
        """列出推送方已登记的主题清单。Args: publisher。"""
        try:
            client = self._client()
            response = await client.get(
                TOPICS_PATH,
                params={"publisher": publisher},
                headers=self._headers(),
            )
            response.raise_for_status()
            envelope = _TopicsEnvelope.model_validate(response.json())
            return list(envelope.data.topics)
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            _logger.warning(
                "topic_list_failed",
                "取主题清单失败，本轮对账跳过",
                error_type=type(error).__name__,
            )
            return None

    async def revoke(self, topic: str) -> bool:
        """注销指定主题。Args: topic。"""
        try:
            client = self._client()
            response = await client.delete(
                f"{TOPICS_PATH}/{topic}", headers=self._headers()
            )
            response.raise_for_status()
        except httpx.HTTPError as error:
            _logger.error(
                "topic_revoke_failed",
                "注销主题失败，留下了一个空主题",
                topic=topic,
                error_type=type(error).__name__,
            )
            return False
        return True

    async def declare_grant(
        self, *, ticket_hash: str, topic: str, publisher: str
    ) -> bool:
        """登记公开票据对主题的匿名订阅授权。

        Args: ticket_hash, topic, publisher。
        """
        return await self._post(
            GRANTS_PATH,
            {
                "ticket_hash": ticket_hash,
                "topic": topic,
                "publisher": publisher,
            },
            action="declare_grant",
        )

    async def grants(self, publisher: str) -> list[str] | None:
        """列出推送方已登记的匿名授权指纹清单。Args: publisher。"""
        try:
            client = self._client()
            response = await client.get(
                GRANTS_PATH,
                params={"publisher": publisher},
                headers=self._headers(),
            )
            response.raise_for_status()
            envelope = _GrantsEnvelope.model_validate(response.json())
            return list(envelope.data.ticket_hashes)
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            _logger.warning(
                "grant_list_failed",
                "取匿名授权清单失败，本轮对账跳过",
                error_type=type(error).__name__,
            )
            return None

    async def revoke_grant(self, ticket_hash: str) -> bool:
        """注销公开票据的匿名订阅授权。Args: ticket_hash。"""
        try:
            client = self._client()
            response = await client.delete(
                f"{GRANTS_PATH}/{ticket_hash}", headers=self._headers()
            )
            response.raise_for_status()
        except httpx.HTTPError as error:
            _logger.error(
                "grant_revoke_failed",
                "注销匿名授权失败，已撤回的公开链接仍能收到实时值",
                error_type=type(error).__name__,
            )
            return False
        return True

    async def publish(
        self,
        *,
        topic: str,
        items: list[dict[str, Any]],
        traceparent: str | None = None,
    ) -> bool:
        """向指定主题推送一批条目。Args: topic, items, traceparent。"""
        return await self._post(
            PUBLISH_PATH,
            {"topic": topic, "items": items},
            action="publish",
            traceparent=traceparent,
        )

    async def _post(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        action: str,
        traceparent: str | None = None,
    ) -> bool:
        """发送内部 POST 请求并在失败时返回假。

        Args: path, payload, action, traceparent。
        """
        try:
            client = self._client()
            response = await client.post(
                path,
                json=payload,
                headers=self._headers(traceparent=traceparent),
            )
            response.raise_for_status()
        except (httpx.HTTPError, ValueError, TypeError) as error:
            _logger.error(
                "realtime_call_failed",
                "调用 realtime-hub 失败",
                action=action,
                error_type=type(error).__name__,
            )
            return False
        return True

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

    def _headers(self, *, traceparent: str | None = None) -> dict[str, str]:
        """构造内部服务调用请求头。Args: traceparent。"""
        return {
            "X-Service-Key": self._service_key,
            "traceparent": traceparent or current_traceparent(),
        }


class _GrantsData(BaseModel):
    """匿名授权清单响应载荷。"""

    ticket_hashes: list[str]


class _GrantsEnvelope(BaseModel):
    """匿名授权清单响应信封。"""

    data: _GrantsData


class _TopicsData(BaseModel):
    """主题清单响应载荷。"""

    topics: list[str]


class _TopicsEnvelope(BaseModel):
    """主题清单响应信封。"""

    data: _TopicsData
