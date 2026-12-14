"""受保护的 AI 服务客户端，管理请求只转交签名身份。"""

import asyncio
from collections.abc import Mapping

import httpx
from pydantic import SecretStr

from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent
from lib.web import ApiResponse
from llmcore.embedding_wire import EmbeddingRequest, EmbeddingResult, Space

SPACE_PATH = "/internal/v1/ai/point-embeddings"
EMBED_TIMEOUT_S = 10.0
MANAGEMENT_TIMEOUT_S = 18.0


class AiClient:
    """每个运行角色复用一个连接池。"""

    def __init__(
        self,
        url: str,
        key: SecretStr,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._key = key
        self._http = httpx.AsyncClient(
            base_url=url,
            timeout=MANAGEMENT_TIMEOUT_S,
            transport=transport,
            trust_env=False,
        )

    async def close(self) -> None:
        await self._http.aclose()

    async def forward(
        self, method: str, path: str, headers: Mapping[str, str], body: bytes
    ) -> httpx.Response:
        """按已匹配的管理路由转发一次。Args: method, path, headers, body。"""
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
        """只获取点位嵌入空间签名。"""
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
        """校验返回批次、空间与维数。Args: batch。"""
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
        return {
            "X-Service-Key": self._key.get_secret_value(),
            "traceparent": current_traceparent(),
        }
