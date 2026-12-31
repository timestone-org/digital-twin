"""命令总线消费端：接收并执行来自平台服务的设备命令并回传结果。"""

import asyncio
import contextlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, Self
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    model_validator,
)

from collector_server.apps.collect.drivers.base import (
    BrowseItem,
    BrowsePageTooLarge,
    Driver,
    Sample,
)
from collector_server.apps.collect.drivers.opcua.discovery import (
    CertificateDiscoveryFailed,
    discover_certificate,
)
from collector_server.apps.collect.drivers.opcua.pki import (
    CertificateChanged,
    ExternalCertificate,
    issue_client_certificate,
    read_client_certificate,
)
from collector_server.apps.collect.errors import (
    CollectError,
    MissingPointCode,
    SourceOffline,
    UnknownAction,
)
from collector_server.apps.collect.runtime.session import SourceSession
from collector_server.apps.collect.services.subtree import (
    SubtreeResult,
    walk_subtree,
)
from collector_server.clock import Clock, utc_now_ms
from collector_server.commands import CommandTransport
from collectwire import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_READ,
    ACTION_WRITE,
    DEFAULT_BROWSE_LIMIT,
    MAX_BROWSE_LIMIT,
    MAX_BROWSE_TOKEN_LENGTH,
    REASON_BROWSE_CONTINUATION_INVALID,
    REASON_BROWSE_PAGE_TOO_LARGE,
    REASON_DRIVER_FAILED,
    REASON_DRIVER_NOT_CONNECTED,
    REASON_POINT_NOT_LOADED,
    REASON_UNKNOWN_ACTION,
    REASON_WRITE_OUTCOME_UNKNOWN,
    REASON_WRITE_REJECTED,
    STATUS_ERROR,
    STATUS_OK,
)
from collectwire.commands import (
    ACTION_DISCOVER_CERTIFICATE,
    ACTION_ISSUE_CLIENT_CERTIFICATE,
    ACTION_READ_CLIENT_CERTIFICATE,
)
from collectwire.opcua import CertificateDiscoveryIn, ClientCertificateIssue
from lib.logging import (
    bind_log_context,
    get_logger,
    new_span_id,
    parse_traceparent,
    reset_log_context,
)

_logger = get_logger("collect.bus")

SUPPORTED_ACTIONS = (  # 服务支持的命令动作集合
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_DISCOVER_CERTIFICATE,
    ACTION_READ_CLIENT_CERTIFICATE,
    ACTION_ISSUE_CLIENT_CERTIFICATE,
    ACTION_READ,
    ACTION_WRITE,
)

RETRY_PAUSE_S = 1.0  # 异常后重试等待秒数

_EXPECTED_REASONS = (  # 预期内的业务失败原因
    REASON_BROWSE_CONTINUATION_INVALID,
    REASON_BROWSE_PAGE_TOO_LARGE,
    CertificateDiscoveryFailed.reason,
    CertificateChanged.reason,
    ExternalCertificate.reason,
    REASON_DRIVER_NOT_CONNECTED,
    REASON_POINT_NOT_LOADED,
    REASON_UNKNOWN_ACTION,
    REASON_WRITE_OUTCOME_UNKNOWN,
    REASON_WRITE_REJECTED,
)


class SessionLocator(Protocol):
    """按数据源查询活跃会话及主副本身份的协议。"""

    @property
    def is_leader(self) -> bool:
        """返回本副本当前是否持有主副本租约。"""
        ...

    def session_of(self, source_id: UUID) -> SourceSession | None:
        """返回指定数据源对应的活跃会话对象。

        Args: source_id。
        """
        ...


class CommandRequest(BaseModel):
    """命令总线请求载荷模型。"""

    model_config = ConfigDict(frozen=True, extra="ignore")

    request_id: str = Field(min_length=1)
    action: str
    source_id: UUID | None = None
    certificate_discovery: CertificateDiscoveryIn | None = None
    client_certificate_issue: ClientCertificateIssue | None = None
    should_include_certificate_access: bool = False
    deadline_ms: int
    parent: str | None = None
    limit: int = Field(default=DEFAULT_BROWSE_LIMIT, ge=1, le=MAX_BROWSE_LIMIT)
    continuation_token: str | None = Field(
        default=None, min_length=1, max_length=MAX_BROWSE_TOKEN_LENGTH
    )
    point_codes: tuple[str, ...] = ()
    point_code: str | None = None
    value: Any = None
    traceparent: str | None = None

    @model_validator(mode="after")
    def validate_target(self) -> Self:
        """校验命令动作与目标参数组合是否合法。"""
        if self.action == ACTION_DISCOVER_CERTIFICATE:
            if self.certificate_discovery is None:
                raise ValueError("证书发现缺少 Endpoint")
        elif self.action in (
            ACTION_READ_CLIENT_CERTIFICATE,
            ACTION_ISSUE_CLIENT_CERTIFICATE,
        ):
            if (
                self.source_id is not None
                or self.certificate_discovery is not None
            ):
                raise ValueError("客户端证书操作不接受数据源或端点")
            if (self.action == ACTION_ISSUE_CLIENT_CERTIFICATE) != (
                self.client_certificate_issue is not None
            ):
                raise ValueError("客户端证书操作与签发参数不一致")
        elif self.source_id is None:
            raise ValueError("会话动作缺少数据源")
        return self


@dataclass(frozen=True)
class CommandOptions:
    """命令总线消费者运行参数配置。"""

    block_s: float
    reply_ttl_s: int
    opcua_pki_dir: Path | None = None


class CommandConsumer:
    """持续消费命令总线请求、分派执行并回传应答。"""

    def __init__(
        self,
        *,
        transport: CommandTransport,
        locator: SessionLocator,
        options: CommandOptions,
        clock: Clock = utc_now_ms,
    ) -> None:
        """初始化命令总线消费者。

        Args: transport, locator, options, clock。
        """
        self._transport = transport
        self._locator = locator
        self._block_s = options.block_s
        self._reply_ttl_s = options.reply_ttl_s
        self._opcua_pki_dir = options.opcua_pki_dir
        self._clock = clock
        self._stopped = asyncio.Event()
        self._task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        """启动命令消费后台循环。"""
        self._stopped.clear()
        self._task = asyncio.create_task(self.run())

    async def stop(self) -> None:
        """停止接收新命令并等待当前处理完成。"""
        self._stopped.set()
        task, self._task = self._task, None
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def run(self) -> None:
        """持续消费命令直至收到停止信号。"""
        while not self._stopped.is_set():
            try:
                await self.handle_once()
            except Exception as error:
                _logger.error(
                    "command_bus_tick_failed",
                    "取命令这一拍出错，等一拍再取",
                    error_type=type(error).__name__,
                )
                await self._pause(RETRY_PAUSE_S)

    async def handle_once(self) -> bool:
        """尝试获取并处理单条命令，返回是否处理了请求。"""
        if not self._locator.is_leader:
            await self._pause(self._block_s)
            return False
        envelope = await self._transport.take(block_s=self._block_s)
        if envelope is None:
            return False
        try:
            request = CommandRequest.model_validate(envelope)
        except ValidationError as error:
            _logger.warning(
                "command_malformed",
                "请求形状不合法，已丢弃",
                error_type=type(error).__name__,
            )
            return False
        token = bind_log_context(
            trace_id=parse_traceparent(request.traceparent),
            span_id=new_span_id(),
        )
        try:
            await self._execute(request)
        finally:
            reset_log_context(token)
        return True

    async def _execute(self, request: CommandRequest) -> None:
        """在截止时间内执行命令请求并回传结果。

        Args: request。
        """
        if request.deadline_ms <= self._clock():
            _logger.warning(
                "command_expired",
                "请求已超期，不再执行也不应答",
                action=request.action,
                request_id=request.request_id,
            )
            return
        try:
            remaining_s = (request.deadline_ms - self._clock()) / 1000
            async with asyncio.timeout(remaining_s):
                data = await self._dispatch(request)
        except CollectError as error:
            await self._reply_error(request, error.reason, type(error).__name__)
            return
        except TimeoutError as error:
            reason = (
                REASON_WRITE_OUTCOME_UNKNOWN
                if request.action == ACTION_WRITE
                else REASON_DRIVER_FAILED
            )
            await self._reply_error(request, reason, type(error).__name__)
            return
        except Exception as error:
            await self._reply_error(
                request, REASON_DRIVER_FAILED, type(error).__name__
            )
            return
        try:
            await self._transport.reply(
                request.request_id,
                {
                    "request_id": request.request_id,
                    "status": STATUS_OK,
                    "data": data,
                },
                ttl_s=self._reply_ttl_s,
            )
        except (ValueError, TypeError, UnicodeError) as error:
            await self._reply_error(
                request, REASON_DRIVER_FAILED, type(error).__name__
            )

    async def _certificate(self, request: CommandRequest) -> dict[str, Any]:
        """执行客户端证书读取或签发请求并返回载荷。

        Args: request。
        """
        issue = request.client_certificate_issue
        if (
            request.action == ACTION_ISSUE_CLIENT_CERTIFICATE
            and issue is not None
        ):
            issued = await asyncio.to_thread(
                issue_client_certificate, self._opcua_pki_dir, issue
            )
            return issued.model_dump()
        reply = await asyncio.to_thread(
            read_client_certificate, self._opcua_pki_dir
        )
        if request.should_include_certificate_access:
            return reply.model_dump()
        return {"certificate_der": reply.certificate_der}

    async def _dispatch(self, request: CommandRequest) -> dict[str, Any]:
        """按命令动作分派至对应处理逻辑。

        Args: request。
        """
        if (
            request.action == ACTION_DISCOVER_CERTIFICATE
            and request.certificate_discovery is not None
        ):
            certificate = await discover_certificate(
                request.certificate_discovery
            )
            return certificate.model_dump()
        if request.action in (
            ACTION_READ_CLIENT_CERTIFICATE,
            ACTION_ISSUE_CLIENT_CERTIFICATE,
        ):
            return await self._certificate(request)
        if request.source_id is None:
            raise UnknownAction("请求缺少数据源")
        driver = self._driver_of(request.source_id)
        if request.action == ACTION_BROWSE:
            return await _browse_data(driver, request)
        if request.action == ACTION_BROWSE_SUBTREE:
            return _subtree_payload(
                await walk_subtree(
                    driver.browse_page,
                    request.parent,
                    deadline_ms=request.deadline_ms,
                    clock=self._clock,
                    release=driver.release_browse,
                )
            )
        if request.action == ACTION_READ:
            samples = await driver.read_many(request.point_codes)
            return {
                "samples": [
                    _sample_payload(code, sample)
                    for code, sample in zip(
                        request.point_codes, samples, strict=False
                    )
                    if sample is not None
                ]
            }
        if request.action == ACTION_WRITE:
            await driver.write(_require_point(request), request.value)
            return {}
        raise UnknownAction(f"不认识的动作：{request.action}")

    def _driver_of(self, source_id: UUID) -> Driver:
        """获取指定数据源对应的在线驱动实例。

        Args: source_id。
        """
        session = self._locator.session_of(source_id)
        if session is None or not session.is_online:
            raise SourceOffline("数据源当前没有活着的会话")
        return session.driver

    async def _reply_error(
        self, request: CommandRequest, reason: str, detail: str
    ) -> None:
        """记录失败日志并回传错误应答。

        Args: request, reason, detail。
        """
        emit = _logger.warning if reason in _EXPECTED_REASONS else _logger.error
        emit(
            "command_failed",
            "命令执行失败",
            action=request.action,
            source_id=str(request.source_id),
            reason=reason,
            error_type=detail,
        )
        await self._transport.reply(
            request.request_id,
            {
                "request_id": request.request_id,
                "status": STATUS_ERROR,
                "reason": reason,
                "detail": detail,
            },
            ttl_s=self._reply_ttl_s,
        )

    async def _pause(self, delay_s: float) -> None:
        """等待指定时长或提前响应停止信号。

        Args: delay_s。
        """
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._stopped.wait(), timeout=delay_s)


async def _browse_data(
    driver: Driver, request: CommandRequest
) -> dict[str, Any]:
    """执行单页或兼容模式的目录浏览并返回应答载荷。

    Args: driver, request。
    """
    if not {"limit", "continuation_token"} & request.model_fields_set:
        items = await driver.browse(request.parent)
        if len(items) > DEFAULT_BROWSE_LIMIT:
            raise BrowsePageTooLarge("目录需要分页，请升级浏览客户端后重新浏览")
        return {"items": [_browse_payload(item) for item in items]}
    page = await driver.browse_page(
        request.parent,
        limit=request.limit,
        continuation_token=request.continuation_token,
    )
    return {
        "items": [_browse_payload(item) for item in page.items],
        "continuation_token": page.continuation_token,
        "has_more": page.continuation_token is not None,
    }


def _require_point(request: CommandRequest) -> str:
    """提取写值请求中的点位编码，缺失时抛出异常。

    Args: request。
    """
    if not request.point_code:
        raise MissingPointCode("写值请求缺 point_code")
    return request.point_code


def _browse_payload(item: BrowseItem) -> dict[str, Any]:
    """将单条浏览节点转换为应答字段字典。

    Args: item。
    """
    return {
        "address": item.address,
        "name": item.name,
        "has_children": item.has_children,
        "is_variable": item.is_variable,
        "data_type": item.data_type,
    }


def _subtree_payload(result: SubtreeResult) -> dict[str, Any]:
    """将子树遍历结果转换为应答字段字典。

    Args: result。
    """
    return {
        "items": [
            {"parent": entry.parent, **_browse_payload(entry.item)}
            for entry in result.entries
        ],
        "is_truncated": result.is_truncated,
    }


def _sample_payload(point_code: str, sample: Sample) -> dict[str, Any]:
    """将单条采样读数转换为应答字段字典。

    Args: point_code, sample。
    """
    value, ts_ms, quality = sample
    return {
        "point_code": point_code,
        "value": value,
        "ts_ms": ts_ms,
        "quality": quality,
    }
