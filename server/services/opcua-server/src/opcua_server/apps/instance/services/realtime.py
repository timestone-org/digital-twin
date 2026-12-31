"""提供向实时中心登记、注销主题及推送节点值变化的客户端。"""

import uuid

import httpx
from pydantic import BaseModel, ValidationError

from lib.logging import current_traceparent, get_logger

_logger = get_logger("opcua.realtime")

TOPIC_REQUIRED_CODE = "opcua:view"  # 订阅实例主题所需的权限码
TOPIC_PREFIX = "opcua"  # 实例实时主题前缀
PUBLISHER_NAME = "opcua-server"  # 上报给实时中心的发布者名称

TOPICS_PATH = "/internal/v1/realtime/topics"  # 实时主题管理接口路径
PUBLISH_PATH = "/internal/v1/realtime/publish"  # 实时值推送接口路径


def topic_of(instance_id: uuid.UUID) -> str:
    """生成指定实例对应的实时主题名称。Args: instance_id。"""
    return f"{TOPIC_PREFIX}:{instance_id}"


class RealtimeClient:
    """封装实时中心内部接口调用的异步客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化实时客户端连接参数。Args: base_url, service_key, timeout_s。"""
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    async def declare(self, instance_id: uuid.UUID) -> bool:
        """登记指定实例的实时主题。Args: instance_id。"""
        return await self._post(
            TOPICS_PATH,
            {
                "topic": topic_of(instance_id),
                "required_code": TOPIC_REQUIRED_CODE,
                "publisher": PUBLISHER_NAME,
            },
            action="declare",
        )

    async def topics(self) -> list[str]:
        """查询当前服务已登记的全部实时主题。"""
        try:
            client = self._client()
            response = await client.get(
                TOPICS_PATH,
                params={"publisher": PUBLISHER_NAME},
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
            return []

    async def revoke_topic(self, topic: str) -> bool:
        """按主题名称注销实时主题。Args: topic。"""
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

    async def revoke(self, instance_id: uuid.UUID) -> bool:
        """注销指定实例对应的实时主题。Args: instance_id。"""
        return await self.revoke_topic(topic_of(instance_id))

    async def publish(
        self,
        instance_id: uuid.UUID,
        items: list[dict[str, object]],
        *,
        traceparent: str | None = None,
    ) -> bool:
        """向指定实例主题推送一批值变化。

        Args: instance_id, items, traceparent。
        """
        return await self._post(
            PUBLISH_PATH,
            {"topic": topic_of(instance_id), "items": items},
            action="publish",
            traceparent=traceparent,
        )

    async def _post(
        self,
        path: str,
        payload: dict[str, object],
        *,
        action: str,
        traceparent: str | None = None,
    ) -> bool:
        """向实时中心发送 POST 请求并返回是否成功。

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
        except httpx.HTTPError as error:
            _logger.error(
                "realtime_call_failed",
                "调用 realtime-hub 失败",
                action=action,
                error_type=type(error).__name__,
            )
            return False
        return True

    def _client(self) -> httpx.AsyncClient:
        """获取或创建可复用的异步 HTTP 客户端。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http

    async def close(self) -> None:
        """关闭客户端连接并释放资源。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    def _headers(self, *, traceparent: str | None = None) -> dict[str, str]:
        """构建内部调用所需的鉴权与追踪请求头。Args: traceparent。"""
        return {
            "X-Service-Key": self._service_key,
            "traceparent": traceparent or current_traceparent(),
        }


class _TopicsData(BaseModel):
    """承载实时主题列表响应的数据段。"""

    topics: list[str]


class _TopicsEnvelope(BaseModel):
    """解析实时主题列表接口的统一响应信封。"""

    data: _TopicsData
