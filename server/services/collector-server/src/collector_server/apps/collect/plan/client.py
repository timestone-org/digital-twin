"""提供从平台内部接口拉取全量采集计划的客户端。"""

import asyncio

import httpx
from pydantic import BaseModel, ConfigDict, Field, StrictInt, ValidationError

from collector_server.apps.collect.errors import PlanUnavailable
from collectwire import CollectPlan
from lib.logging import get_logger

_logger = get_logger("collect.plan.client")

PLAN_PATH = "/internal/v1/platform/collect-plan"  # 采集计划内部接口路径


class _PlanEnvelope(BaseModel):
    """校验采集计划响应信封结构。"""

    model_config = ConfigDict(extra="ignore")

    code: StrictInt = Field(ge=0, le=0)
    data: CollectPlan


class PlanClient:
    """从平台内部接口拉取采集计划的客户端。"""

    def __init__(
        self, *, base_url: str, service_key: str, timeout_s: float
    ) -> None:
        """初始化采集计划客户端配置。

        Args: base_url, service_key, timeout_s。
        """
        self._base_url = base_url.rstrip("/")
        self._service_key = service_key
        self._timeout_s = timeout_s
        self._transport: httpx.AsyncBaseTransport | None = None

    async def fetch(self) -> CollectPlan:
        """拉取一次全量采集计划，失败时抛出计划不可用异常。"""
        try:
            async with (
                asyncio.timeout(self._timeout_s),
                self._client() as client,
            ):
                response = await client.get(
                    PLAN_PATH, headers={"X-Service-Key": self._service_key}
                )
                response.raise_for_status()
                envelope = _PlanEnvelope.model_validate(response.json())
        except (
            TimeoutError,
            httpx.HTTPError,
            ValidationError,
            ValueError,
        ) as error:
            _logger.error(
                "plan_fetch_failed",
                "拉采集计划失败",
                error_type=type(error).__name__,
            )
            raise PlanUnavailable("拉不到采集计划") from error
        return envelope.data

    def _client(self) -> httpx.AsyncClient:
        """创建用于请求采集计划的异步客户端。"""
        return httpx.AsyncClient(
            base_url=self._base_url,
            timeout=self._timeout_s,
            transport=self._transport,
        )
