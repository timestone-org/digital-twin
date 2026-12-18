"""要往现场跑一趟的四件事：连通性测试、浏览一层、一次收齐一棵子树、下发写值。

⚠ 四件都由 collector 执行，platform 只发命令（ADR-0001 理由三）。每一件都先
把要用的行读出来、放掉只读事务，再去总线上等——事务里禁止外部 IO。
"""

import asyncio
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from collectwire.commands import (
    REASON_HTTP_AUTH_REJECTED,
    REASON_HTTP_CONFIG_INVALID,
    REASON_HTTP_REQUEST_FAILED,
    REASON_HTTP_RESPONSE_INVALID,
)
from collectwire.http import HttpOptions
from lib.errors import AppError
from lib.logging import get_logger
from platform_server.apps.collect.errors import (
    BrowseUnsupported,
    CollectorWriteUnconfirmed,
    WriteUnsupported,
)
from platform_server.apps.collect.models import CollectSource
from platform_server.apps.collect.schemas import (
    BrowseIn,
    BrowseOut,
    ConnectivityOut,
    SubtreeOut,
    WriteOut,
)
from platform_server.apps.collect.services import (
    point_service,
    source_service,
    write_audit,
)
from platform_server.apps.collect.services.audit import AuditActor
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.collect.services.presenters import (
    to_browse_item_out,
    to_subtree_item_out,
)
from platform_server.apps.collect.services.transactions import (
    release_read_transaction,
)
from timeseries import compose_node_key

_logger = get_logger("platform.collect.field")
HTTP_PROBE_RESERVE_S = 1.0


async def test_source(
    session: AsyncSession, *, bus: CommandBus, source_id: uuid.UUID
) -> ConnectivityOut:
    """连通性测试。不可达是一个**结论**，不是异常。

    Args: session, bus, source_id。
    """
    source = await source_service.require_source(session, source_id)
    resolved = source.id
    timeout_s = _http_probe_budget(source, bus)
    await release_read_transaction(session)
    reason = (
        await bus.probe(resolved)
        if timeout_s is None
        else await bus.probe(resolved, timeout_s=timeout_s)
    )
    _logger.info(
        "collect_source_probed",
        "连通性测试完成",
        source_id=str(resolved),
        is_reachable=reason is None,
    )
    return ConnectivityOut(
        source_id=resolved,
        is_reachable=reason is None,
        detail=None if reason is None else _reachability_detail(reason),
    )


def _http_probe_budget(source: CollectSource, bus: CommandBus) -> float | None:
    """为 HTTP 上游请求与命令传输留足预算。Args: source, bus。"""
    if source.protocol != "http":
        return None
    options = HttpOptions.from_options(
        {str(key): str(value) for key, value in source.options_json.items()}
    )
    return max(bus.command_timeout_s, options.timeout_s + HTTP_PROBE_RESERVE_S)


async def browse_source(
    session: AsyncSession,
    *,
    bus: CommandBus,
    source_id: uuid.UUID,
    request: BrowseIn,
) -> BrowseOut:
    """浏览地址空间。协议不支持就明确报错，**不回空列表**。

    Args: session, bus, source_id, request。
    """
    source = await source_service.require_source(session, source_id)
    if source.protocol == "modbus_tcp":
        raise BrowseUnsupported("Modbus TCP 没有可浏览的地址空间")
    if source.protocol == "s7":
        raise BrowseUnsupported("西门子 S7 协议不支持在线浏览地址空间")
    if source.protocol == "http":
        raise BrowseUnsupported(
            "HTTP 点位使用 JSON Pointer，不提供地址空间浏览"
        )
    resolved = source.id
    await release_read_transaction(session)
    outcome = await bus.browse(
        resolved,
        request.parent,
        limit=(
            request.limit
            if {"limit", "continuation_token"} & request.model_fields_set
            else None
        ),
        continuation_token=request.continuation_token,
    )
    return BrowseOut(
        items=[to_browse_item_out(item) for item in outcome.entries],
        continuation_token=outcome.continuation_token,
        has_more=outcome.has_more,
    )


async def browse_subtree(
    session: AsyncSession,
    *,
    bus: CommandBus,
    source_id: uuid.UUID,
    parent: str | None,
) -> SubtreeOut:
    """一次收齐一棵子树，勾上层节点用。

    ⚠ 达到时间或节点预算时标 `is_truncated`，界面必须如实提示。
    Args: session, bus, source_id, parent。
    """
    source = await source_service.require_source(session, source_id)
    if source.protocol == "modbus_tcp":
        raise BrowseUnsupported("Modbus TCP 没有可浏览的地址空间")
    if source.protocol == "s7":
        raise BrowseUnsupported("西门子 S7 协议不支持在线浏览地址空间")
    if source.protocol == "http":
        raise BrowseUnsupported(
            "HTTP 点位使用 JSON Pointer，不提供地址空间浏览"
        )
    resolved = source.id
    await release_read_transaction(session)
    outcome = await bus.browse_subtree(resolved, parent)
    _logger.info(
        "collect_subtree_browsed",
        "子树浏览完成",
        source_id=str(resolved),
        item_count=len(outcome.entries),
        is_truncated=outcome.is_truncated,
    )
    return SubtreeOut(
        items=[to_subtree_item_out(item) for item in outcome.entries],
        is_truncated=outcome.is_truncated,
    )


async def write_point(
    session: AsyncSession,
    *,
    bus: CommandBus,
    point_id: uuid.UUID,
    value: object,
    actor: AuditActor,
) -> WriteOut:
    """向现场下发一个写值。

    ⚠ 这条链路上**没有任何一层重试**：写超时不代表没写成功，重试可能向 PLC
    下发两次。调用方要重试就必须带同一个幂等键，由幂等层挡住
    （runtime-resilience §2 与 api-contract §7）。
    Args: session, bus, point_id, value, actor。
    """
    point = await point_service.require_point(session, point_id)
    source = await source_service.require_source(session, point.source_id)
    if source.protocol == "modbus_tcp":
        raise WriteUnsupported("Modbus TCP 采集驱动只读")
    if source.protocol == "s7":
        # 本期西门子 S7 保持只读；未来开启受控写值时移除此拦截即可复用
        # 下方既有的幂等键、write_audit 追加审计与命令总线写值链路。
        raise WriteUnsupported("西门子 S7 采集驱动当前仅支持只读")
    if source.protocol == "http":
        raise WriteUnsupported("HTTP 采集驱动只读")
    source_id, code = point.source_id, point.code
    await release_read_transaction(session)
    intent = await write_audit.begin(session, actor, point_id, source_id)
    await _send_write(session, bus, intent, code, value)
    node_key = compose_node_key(source_id, code)
    # ⚠ 只记「谁写了哪个点位」（谁 = 写上下文绑进日志的 user_id），不记值：
    # 写值载荷可能是配方参数一类的敏感数据，请求体禁入日志（observability §3）
    _logger.info("collect_point_written", "写值已下发", point_id=str(point_id))
    return WriteOut(point_id=point_id, node_key=node_key, is_written=True)


async def _send_write(
    session: AsyncSession,
    bus: CommandBus,
    intent: write_audit.WriteIntent,
    code: str,
    value: object,
) -> None:
    """沿用设备回执结论，审计结算失败时保留保护窗口。

    Args: session, bus, intent, code, value。
    """
    try:
        await bus.write(intent.source_id, code, value)
    except asyncio.CancelledError:
        _logger.warning(
            "collect_write_audit_cancelled",
            "写请求中断，已保留未结算意图",
            intent_id=str(intent.id),
        )
        raise
    except Exception as error:
        await _settle_write_error(session, intent, error)
        raise
    if not await write_audit.settle(session, intent, "write_confirmed"):
        raise _unconfirmed_settlement()


async def _settle_write_error(
    session: AsyncSession, intent: write_audit.WriteIntent, error: Exception
) -> None:
    """按现有明确拒绝标志区分结算。Args: session, intent, error。"""
    kind: write_audit.Settlement = "write_unconfirmed"
    outcome_code = None
    if isinstance(error, AppError):
        outcome_code = error.code
        if error.is_execution_rejected:
            kind = "write_rejected"
    if not await write_audit.settle(
        session, intent, kind, outcome_code=outcome_code
    ):
        raise _unconfirmed_settlement() from error


def _unconfirmed_settlement() -> CollectorWriteUnconfirmed:
    return CollectorWriteUnconfirmed("写值结算未确认，请先核对现场值")


def _reachability_detail(reason: str) -> str:
    """把采集侧的 `reason` 翻成一句用户看得懂的话。

    Args: reason。
    """
    known = {
        "source_offline": "采集侧还没连上这个数据源",
        "unknown_protocol": "采集侧没有这个协议的驱动",
        "driver_failed": "驱动连接现场时失败",
        "collector_unreachable": "采集侧没有答复，请先确认采集进程在运行",
        REASON_HTTP_AUTH_REJECTED: (
            "HTTP 接口认证或权限被拒绝，请检查凭据和上游账号权限"
        ),
        REASON_HTTP_CONFIG_INVALID: (
            "HTTP 接口配置或请求被拒绝，请检查地址与请求参数"
        ),
        REASON_HTTP_RESPONSE_INVALID: (
            "HTTP 接口返回的数据不是可用的 JSON，或超过响应限制"
        ),
        REASON_HTTP_REQUEST_FAILED: "HTTP 接口请求未完成，请检查网络与超时",
    }
    return known.get(reason, "采集侧无法访问这个数据源")
