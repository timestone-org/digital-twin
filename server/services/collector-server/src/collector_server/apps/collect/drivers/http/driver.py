"""提供 HTTP JSON 只读轮询采集驱动（ADR-0057）。"""

import asyncio
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from http.cookiejar import CookieJar, DefaultCookiePolicy

import httpx
from pydantic import JsonValue

from collector_server.apps.collect.drivers.base import (
    BrowseItem,
    BrowseNotSupported,
    BrowsePage,
    DriverCapabilities,
    DriverConnection,
    DriverNotConnected,
    ErrorCategory,
    PointSpec,
    Sample,
    SubscribeResult,
    ValueSink,
    WriteNotSupported,
)
from collector_server.apps.collect.drivers.http.auth import HttpAuthentication
from collector_server.apps.collect.drivers.http.errors import (
    HttpAuthenticationRejected,
    HttpConfigurationInvalid,
    HttpRequestFailed,
    HttpResponseInvalid,
)
from collector_server.apps.collect.drivers.http.mapping import (
    compile_pointer,
    convert_value,
    resolve_compiled_pointer,
)
from collector_server.apps.collect.drivers.http.target import (
    authorize_targets,
    resolve_target,
)
from collector_server.apps.collect.drivers.http.transport import (
    bound_response,
    fetch_json,
)
from collector_server.clock import utc_now_ms
from collectwire import DEFAULT_BROWSE_LIMIT
from collectwire.http import HttpOptions

CAPABILITIES = DriverCapabilities(  # HTTP 驱动能力声明
    is_subscribe_supported=False,
    is_browse_supported=False,
    is_write_supported=False,
    minimum_poll_interval_ms=1000,
    is_empty_source_connection_supported=False,
)


@dataclass(frozen=True)
class _CompiledPoint:
    """封装已通过校验的 HTTP 点位及其预编译路径令牌。"""

    spec: PointSpec
    tokens: tuple[str, ...]


@dataclass(frozen=True)
class _HttpConfig:
    """封装通过校验的 HTTP 选项与认证处理器。"""

    options: HttpOptions
    authentication: HttpAuthentication


@dataclass(frozen=True)
class _ConnectedState:
    """封装已建立的 HTTP 客户端与认证处理器。"""

    client: httpx.AsyncClient
    authentication: HttpAuthentication


class HttpDriver:
    """提供单数据源 HTTP JSON 轮询采集驱动。"""

    def __init__(
        self,
        *,
        connection: DriverConnection,
        transport: httpx.AsyncBaseTransport | None = None,
        clock_ms: Callable[[], int] = utc_now_ms,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """初始化 HTTP 驱动实例与认证配置。

        Args: connection, transport, clock_ms, clock。
        """
        self._connection = connection
        self._config: _HttpConfig | HttpConfigurationInvalid
        try:
            options = HttpOptions.from_options(connection.options)
            authentication = HttpAuthentication(connection, options, clock)
            self._config = _HttpConfig(
                options=options, authentication=authentication
            )
            self._options = options
        except HttpConfigurationInvalid as error:
            self._config = error
            self._options = HttpOptions()
        except ValueError as error:
            config_error = HttpConfigurationInvalid("HTTP 请求配置不合法")
            config_error.__cause__ = error
            self._config = config_error
            self._options = HttpOptions()
        self._transport = transport
        self._clock_ms = clock_ms
        self._connected: _ConnectedState | None = None
        self._points: dict[str, _CompiledPoint] = {}
        self._single_flight = asyncio.Semaphore(1)
        self._last_error: BaseException | None = None
        self._is_revoked = False
        self._requests: set[asyncio.Task[JsonValue]] = set()

    @property
    def capabilities(self) -> DriverCapabilities:
        """返回 HTTP 驱动支持的协议能力。"""
        return CAPABILITIES

    def load_points(self, points: Sequence[PointSpec]) -> int:
        """校验并登记待采集的 HTTP 点位配置。

        Args: points。
        """
        self._require_config()
        accepted: dict[str, _CompiledPoint] = {}
        for point in points:
            try:
                tokens = compile_pointer(point.address)
            except ValueError:
                continue
            accepted[point.point_code] = _CompiledPoint(point, tokens)
        self._points = accepted
        return len(accepted)

    async def connect(self) -> None:
        """校验目标授权并建立 HTTP 采集会话。"""
        self._check_revocation()
        config = self._require_config()
        authorize_targets(self._connection, config.options)
        await self.disconnect()
        client = httpx.AsyncClient(
            timeout=config.options.timeout_s,
            transport=self._transport,
            follow_redirects=False,
            trust_env=False,
            cookies=CookieJar(
                policy=DefaultCookiePolicy(netscape=False, rfc2965=False)
            ),
            headers={
                "Accept": "application/json",
                "Accept-Encoding": "identity",
            },
            limits=httpx.Limits(max_connections=1, max_keepalive_connections=0),
            event_hooks={"response": [bound_response]},
        )
        self._connected = _ConnectedState(
            client=client, authentication=config.authentication
        )
        self._last_error = None

    async def disconnect(self) -> None:
        """关闭 HTTP 会话并清除认证状态。"""
        connected, self._connected = self._connected, None
        if isinstance(self._config, _HttpConfig):
            self._config.authentication.clear()
        if connected is not None:
            await connected.client.aclose()

    def revoke(self) -> None:
        """作废当前采集租约并取消在途请求。"""
        self._is_revoked = True
        if isinstance(self._config, _HttpConfig):
            self._config.authentication.clear()
        for task in self._requests:
            task.cancel()

    async def healthcheck(self) -> None:
        """检查当前 HTTP 会话健康状态。"""
        self._connected_state()
        if self._last_error is not None:
            raise self._last_error

    async def read_many(self, point_codes: Sequence[str]) -> list[Sample]:
        """读取一批点位并按输入顺序返回采样结果。

        Args: point_codes。
        """
        if not point_codes:
            await self._read_document()
            self._last_error = None
            return []
        selected = {
            code: self._points[code]
            for code in point_codes
            if code in self._points
        }
        if not selected:
            return [(None, self._clock_ms(), "bad") for _ in point_codes]
        if (
            self._last_error is not None
            and self.classify_error(self._last_error) != "transient"
        ):
            return [(None, self._clock_ms(), "bad") for _ in point_codes]
        try:
            document = await self._read_document()
            self._last_error = None
        except (
            HttpRequestFailed,
            HttpResponseInvalid,
            HttpAuthenticationRejected,
            HttpConfigurationInvalid,
        ) as error:
            self._last_error = error
            now = self._clock_ms()
            return [(None, now, "bad") for _ in point_codes]
        now = self._clock_ms()
        return [
            self._sample(document, selected.get(code), now)
            for code in point_codes
        ]

    async def _read_document(self) -> JsonValue:
        """执行受租约控制的单次 JSON 文档读取。"""
        self._check_revocation()
        task = asyncio.create_task(self._request_document())
        self._requests.add(task)
        try:
            return await task
        except asyncio.CancelledError:
            current = asyncio.current_task()
            if self._is_revoked and (
                current is None or not current.cancelling()
            ):
                raise DriverNotConnected("采集租约已经失效") from None
            raise
        finally:
            self._requests.discard(task)

    async def _request_document(self) -> JsonValue:
        """在总超时预算内串行请求 JSON 文档。"""
        try:
            async with asyncio.timeout(self._options.timeout_s):
                async with self._single_flight:
                    return await self._limited_read()
        except TimeoutError as error:
            raise HttpRequestFailed("HTTP 请求超过总超时预算") from error

    async def _limited_read(self) -> JsonValue:
        """在请求限流下发送 HTTP 请求并解析响应。"""
        limiter = self._connection.request_limiter
        if limiter is not None:
            await limiter.acquire()
        try:
            connected = self._connected_state()
            headers = self._options.headers()
            headers.update(
                await connected.authentication.headers(connected.client)
            )
            self._check_revocation()
            target = await resolve_target(self._connection.endpoint)
            self._check_revocation()
            request = connected.client.build_request(
                self._options.method,
                target.url.copy_merge_params(self._options.query()),
                headers=headers,
                content=self._options.body_json,
            )
            if self._options.body_json is not None:
                request.headers["Content-Type"] = "application/json"
            return await fetch_json(
                connected.client,
                target,
                max_bytes=self._options.max_response_bytes,
                request=request,
                auth=connected.authentication.challenge_auth(),
            )
        finally:
            if limiter is not None:
                limiter.release()

    def _require_config(self) -> _HttpConfig:
        """返回已通过校验的 HTTP 配置与认证对象，非法时抛出配置异常。"""
        if isinstance(self._config, HttpConfigurationInvalid):
            raise self._config
        return self._config

    def _connected_state(self) -> _ConnectedState:
        """返回已连接且未被作废的 HTTP 客户端与认证状态。"""
        self._check_revocation()
        if self._connected is None or self._connected.client.is_closed:
            raise DriverNotConnected("HTTP 会话尚未连接")
        return self._connected

    def _check_revocation(self) -> None:
        """校验当前采集租约是否已被作废。"""
        if self._is_revoked:
            raise DriverNotConnected("采集租约已经失效")

    @staticmethod
    def _sample(
        document: JsonValue, point: _CompiledPoint | None, now: int
    ) -> Sample:
        """从 JSON 文档提取单个点位采样结果。

        Args: document, point, now。
        """
        if point is None:
            return None, now, "bad"
        try:
            value = convert_value(
                resolve_compiled_pointer(document, point.tokens),
                point.spec.data_type,
            )
        except (ValueError, OverflowError):
            return None, now, "bad"
        return value, now, "good"

    async def subscribe(
        self, points: Sequence[PointSpec], on_value: ValueSink
    ) -> SubscribeResult:
        """声明 HTTP 驱动不支持点位订阅。

        Args: points, on_value。
        """
        del points, on_value
        raise BrowseNotSupported("HTTP 采集使用轮询")

    async def unsubscribe(self, point_codes: Sequence[str]) -> int:
        """退订指定点位并返回零。

        Args: point_codes。
        """
        del point_codes
        return 0

    async def write(self, point_code: str, value: object) -> None:
        """声明 HTTP 驱动不支持写值下发。

        Args: point_code, value。
        """
        del point_code, value
        raise WriteNotSupported("HTTP 采集驱动只读")

    async def browse(self, parent: str | None) -> list[BrowseItem]:
        """声明 HTTP 驱动不支持地址空间浏览。

        Args: parent。
        """
        del parent
        raise BrowseNotSupported("HTTP 请通过样例 JSON 配置点位路径")

    async def browse_page(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """声明 HTTP 驱动不支持分页浏览地址空间。

        Args: parent, limit, continuation_token。
        """
        del parent, limit, continuation_token
        raise BrowseNotSupported("本协议没有地址空间")

    async def release_browse(self, continuation_token: str) -> None:
        """释放浏览游标的无操作占位方法。

        Args: continuation_token。
        """
        del continuation_token

    def classify_error(self, error: BaseException) -> ErrorCategory:
        """将 HTTP 驱动异常归类为错误类别。

        Args: error。
        """
        if isinstance(error, HttpAuthenticationRejected):
            return "auth"
        if isinstance(
            error, (HttpConfigurationInvalid, HttpResponseInvalid, ValueError)
        ):
            return "config"
        return "transient"
