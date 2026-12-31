"""提供访问固定 BDM 接口端点的异步只读客户端。"""

import asyncio
from dataclasses import dataclass
from http import HTTPStatus
from types import TracebackType
from typing import Self

import httpx
from pydantic import BaseModel, JsonValue, SecretStr, ValidationError

from lib.errors import AppError
from lib.logging import current_traceparent
from platform_server.apps.modeling.schemas.bdm import BdmEnvelope
from platform_server.settings import Settings

PREFIX = "/api/bdm/training-data"  # BDM 接口统一路径前缀
MAX_RESPONSE_BYTES = 2_000_000  # 单次响应最大字节数


class BdmReadFailed(AppError):
    """BDM 接口访问失败或响应不符合契约时抛出的异常。"""

    code = 51401
    http_status = 503


@dataclass(frozen=True)
class BdmConnection:
    """服务端持有的 BDM 接口连接配置。"""

    base_url: str
    api_key: SecretStr
    timezone: str
    timeout_s: float
    load_timeout_s: float


def configured_connection(settings: Settings) -> BdmConnection | None:
    """根据部署配置构建 BDM 连接对象。Args: settings。"""
    if not settings.bdm_enabled:
        return None
    if settings.bdm_base_url is None or settings.bdm_api_key is None:
        raise BdmReadFailed("BDM 接口未配置，请联系管理员")
    return BdmConnection(
        base_url=settings.bdm_base_url,
        api_key=settings.bdm_api_key,
        timezone=settings.bdm_timezone,
        timeout_s=settings.bdm_timeout_s,
        load_timeout_s=settings.bdm_load_timeout_s,
    )


class BdmClient:
    """提供有界响应与状态校验的 BDM 异步只读客户端。"""

    def __init__(
        self,
        connection: BdmConnection,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        """初始化客户端连接配置与传输层。Args: connection, transport。"""
        self.connection = connection
        self._client = httpx.AsyncClient(
            base_url=connection.base_url,
            headers={
                "X-API-Key": connection.api_key.get_secret_value(),
                "Accept": "application/json",
            },
            timeout=connection.timeout_s,
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )

    async def __aenter__(self) -> Self:
        """进入异步上下文并开启客户端连接。"""
        await self._client.__aenter__()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        """退出异步上下文并关闭客户端连接。

        Args: exc_type, exc, traceback。
        """
        await self._client.__aexit__(exc_type, exc, traceback)

    async def read[Result: BaseModel](
        self,
        path: str,
        model: type[Result],
        *,
        params: dict[str, str | int] | None = None,
        payload: dict[str, JsonValue] | None = None,
    ) -> Result:
        """请求指定路径并校验响应信封与数据模型。

        Args: path, model, params, payload。
        """
        try:
            async with asyncio.timeout(self.connection.timeout_s):
                raw = await self._read_bytes(
                    path, params=params, payload=payload
                )
            envelope = BdmEnvelope.model_validate_json(raw)
            if envelope.code != HTTPStatus.OK or envelope.data is None:
                raise BdmReadFailed("BDM 接口未返回成功结果，请检查数据源状态")
            return model.model_validate(envelope.data)
        except (httpx.HTTPError, TimeoutError):
            raise BdmReadFailed("BDM 接口连接失败或超时，请稍后重试") from None
        except ValidationError:
            raise BdmReadFailed("BDM 接口响应格式不符合取数契约") from None

    async def _read_bytes(
        self,
        path: str,
        *,
        params: dict[str, str | int] | None,
        payload: dict[str, JsonValue] | None,
    ) -> bytes:
        """流式读取接口响应字节并限制总大小。Args: path, params, payload。"""
        chunks = bytearray()
        async with self._client.stream(
            "GET" if payload is None else "POST",
            PREFIX + path,
            params=params,
            json=payload,
            headers={"traceparent": current_traceparent()},
        ) as response:
            _check_status(response)
            async for chunk in response.aiter_bytes():
                if len(chunks) + len(chunk) > MAX_RESPONSE_BYTES:
                    raise BdmReadFailed("BDM 响应超过单页大小上限")
                chunks.extend(chunk)
        return bytes(chunks)


def _check_status(response: httpx.Response) -> None:
    """校验响应 HTTP 状态码与内容类型。Args: response。"""
    if response.status_code in (HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN):
        raise BdmReadFailed("BDM 访问凭据无效，请联系管理员")
    if response.status_code == HTTPStatus.BAD_REQUEST:
        raise BdmReadFailed("BDM 拒绝了取数参数，请核对目录标识与时间范围")
    if response.status_code != HTTPStatus.OK:
        raise BdmReadFailed(f"BDM 接口暂不可用（HTTP {response.status_code}）")
    if (
        "application/json"
        not in response.headers.get("content-type", "").lower()
    ):
        raise BdmReadFailed("BDM 接口返回了非 JSON 内容")
