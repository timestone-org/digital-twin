"""提供与隔离预览分离的授权只读实时运行态检查服务（DT-14）。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast

from pydantic import JsonValue
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.collect.services.snapshot_source import (
    PointReading,
    SnapshotSource,
)
from platform_server.apps.collect.services.state_source import (
    UNKNOWN,
    SourceRuntime,
    SourceStateSource,
)
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.p2_runtime import (
    LiveRefreshState,
    LiveRuntimeIn,
    LiveRuntimeItemOut,
    LiveRuntimeOut,
    LiveRuntimeSummaryOut,
    LiveSourceStatusOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
)
from platform_server.apps.dataset.services import record_read

_COLLECT_VIEW = "collect:view"  # 采集点位只读权限码
_DATASET_VIEW = "dataset:view"  # 台账只读权限码
_DATASET_KEY_PARTS = 3  # 台账键标准分段数
_STALE_TOLERANCE_MS = 60_000  # 台账聚合陈旧容差毫秒数
_ONLINE_STATE = "online"  # 数据源在线状态字面量
_DISCONNECTED_STATES = frozenset(  # 表示数据源断连或故障的运行态集合
    {"offline", "error", "disconnected", "stopped"}
)


@dataclass(frozen=True)
class _EvalOptions:
    """封装整屏运行态评估所需的权限开关与采样时刻。"""

    can_collect: bool
    can_dataset: bool
    now_ms: int


@dataclass(frozen=True)
class _LiveBatch:
    """保存单次只读实时采样取得的快照与数据源运行态结果。"""

    readings: Mapping[str, PointReading]
    source_states: Mapping[uuid.UUID, SourceRuntime]
    is_snapshot_error: bool


def _parse_source_id(node_key: str) -> uuid.UUID | None:
    """从 `{source_id}:{point_code}` 提取数据源 UUID。Args: node_key。"""
    head, sep, _ = node_key.partition(":")
    if not sep:
        return None
    try:
        return uuid.UUID(head)
    except ValueError:
        return None


def _iso_from_ms(timestamp_ms: int) -> str:
    """将毫秒时间戳格式化为 UTC RFC3339 字符串。Args: timestamp_ms。"""
    return datetime.fromtimestamp(timestamp_ms / 1000.0, tz=UTC).isoformat()


async def _sample_live_batch(
    node_keys: Sequence[str],
    source_ids: Sequence[uuid.UUID],
    snapshots: SnapshotSource,
    states: SourceStateSource,
) -> _LiveBatch:
    """执行一次只读实时快照与数据源在线态采集。

    Args: node_keys, source_ids, snapshots, states。
    """
    if not node_keys:
        return _LiveBatch(
            readings={}, source_states={}, is_snapshot_error=False
        )
    try:
        readings = await snapshots.read(node_keys)
        source_states = await states.read(source_ids)
    except AppError:
        return _LiveBatch(readings={}, source_states={}, is_snapshot_error=True)
    return _LiveBatch(
        readings=readings,
        source_states=source_states,
        is_snapshot_error=False,
    )


def _eval_opcua_item(
    node: DashboardNode,
    binding: DashboardBinding,
    batch: _LiveBatch,
    previous: _LiveBatch | None,
    can_view_collect: bool,
) -> LiveRuntimeItemOut:
    """评估单条实时点位绑定在真实采集通道上的状态与断线恢复情况。

    Args: node, binding, batch, previous, can_view_collect。
    """
    node_key = binding.node_key or ""
    if not can_view_collect:
        return LiveRuntimeItemOut(
            node_id=node.id,
            module_type=node.module_type,
            field_key=binding.field_key,
            source_kind=binding.source_kind,
            source_ref=None,
            data_provenance="live_snapshot",
            is_simulated=False,
            has_first_frame=False,
            refresh_state="permission_denied",
            stale_reason="当前账号缺少 collect:view 权限，已屏蔽实时点位值",
        )
    if batch.is_snapshot_error:
        return LiveRuntimeItemOut(
            node_id=node.id,
            module_type=node.module_type,
            field_key=binding.field_key,
            source_kind=binding.source_kind,
            source_ref=node_key or None,
            data_provenance="live_snapshot",
            is_simulated=False,
            has_first_frame=False,
            refresh_state="error",
            is_disconnected=True,
            stale_reason="实时快照通道暂时不可用",
        )
    source_id = _parse_source_id(node_key)
    runtime = (
        batch.source_states.get(source_id, UNKNOWN)
        if source_id is not None
        else UNKNOWN
    )
    reading = batch.readings.get(node_key)
    has_recovered = _check_recovered(node_key, source_id, batch, previous)
    return _build_opcua_outcome(
        node,
        binding,
        reading,
        runtime,
        has_recovered=has_recovered,
    )


def _check_recovered(
    node_key: str,
    source_id: uuid.UUID | None,
    current: _LiveBatch,
    previous: _LiveBatch | None,
) -> bool:
    """判断复检后点位是否从断线或陈旧恢复为在线最新帧。

    Args: node_key, source_id, current, previous。
    """
    if previous is None or source_id is None:
        return False
    prev_state = previous.source_states.get(source_id, UNKNOWN)
    curr_state = current.source_states.get(source_id, UNKNOWN)
    prev_reading = previous.readings.get(node_key)
    curr_reading = current.readings.get(node_key)
    was_unhealthy = (
        prev_state.state != _ONLINE_STATE
        or prev_reading is None
        or not prev_reading.is_current
    )
    is_healthy = (
        curr_state.state == _ONLINE_STATE
        and curr_reading is not None
        and curr_reading.is_current
    )
    return was_unhealthy and is_healthy


def _build_opcua_outcome(
    node: DashboardNode,
    binding: DashboardBinding,
    reading: PointReading | None,
    runtime: SourceRuntime,
    *,
    has_recovered: bool,
) -> LiveRuntimeItemOut:
    """根据点位快照与数据源运行态组装最终只读条目。

    Args: node, binding, reading, runtime, has_recovered。
    """
    node_key = binding.node_key or ""
    is_online = runtime.state == _ONLINE_STATE
    is_disc = runtime.state in _DISCONNECTED_STATES or not is_online
    if reading is None:
        refresh: LiveRefreshState = "disconnected" if is_disc else "waiting"
        reason = (
            runtime.error_detail or "数据源未在线，尚未收到首帧"
            if is_disc
            else "点位暂无实时快照首帧，等待采集上报"
        )
        return LiveRuntimeItemOut(
            node_id=node.id,
            module_type=node.module_type,
            field_key=binding.field_key,
            source_kind=binding.source_kind,
            source_ref=node_key or None,
            data_provenance="live_snapshot",
            is_simulated=False,
            has_first_frame=False,
            refresh_state=refresh,
            is_stale=is_disc,
            is_disconnected=is_disc,
            stale_reason=reason,
            source_state=runtime.state,
            has_recovered_after_recheck=has_recovered,
        )
    is_fresh = is_online and reading.is_current
    stale_reason = None
    if not is_online:
        stale_reason = (
            runtime.error_detail or "采集数据源未确认在线，当前为最后一次读数"
        )
    elif not reading.is_current:
        stale_reason = "当前采集副本尚未上报，展示上任副本陈旧读数"
    refresh = "fresh" if is_fresh else ("disconnected" if is_disc else "stale")
    return LiveRuntimeItemOut(
        node_id=node.id,
        module_type=node.module_type,
        field_key=binding.field_key,
        source_kind=binding.source_kind,
        source_ref=node_key or None,
        data_provenance="live_snapshot",
        is_simulated=False,
        has_first_frame=True,
        refresh_state=refresh,
        quality=reading.quality,
        sample_ts=_iso_from_ms(reading.timestamp_ms),
        value=cast(JsonValue, reading.value),
        is_stale=not is_fresh,
        is_disconnected=is_disc,
        stale_reason=stale_reason,
        source_state=runtime.state,
        has_recovered_after_recheck=has_recovered,
    )


def _dataset_status_item(
    node: DashboardNode,
    binding: DashboardBinding,
    *,
    source_ref: str | None,
    refresh_state: LiveRefreshState,
    stale_reason: str,
) -> LiveRuntimeItemOut:
    """构造无有效最新值时的台账运行态条目。

    Args: node, binding, source_ref, refresh_state, stale_reason。
    """
    return LiveRuntimeItemOut(
        node_id=node.id,
        module_type=node.module_type,
        field_key=binding.field_key,
        source_kind=binding.source_kind,
        source_ref=source_ref,
        data_provenance="dataset_latest",
        is_simulated=False,
        has_first_frame=False,
        refresh_state=refresh_state,
        stale_reason=stale_reason,
    )


async def _eval_dataset_item(
    session: AsyncSession,
    node: DashboardNode,
    binding: DashboardBinding,
    cache: dict[str, record_read.LatestByCode | None],
    *,
    can_view_dataset: bool,
    now_ms: int,
) -> LiveRuntimeItemOut:
    """评估台账绑定在真实台账读侧的最新值与时效状态。

    Args: session, node, binding, cache, can_view_dataset, now_ms。
    """
    if not can_view_dataset:
        return _dataset_status_item(
            node,
            binding,
            source_ref=None,
            refresh_state="permission_denied",
            stale_reason="当前账号缺少 dataset:view 权限，已屏蔽台账值",
        )
    detail = binding.detail_json or {}
    dataset_key = str(detail.get("dataset_key") or "").strip()
    parts = dataset_key.split(":")
    if (
        len(parts) != _DATASET_KEY_PARTS
        or parts[0] != "ds"
        or not parts[1].strip()
        or not parts[2].strip()
    ):
        return _dataset_status_item(
            node,
            binding,
            source_ref=dataset_key or None,
            refresh_state="error",
            stale_reason="dataset_key 格式无效，须为 ds:{code}:{column}",
        )
    table_code, column_code = parts[1].strip(), parts[2].strip()
    latest = await _load_dataset_latest(session, table_code, cache)
    if latest is None or column_code not in latest.column_keys:
        return _dataset_status_item(
            node,
            binding,
            source_ref=dataset_key,
            refresh_state="waiting",
            stale_reason="台账不存在或尚无对应列最新记录",
        )
    raw_value = latest.values.get(column_code)
    if raw_value is None and latest.computed:
        raw_value = latest.computed.get(column_code)
    if latest.ts is None or raw_value is None:
        return _dataset_status_item(
            node,
            binding,
            source_ref=dataset_key,
            refresh_state="waiting",
            stale_reason="台账尚无最新样本值",
        )
    ts_ms = int(latest.ts.timestamp() * 1000)
    is_stale = latest.collect_mode == "aggregate" and (
        not latest.is_enabled
        or now_ms > ts_ms + latest.collect_interval_ms * 2 + _STALE_TOLERANCE_MS
    )
    return LiveRuntimeItemOut(
        node_id=node.id,
        module_type=node.module_type,
        field_key=binding.field_key,
        source_kind=binding.source_kind,
        source_ref=dataset_key,
        data_provenance="dataset_latest",
        is_simulated=False,
        has_first_frame=True,
        refresh_state="stale" if is_stale else "fresh",
        quality="good",
        sample_ts=latest.ts.astimezone(UTC).isoformat(),
        value=cast(JsonValue, raw_value),
        is_stale=is_stale,
        stale_reason="台账最新记录超过当前周期容差" if is_stale else None,
    )


async def _load_dataset_latest(
    session: AsyncSession,
    table_code: str,
    cache: dict[str, record_read.LatestByCode | None],
) -> record_read.LatestByCode | None:
    """按台账编码缓存读取最新记录，避免重复查库。

    Args: session, table_code, cache。
    """
    if table_code not in cache:
        try:
            cache[table_code] = await record_read.read_latest_by_code(
                session, code=table_code
            )
        except (AppError, SQLAlchemyError):
            cache[table_code] = None
    return cache[table_code]


def _eval_non_live_item(
    node: DashboardNode, binding: DashboardBinding
) -> LiveRuntimeItemOut:
    """构造静态或派生绑定的运行态分类条目。Args: node, binding。"""
    if binding.source_kind == "static":
        return LiveRuntimeItemOut(
            node_id=node.id,
            module_type=node.module_type,
            field_key=binding.field_key,
            source_kind=binding.source_kind,
            data_provenance="static",
            is_simulated=False,
            has_first_frame=binding.static_value_json is not None,
            refresh_state="static",
            value=cast(JsonValue, binding.static_value_json),
        )
    return LiveRuntimeItemOut(
        node_id=node.id,
        module_type=node.module_type,
        field_key=binding.field_key,
        source_kind=binding.source_kind,
        data_provenance="computed",
        is_simulated=False,
        has_first_frame=True,
        refresh_state="computed",
    )


def _summarize(items: Sequence[LiveRuntimeItemOut]) -> LiveRuntimeSummaryOut:
    """按刷新状态汇总运行态检查计数。Args: items。"""
    counts: dict[str, int] = {
        "fresh": 0,
        "stale": 0,
        "disconnected": 0,
        "waiting": 0,
        "error": 0,
        "static": 0,
        "computed": 0,
        "unbound": 0,
        "permission_denied": 0,
    }
    for item in items:
        counts[item.refresh_state] = counts.get(item.refresh_state, 0) + 1
    return LiveRuntimeSummaryOut(
        total=len(items),
        fresh=counts["fresh"],
        stale=counts["stale"],
        disconnected=counts["disconnected"],
        waiting=counts["waiting"],
        error=counts["error"],
        static=counts["static"],
        computed=counts["computed"],
        unbound=counts["unbound"],
        permission_denied=counts["permission_denied"],
    )


def _present_sources(
    source_ids: Sequence[uuid.UUID],
    source_states: Mapping[uuid.UUID, SourceRuntime],
    can_view_collect: bool,
) -> list[LiveSourceStatusOut]:
    """生成关联采集数据源的运行态列表。

    Args: source_ids, source_states, can_view_collect。
    """
    if not can_view_collect:
        return []
    items: list[LiveSourceStatusOut] = []
    for source_id in source_ids:
        runtime = source_states.get(source_id, UNKNOWN)
        is_online = runtime.state == _ONLINE_STATE
        items.append(
            LiveSourceStatusOut(
                source_id=source_id,
                state=runtime.state,
                is_online=is_online,
                is_disconnected=not is_online,
                point_count=runtime.point_count,
                leader_instance=runtime.leader_instance,
                error_category=runtime.error_category,
                error_detail=runtime.error_detail,
                updated_at=runtime.updated_at,
            )
        )
    return items


async def _load_runtime_state(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    node_ids: Sequence[uuid.UUID] | None,
) -> DashboardState:
    """按需加载整屏或指定节点集合的节点与绑定状态。

    Args: session, dashboard_id, node_ids。
    """
    if not node_ids:
        return await load_state(session, dashboard_id)
    nodes = await node_crud.list_by_dashboard(
        session, dashboard_id, node_ids=node_ids
    )
    bindings = await binding_crud.list_by_nodes(
        session, [node.id for node in nodes]
    )
    return DashboardState(nodes=nodes, bindings=bindings)


async def inspect_live_runtime(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: LiveRuntimeIn,
    snapshots: SnapshotSource,
    states: SourceStateSource,
    permissions: frozenset[str],
) -> LiveRuntimeOut:
    """授权执行只读实时通道检查，严格与隔离模拟预览分离。

    Args: session, dashboard_id, payload, snapshots, states, permissions。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await _load_runtime_state(session, dashboard.id, payload.node_ids)
    target_nodes = state.nodes
    can_collect = _COLLECT_VIEW in permissions
    can_dataset = _DATASET_VIEW in permissions
    opcua_keys, source_ids = _collect_live_keys(target_nodes, state.bindings_of)
    first_batch = (
        await _sample_live_batch(opcua_keys, source_ids, snapshots, states)
        if can_collect
        else _LiveBatch({}, {}, False)
    )
    previous_batch: _LiveBatch | None = None
    active_batch = first_batch
    recheck_done = False
    if payload.recheck_delay_ms > 0 and can_collect and opcua_keys:
        await asyncio.sleep(payload.recheck_delay_ms / 1000.0)
        previous_batch = first_batch
        active_batch = await _sample_live_batch(
            opcua_keys, source_ids, snapshots, states
        )
        recheck_done = True
    checked_at = datetime.now(UTC)
    options = _EvalOptions(
        can_collect=can_collect,
        can_dataset=can_dataset,
        now_ms=int(checked_at.timestamp() * 1000),
    )
    items = await _evaluate_all_items(
        session,
        target_nodes,
        state.bindings_of,
        active_batch,
        previous_batch,
        options,
    )
    return LiveRuntimeOut(
        dashboard_id=dashboard.id,
        base_version=dashboard.row_version,
        checked_at=checked_at,
        has_rechecked=recheck_done,
        summary=_summarize(items),
        sources=_present_sources(
            source_ids, active_batch.source_states, can_collect
        ),
        items=items,
    )


def _collect_live_keys(
    nodes: Sequence[DashboardNode],
    bindings_of: Any,
) -> tuple[list[str], list[uuid.UUID]]:
    """收集目标节点下全部实时点位键与去重数据源标识。

    Args: nodes, bindings_of。
    """
    keys: list[str] = []
    source_ids: list[uuid.UUID] = []
    seen_keys: set[str] = set()
    seen_sources: set[uuid.UUID] = set()
    for node in nodes:
        for binding in cast(Sequence[DashboardBinding], bindings_of(node.id)):
            if binding.source_kind != "opcua" or not binding.node_key:
                continue
            if binding.node_key not in seen_keys:
                seen_keys.add(binding.node_key)
                keys.append(binding.node_key)
            source_id = _parse_source_id(binding.node_key)
            if source_id is not None and source_id not in seen_sources:
                seen_sources.add(source_id)
                source_ids.append(source_id)
    return keys, source_ids


async def _evaluate_all_items(
    session: AsyncSession,
    nodes: Sequence[DashboardNode],
    bindings_of: Any,
    batch: _LiveBatch,
    previous: _LiveBatch | None,
    options: _EvalOptions,
) -> list[LiveRuntimeItemOut]:
    """逐节点逐绑定组装实时运行态评估条目。

    Args: session, nodes, bindings_of, batch, previous, options。
    """
    dataset_cache: dict[str, record_read.LatestByCode | None] = {}
    items: list[LiveRuntimeItemOut] = []
    for node in nodes:
        node_bindings = cast(Sequence[DashboardBinding], bindings_of(node.id))
        if not node_bindings:
            items.append(
                LiveRuntimeItemOut(
                    node_id=node.id,
                    module_type=node.module_type,
                    field_key="",
                    source_kind="unbound",
                    data_provenance="unbound",
                    is_simulated=False,
                    has_first_frame=False,
                    refresh_state="unbound",
                )
            )
            continue
        for binding in node_bindings:
            if binding.source_kind == "opcua":
                items.append(
                    _eval_opcua_item(
                        node, binding, batch, previous, options.can_collect
                    )
                )
            elif binding.source_kind == "dataset":
                items.append(
                    await _eval_dataset_item(
                        session,
                        node,
                        binding,
                        dataset_cache,
                        can_view_dataset=options.can_dataset,
                        now_ms=options.now_ms,
                    )
                )
            else:
                items.append(_eval_non_live_item(node, binding))
    return items
