"""提供按指定方言调用重排端点的 HTTP 客户端及错误归一能力。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import httpx

from llmcore.endpoints import RerankEndpoint
from llmcore.errors import ModelRejected, ModelUnavailable, classified_status
from llmcore.rerank.ports import (
    RerankDialect,
    RerankQuery,
    RerankScore,
    RerankShapeUnreadable,
)

RERANK_SOURCE = "remote-rerank"  # 远程重排来源标识

_FIRST_ERROR_STATUS = 400  # 视为请求失败的起始状态码


@dataclass(frozen=True)
class HttpReranker:
    """使用固定端点与方言执行候选文档重排。"""

    client: httpx.AsyncClient
    endpoint: RerankEndpoint
    dialect: RerankDialect
    id: str = RERANK_SOURCE
    is_ready: bool = True

    @property
    def model(self) -> str | None:
        """返回当前重排端点使用的模型名称。"""
        return self.endpoint.model

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """按与查询的相关度重排候选文档并返回得分列表。

        Args: query, documents, top_n。
        """
        rows = tuple(documents)
        if not rows:
            return []
        ask = RerankQuery(
            model=self.endpoint.model,
            query=query,
            documents=rows,
            top_n=min(top_n, len(rows)),
        )
        body = await self._post(self.dialect.body_of(ask))
        try:
            return self.dialect.scores_of(body, len(rows))
        except RerankShapeUnreadable as error:
            raise ModelRejected(f"{error}（方言可能配错了）") from error

    async def _post(self, body: dict[str, Any]) -> object:
        """向重排端点发送请求体并解析 JSON 响应。

        Args: body。
        """
        try:
            answer = await self.client.post(
                _url_of(self.endpoint.base_url, self.dialect.path),
                json=body,
                headers=_headers_of(self.endpoint),
                timeout=self.endpoint.timeout_s,
            )
        except httpx.TimeoutException as error:
            raise ModelUnavailable("重排端点未响应") from error
        except httpx.HTTPError as error:
            raise ModelUnavailable("连不上重排端点") from error
        if answer.status_code >= _FIRST_ERROR_STATUS:
            raise classified_status(answer.status_code)
        try:
            return answer.json()
        except ValueError as error:
            raise ModelRejected("重排端点回的不是 JSON") from error


def _url_of(base_url: str, path: str) -> str:
    """拼接重排端点基础地址与方言相对路径。

    Args: base_url, path。
    """
    return f"{base_url.rstrip('/')}/{path}"


def _headers_of(endpoint: RerankEndpoint) -> dict[str, str]:
    """构建调用重排端点所需的请求头。

    Args: endpoint。
    """
    return {
        "Authorization": f"Bearer {endpoint.api_key.get_secret_value()}",
        "Content-Type": "application/json",
    }
