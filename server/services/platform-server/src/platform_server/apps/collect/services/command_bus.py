"""命令总线的发起端：浏览、连通性测试、寻址串校验、下发写值。

⚠ **平台侧不建任何现场连接**。浏览与写值都由持有会话的 collector 执行，
platform 只发命令、等回值（ADR-0001 理由三）——自己也开一条连接，就是在物理
设备上叠加会话，而工业设备的会话上限往往只有个位数。
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, cast

from pydantic import ValidationError

from collectwire import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_READ,
    ACTION_VALIDATE,
    ACTION_WRITE,
    DEFAULT_BROWSE_LIMIT,
    MAX_BROWSE_TOKEN_LENGTH,
    MAX_SUBTREE_ITEMS,
    REASON_BROWSE_CONTINUATION_INVALID,
    REASON_BROWSE_PAGE_TOO_LARGE,
    REASON_BROWSE_UNSUPPORTED,
    REASON_COLLECTOR_UNREACHABLE,
    REASON_DRIVER_NOT_CONNECTED,
    REASON_MALFORMED_REPLY,
    REASON_MISSING_POINT_CODE,
    REASON_POINT_NOT_LOADED,
    REASON_SOURCE_OFFLINE,
    REASON_UNKNOWN_ACTION,
    REASON_WRITE_REJECTED,
    REASON_WRITE_UNSUPPORTED,
    STATUS_ERROR,
    STATUS_OK,
    TRACEPARENT_KEY,
    DataType,
)
from collectwire.commands import (
    ACTION_DISCOVER_CERTIFICATE,
    ACTION_ISSUE_CLIENT_CERTIFICATE,
    ACTION_READ_CLIENT_CERTIFICATE,
    REASON_CERTIFICATE_CHANGED,
    REASON_CERTIFICATE_EXTERNAL,
)
from collectwire.opcua import (
    CertificateDiscoveryIn,
    CertificateDiscoveryOut,
    ClientCertificateIssue,
    ClientCertificateReply,
)
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.collect.errors import (
    BrowseContinuationInvalid,
    BrowsePageTooLarge,
    BrowseUnsupported,
    ClientCertificateConflict,
    ClientCertificateUnconfirmed,
    CollectorUnreachable,
    CollectorWriteRejected,
    CollectorWriteUnconfirmed,
    CommandFailed,
    SourceOffline,
    WriteUnsupported,
)
from platform_server.apps.collect.protocols import (
    UnknownLiteral,
    as_data_type,
)
from platform_server.apps.collect.services.command_transport import (
    CommandTransport,
)

_logger = get_logger("platform.collect.command")

_MS_PER_S = 1000
REASON_NO_REPLY = "no_reply"


class _CollectorNoReply(CollectorUnreachable):
    """命令已投递，预算内未等到应答。"""


@dataclass(frozen=True)
class BrowseEntry:
    """地址空间里的一项。"""

    address: str
    name: str
    has_children: bool
    is_variable: bool
    # 现场说这个变量是什么类型；`None` = 采集侧没读到，不是「不是数」
    data_type: DataType | None = None


@dataclass(frozen=True)
class BrowseOutcome:
    """一页地址空间及绑定当前会话的续页令牌。"""

    entries: tuple[BrowseEntry, ...]
    continuation_token: str | None

    @property
    def has_more(self) -> bool:
        """当前文件夹是否还有下一页。"""
        return self.continuation_token is not None


@dataclass(frozen=True)
class SubtreeEntry:
    """子树里的一项，外加它挂在谁下面。

    ⚠ `parent` 不能省：调用方要靠它把平铺的结果拼回树。丢了层级，界面就只剩
    一张几千行的清单，用户无从判断这些点位分别属于哪台设备。
    """

    parent: str | None
    entry: BrowseEntry


@dataclass(frozen=True)
class SubtreeOutcome:
    """一次子树遍历的结论。

    ⚠ `is_truncated` 与条目同等重要：采集侧在预算内没走完却不说，界面就会把
    「只收到一半」显示成「这个通道就这么多点位」。
    """

    entries: tuple[SubtreeEntry, ...]
    is_truncated: bool


@dataclass(frozen=True)
class AddressVerdict:
    """一条寻址串在现场的结论。"""

    address: str
    is_valid: bool
    detail: str | None


@dataclass(frozen=True)
class AddressVerification:
    """一批寻址串的结论及未校验原因。"""

    verdicts: tuple[AddressVerdict, ...] = ()
    reason: str | None = None


@dataclass(frozen=True)
class CommandOutcome:
    """一次命令的原始结论。`data` 只在 `is_ok` 时有意义。"""

    is_ok: bool
    data: dict[str, Any]
    reason: str


@dataclass(frozen=True)
class CommandBus:
    """命令总线的业务面。每个方法都有显式预算，且都不重试。"""

    transport: CommandTransport
    browse_timeout_s: float
    command_timeout_s: float
    # 走一棵子树是几百趟设备往返，与浏览一层不能共用一档预算
    subtree_timeout_s: float

    async def browse(
        self,
        source_id: uuid.UUID,
        parent: str | None,
        *,
        limit: int | None = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowseOutcome:
        """浏览一个数据源的一页地址空间。

        Args: source_id, parent, limit, continuation_token。
        """
        outcome = await self._call(
            action=ACTION_BROWSE,
            source_id=source_id,
            timeout_s=self.browse_timeout_s,
            fields=_browse_fields(parent, limit, continuation_token),
        )
        if not outcome.is_ok:
            if limit is None and outcome.reason == REASON_BROWSE_PAGE_TOO_LARGE:
                raise _legacy_browse_error()
            raise _browse_error(outcome.reason)
        items = _items(outcome.data, "items")
        token = _browse_token(outcome.data)
        if limit is None and (len(items) > DEFAULT_BROWSE_LIMIT or token):
            raise _legacy_browse_error()
        if limit is not None and len(items) > limit:
            raise CommandFailed("采集侧未按分页预算返回，请先升级采集进程")
        return BrowseOutcome(
            entries=tuple(_browse_entry(item) for item in items),
            continuation_token=token,
        )

    async def browse_subtree(
        self, source_id: uuid.UUID, parent: str | None
    ) -> SubtreeOutcome:
        """在 2000 个节点与时间预算内遍历子树。

        ⚠ 递归在采集侧做。这一跳看着只是「多一个动作」，但它替掉的是前端逐层
        浏览时打出的**几百个串行请求**——每一个都要过一遍边缘、总线与设备。
        Args: source_id, parent（协议寻址串，None 表示根）。
        """
        outcome = await self._call(
            action=ACTION_BROWSE_SUBTREE,
            source_id=source_id,
            timeout_s=self.subtree_timeout_s,
            fields={"parent": parent},
        )
        if not outcome.is_ok:
            raise _browse_error(outcome.reason)
        items = _items(outcome.data, "items")
        if len(items) > MAX_SUBTREE_ITEMS:
            raise CommandFailed("采集侧未按子树节点预算返回，请先升级采集进程")
        return SubtreeOutcome(
            entries=tuple(_subtree_entry(item) for item in items),
            is_truncated=bool(outcome.data.get("is_truncated", False)),
        )

    async def discover_certificate(
        self, request: CertificateDiscoveryIn
    ) -> CertificateDiscoveryOut:
        """委托采集器读取端点的公开证书。Args: request。"""
        outcome = await self._call(
            action=ACTION_DISCOVER_CERTIFICATE,
            source_id=None,
            timeout_s=self.command_timeout_s,
            fields={"certificate_discovery": request.model_dump()},
        )
        if outcome.reason == REASON_UNKNOWN_ACTION:
            raise CollectorUnreachable("当前采集器版本不支持自动发现证书")
        if not outcome.is_ok:
            raise CommandFailed(
                "没有获取到有效的匿名加密端点证书，请核对 Endpoint"
            )
        try:
            return CertificateDiscoveryOut.model_validate(outcome.data)
        except ValidationError as error:
            raise CommandFailed("采集器返回的证书信息不完整") from error

    async def client_certificate(
        self, issue: ClientCertificateIssue | None = None
    ) -> ClientCertificateReply:
        """由当前租约持有者只读查询或显式签发证书。Args: issue。"""
        outcome = await self._call(
            action=(
                ACTION_READ_CLIENT_CERTIFICATE
                if issue is None
                else ACTION_ISSUE_CLIENT_CERTIFICATE
            ),
            source_id=None,
            timeout_s=self.command_timeout_s,
            fields=(
                {"should_include_certificate_access": True}
                if issue is None
                else {"client_certificate_issue": issue.model_dump(mode="json")}
            ),
        )
        if outcome.reason == REASON_UNKNOWN_ACTION:
            raise CollectorUnreachable(
                "当前采集器版本不支持该证书操作，请先升级采集器"
            )
        if outcome.reason == REASON_CERTIFICATE_CHANGED:
            raise ClientCertificateConflict(
                "客户端证书已变化，请重新读取后再操作"
            )
        if outcome.reason == REASON_CERTIFICATE_EXTERNAL:
            raise ClientCertificateConflict(
                "证书由部署管理员维护，请在挂载目录更换"
            )
        if not outcome.is_ok:
            if issue is not None:
                raise CommandFailed(
                    "无法签发客户端证书，请重新读取并检查采集器证书目录的写入权限"
                )
            raise CommandFailed("无法读取客户端证书，请检查采集器的证书配置")
        try:
            return ClientCertificateReply.model_validate(outcome.data)
        except ValidationError:
            raise CommandFailed("采集器返回的客户端证书信息不完整") from None

    async def probe(
        self, source_id: uuid.UUID, *, timeout_s: float | None = None
    ) -> str | None:
        """连通性测试：能答上话就返回 None，否则给一句不可达的原因。

        ⚠ 不可达不抛异常：测试端点要能把「没有活会话」如实报出来，抛异常会让
        它与「总线坏了」在页面上长得一模一样。
        Args: source_id, timeout_s（不给则沿用命令默认预算）。
        """
        try:
            outcome = await self._call(
                action=ACTION_READ,
                source_id=source_id,
                timeout_s=(
                    self.command_timeout_s if timeout_s is None else timeout_s
                ),
                fields={"point_codes": []},
            )
        except CollectorUnreachable:
            return REASON_COLLECTOR_UNREACHABLE
        return None if outcome.is_ok else outcome.reason

    async def verify_addresses(
        self, source_id: uuid.UUID, addresses: Sequence[str]
    ) -> AddressVerification:
        """让现场校验一批寻址串，并返回未校验的原因。

        ⚠ 采集侧联系不上也走「没结论」这条路，不抛：保存点位不该因为采集进程
        没起来就整个失败，但用户必须看见这条寻址串还没被现场确认过。
        Args: source_id, addresses。
        """
        if not addresses:
            return AddressVerification()
        try:
            outcome = await self._call(
                action=ACTION_VALIDATE,
                source_id=source_id,
                timeout_s=self.command_timeout_s,
                fields={"addresses": list(addresses)},
            )
        except _CollectorNoReply:
            reason = REASON_NO_REPLY
        except CollectorUnreachable:
            reason = REASON_COLLECTOR_UNREACHABLE
        else:
            if outcome.is_ok:
                return AddressVerification(
                    verdicts=tuple(
                        _verdict(item)
                        for item in _items(outcome.data, "results")
                    )
                )
            reason = outcome.reason
        _logger.warning(
            "address_check_unverified",
            "寻址串未能在现场校验，按未校验回报",
            source_id=str(source_id),
            reason=reason,
        )
        return AddressVerification(reason=reason)

    async def write(
        self, source_id: uuid.UUID, point_code: str, value: object
    ) -> None:
        """向现场下发一个写值。

        ⚠ 超时按**不可重试**处理：超时不代表没写成功，盲目重试可能向 PLC 下发
        两次。幂等键是唯一的解（runtime-resilience §2）。
        Args: source_id, point_code, value。
        """
        outcome = await self._call(
            action=ACTION_WRITE,
            source_id=source_id,
            timeout_s=self.command_timeout_s,
            fields={"point_code": point_code, "value": value},
        )
        if not outcome.is_ok:
            raise _write_error(outcome.reason)

    async def _call(
        self,
        *,
        action: str,
        source_id: uuid.UUID | None,
        timeout_s: float,
        fields: dict[str, Any],
    ) -> CommandOutcome:
        """发一条命令并等应答，区分总线不可达和等待超时。

        Args: action, source_id, timeout_s, fields。
        """
        request_id = str(uuid7())
        envelope: dict[str, Any] = {
            "request_id": request_id,
            "action": action,
            # ⚠ 绝对墙钟：超期的请求 leader 直接丢弃不应答，免得白占一次设备往返
            "deadline_ms": _deadline_ms(timeout_s),
            TRACEPARENT_KEY: current_traceparent(),
            **fields,
        }
        if source_id is not None:
            envelope["source_id"] = str(source_id)
        try:
            reply = await self.transport.call(
                envelope, request_id=request_id, timeout_s=timeout_s
            )
        except DependencyUnavailable as error:
            raise _unreachable_error(
                action, "采集侧暂时联系不上，请稍后重试"
            ) from error
        if reply is None:
            _logger.error(
                "command_timed_out",
                "命令没等到应答",
                action=action,
                source_id=str(source_id),
            )
            message = "采集侧没有在预算内答复"
            if action == ACTION_VALIDATE:
                raise _CollectorNoReply(message)
            raise _unreachable_error(action, message)
        return _outcome(reply)


def _unreachable_error(action: str, message: str) -> CollectorUnreachable:
    """区分写结果未知和其它命令无应答。Args: action, message。"""
    if action == ACTION_ISSUE_CLIENT_CERTIFICATE:
        return ClientCertificateUnconfirmed(
            "证书操作结果未确认，请重新读取客户端证书后核对"
        )
    if action == ACTION_WRITE:
        return _unconfirmed_write()
    return CollectorUnreachable(message)


def _unconfirmed_write() -> CollectorWriteUnconfirmed:
    return CollectorWriteUnconfirmed("写值结果未确认，请先核对现场值")


def _deadline_ms(timeout_s: float) -> int:
    return int(utcnow().timestamp() * _MS_PER_S) + int(timeout_s * _MS_PER_S)


def _outcome(reply: dict[str, Any]) -> CommandOutcome:
    """把应答信封收敛成有类型的结论。

    Args: reply。
    """
    status = reply.get("status")
    if status == STATUS_OK:
        raw = reply.get("data")
        # JSON 的边界：isinstance 只能确认它是 dict，键值类型仍要在这里收敛
        data = cast("dict[str, Any]", raw) if isinstance(raw, dict) else {}
        return CommandOutcome(is_ok=True, data=data, reason="")
    reason = reply.get("reason") if status == STATUS_ERROR else None
    return CommandOutcome(
        is_ok=False,
        data={},
        reason=reason if isinstance(reason, str) else REASON_MALFORMED_REPLY,
    )


def _items(data: dict[str, Any], key: str) -> list[dict[str, Any]]:
    """取应答里的一个对象数组；形状不符给空表。

    Args: data, key。
    """
    raw = data.get(key)
    if not isinstance(raw, list):
        return []
    entries = cast("list[object]", raw)
    return [
        cast("dict[str, Any]", item)
        for item in entries
        if isinstance(item, dict)
    ]


def _browse_entry(item: dict[str, Any]) -> BrowseEntry:
    return BrowseEntry(
        address=str(item.get("address", "")),
        name=str(item.get("name", "")),
        has_children=bool(item.get("has_children", False)),
        is_variable=bool(item.get("is_variable", False)),
        data_type=_data_type(item.get("data_type")),
    )


def _browse_token(data: dict[str, Any]) -> str | None:
    """收敛续页令牌，非法载荷不静默伪装成最后一页。Args: data。"""
    token = data.get("continuation_token")
    if token is None:
        return None
    if isinstance(token, str) and 0 < len(token) <= MAX_BROWSE_TOKEN_LENGTH:
        return token
    raise CommandFailed("采集侧返回的浏览续页无效，请刷新文件夹重新浏览")


def _browse_fields(
    parent: str | None, limit: int | None, token: str | None
) -> dict[str, Any]:
    """保留旧调用未声明分页的事实。Args: parent, limit, token。"""
    if limit is None:
        return {"parent": parent}
    return {"parent": parent, "limit": limit, "continuation_token": token}


def _legacy_browse_error() -> BrowsePageTooLarge:
    return BrowsePageTooLarge(
        "当前目录需要分页，请刷新页面或升级浏览客户端后重新浏览"
    )


def _data_type(value: object) -> DataType | None:
    """回包里的值类型；不在闭合集合里的一律当没读到。

    ⚠ 不抛：采集侧翻出一个本侧不认识的字面量时，用户该看到的是一棵没预选
    类型的树，而不是整个浏览 500。

    Args: value。
    """
    if not isinstance(value, str):
        return None
    try:
        return as_data_type(value)
    except UnknownLiteral:
        return None


def _subtree_entry(item: dict[str, Any]) -> SubtreeEntry:
    """把一条子树结果收敛成有类型的项。

    ⚠ `parent` 缺省是 None（挂在根上），不是空串：空串会被当成一个真实存在
    的寻址串，拼树时那一枝就永远接不上。
    Args: item。
    """
    parent = item.get("parent")
    return SubtreeEntry(
        parent=parent if isinstance(parent, str) else None,
        entry=_browse_entry(item),
    )


def _verdict(item: dict[str, Any]) -> AddressVerdict:
    detail = item.get("detail")
    return AddressVerdict(
        address=str(item.get("address", "")),
        is_valid=bool(item.get("is_valid", False)),
        detail=str(detail) if isinstance(detail, str) else None,
    )


def _browse_error(reason: str) -> Exception:
    """把浏览的失败原因翻成本域的错误码。

    Args: reason。
    """
    if reason == REASON_BROWSE_CONTINUATION_INVALID:
        return BrowseContinuationInvalid("浏览续页已失效，请刷新文件夹重新浏览")
    if reason == REASON_BROWSE_PAGE_TOO_LARGE:
        return BrowsePageTooLarge(
            "设备返回的目录超过浏览上限，"
            "请选择较小文件夹、手填 NodeId 或导入点表"
        )
    if reason == REASON_BROWSE_UNSUPPORTED:
        return BrowseUnsupported("这个协议没有可浏览的地址空间")
    if reason == REASON_SOURCE_OFFLINE:
        return SourceOffline("采集侧还没连上这个数据源")
    if reason == REASON_UNKNOWN_ACTION:
        # ⚠ 只在两侧版本对不齐时出现（新平台 + 旧采集）。说清楚是版本问题，
        # 否则现场只看到一句「执行失败」，会照着设备与网络查一整天
        return CommandFailed("采集侧不认识这个动作，请先把采集进程升到同版本")
    return CommandFailed("采集侧执行浏览失败")


def _write_error(reason: str) -> Exception:
    """把写值的失败原因翻成本域的错误码。

    Args: reason。
    """
    if reason == REASON_WRITE_UNSUPPORTED:
        return WriteUnsupported("这个数据源不允许下发写值")
    if reason == REASON_WRITE_REJECTED:
        return WriteUnsupported("设备明确拒绝此写值，请核对点位权限和值类型")
    if reason in (REASON_SOURCE_OFFLINE, REASON_DRIVER_NOT_CONNECTED):
        return SourceOffline("采集侧还没连上这个数据源")
    if reason == REASON_POINT_NOT_LOADED:
        return SourceOffline("采集会话尚未加载这个点位")
    if reason in (REASON_MISSING_POINT_CODE, REASON_UNKNOWN_ACTION):
        return CollectorWriteRejected("采集侧执行写值失败")
    return _unconfirmed_write()
