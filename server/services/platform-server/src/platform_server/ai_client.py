"""AI 服务内部客户端，用于管理转发与点位嵌入调用。"""

import asyncio
from collections.abc import Mapping

import httpx
from pydantic import SecretStr

from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent
from lib.web import ApiResponse
from llmcore.embedding_wire import EmbeddingRequest, EmbeddingResult, Space

SPACE_PATH = "/internal/v1/ai/point-embeddings"  # 点位嵌入内部接口路径
EMBED_TIMEOUT_S = 10.0  # 点位嵌入请求超时秒数
MANAGEMENT_TIMEOUT_S = 18.0  # 管理请求转发超时秒数


class AiClient:
    """AI 服务客户端。"""

    def __init__(
        self,
        url: str,
        key: SecretStr,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        """初始化 AI 服务客户端。Args: url, key, transport。"""
        self._key = key
        self._http = httpx.AsyncClient(
            base_url=url,
            timeout=MANAGEMENT_TIMEOUT_S,
            transport=transport,
            trust_env=False,
        )

    async def close(self) -> None:
        """关闭客户端并释放资源。"""
        await self._http.aclose()

    async def forward(
        self, method: str, path: str, headers: Mapping[str, str], body: bytes
    ) -> httpx.Response:
        """按已匹配的管理路由转发一次请求。

        Args: method, path, headers, body。
        """
        try:
            async with asyncio.timeout(MANAGEMENT_TIMEOUT_S):
                return await self._http.request(
                    method,
                    path,
                    content=body,
                    headers={**headers, "traceparent": current_traceparent()},
                )
        except (httpx.HTTPError, TimeoutError) as exc:
            raise DependencyUnavailable("AI 服务暂不可用") from exc

    async def space(self) -> Space | None:
        """获取点位嵌入空间签名。"""
        result = await self._http.get(
            SPACE_PATH,
            headers=self._internal(),
            timeout=2.0,
        )
        result.raise_for_status()
        reply = ApiResponse[Space].model_validate_json(result.content)
        if reply.code != 0 or "data" not in reply.model_fields_set:
            raise DependencyUnavailable("嵌入空间暂不可用")
        return reply.data

    async def embed(self, batch: EmbeddingRequest) -> list[list[float]]:
        """请求点位文本嵌入向量并校验结果契约。Args: batch。"""
        result = await self._http.post(
            f"{SPACE_PATH}:embed",
            headers=self._internal(),
            json=batch.model_dump(),
            timeout=EMBED_TIMEOUT_S,
        )
        result.raise_for_status()
        reply = ApiResponse[EmbeddingResult].model_validate_json(result.content)
        data = reply.data
        if (
            reply.code != 0
            or data is None
            or data.signature != batch.signature
            or len(data.vectors) != len(batch.texts)
            or len({len(row) for row in data.vectors}) != 1
        ):
            raise DependencyUnavailable("点位嵌入结果与请求不符")
        return data.vectors

    def _internal(self) -> dict[str, str]:
        """构造内部服务调用请求头。"""
        return {
            "X-Service-Key": self._key.get_secret_value(),
            "traceparent": current_traceparent(),
        }
