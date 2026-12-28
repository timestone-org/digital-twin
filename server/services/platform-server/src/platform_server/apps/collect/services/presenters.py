"""将采集配置与运行态模型转换为对外响应及采集计划结构。"""

from __future__ import annotations

from typing import TYPE_CHECKING

from collectwire import PlanPoint, PlanSource
from platform_server.apps.collect.models import CollectPoint, CollectSource
from platform_server.apps.collect.protocols import (
    as_data_type,
    as_protocol,
    as_read_mode,
)
from platform_server.apps.collect.schemas import (
    BrowseItemOut,
    PointOut,
    SourceOut,
    SourceRuntimeOut,
    SubtreeItemOut,
)
from platform_server.apps.collect.services.command_bus import (
    BrowseEntry,
    SubtreeEntry,
)
from platform_server.apps.collect.services.state_source import (
    UNKNOWN,
    SourceRuntime,
)
from timeseries import compose_node_key

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from platform_server.apps.collect.crud import PlanPointRow


def to_source_out(
    source: CollectSource,
    *,
    point_count: int,
    options: Mapping[str, str] | None = None,
) -> SourceOut:
    """将数据源模型转换为对外响应对象。Args: source, point_count, options。"""
    return SourceOut(
        id=source.id,
        name=source.name,
        code=source.code,
        description=source.description,
        protocol=as_protocol(source.protocol),
        endpoint=source.endpoint,
        username=source.username,
        has_credential=source.credential_enc is not None,
        options_json=(
            dict(options) if options is not None else text_options(source)
        ),
        read_mode=as_read_mode(source.read_mode),
        poll_interval_ms=source.poll_interval_ms,
        is_enabled=source.is_enabled,
        point_count=point_count,
        live_point_limit=point_count,
        runtime=to_runtime_out(UNKNOWN),
        created_at=source.created_at,
        updated_at=source.updated_at,
    )


def to_runtime_out(runtime: SourceRuntime) -> SourceRuntimeOut:
    """将采集运行态转换为对外响应对象。Args: runtime。"""
    return SourceRuntimeOut(
        state=runtime.state,
        point_count=runtime.point_count,
        error_category=runtime.error_category,
        error_detail=runtime.error_detail,
        leader_instance=runtime.leader_instance,
        updated_at=runtime.updated_at,
    )


def to_point_out(point: CollectPoint) -> PointOut:
    """将点位模型转换为对外响应对象。Args: point。"""
    return PointOut(
        id=point.id,
        source_id=point.source_id,
        node_key=compose_node_key(point.source_id, point.code),
        code=point.code,
        name=point.name,
        description=point.description,
        address=point.address,
        data_type=as_data_type(point.data_type),
        unit=point.unit,
        sampling_interval_ms=point.sampling_interval_ms,
        deadband=point.deadband,
        archive_enabled=point.archive_enabled,
        archive_max_interval_ms=point.archive_max_interval_ms,
        archive_retention_days=point.archive_retention_days,
        created_at=point.created_at,
        updated_at=point.updated_at,
    )


def to_browse_item_out(entry: BrowseEntry) -> BrowseItemOut:
    """将浏览条目转换为对外响应对象。Args: entry。"""
    return BrowseItemOut(
        address=entry.address,
        name=entry.name,
        has_children=entry.has_children,
        is_variable=entry.is_variable,
        data_type=entry.data_type,
    )


def to_subtree_item_out(item: SubtreeEntry) -> SubtreeItemOut:
    """将子树条目转换为对外响应对象。Args: item。"""
    return SubtreeItemOut(
        parent=item.parent,
        address=item.entry.address,
        name=item.entry.name,
        has_children=item.entry.has_children,
        is_variable=item.entry.is_variable,
        data_type=item.entry.data_type,
    )


def to_plan_source(
    source: CollectSource,
    *,
    points: Sequence[PlanPoint],
    password: str | None = None,
) -> PlanSource:
    """将数据源模型转换为采集计划对象。Args: source, points, password。"""
    return PlanSource(
        source_id=source.id,
        code=source.code,
        protocol=source.protocol,
        endpoint=source.endpoint,
        read_mode=source.read_mode,
        poll_interval_ms=source.poll_interval_ms,
        options=text_options(source),
        username=source.username,
        password=password,
        points=tuple(points),
    )


def to_plan_point(row: PlanPointRow) -> PlanPoint:
    """将点位记录转换为采集计划条目。Args: row。"""
    return PlanPoint(
        point_code=row.code,
        address=row.address,
        data_type=as_data_type(row.data_type),
        sampling_interval_ms=row.sampling_interval_ms,
        archive_enabled=row.archive_enabled,
        deadband=row.deadband,
        archive_max_interval_ms=row.archive_max_interval_ms,
    )


def text_options(source: CollectSource) -> dict[str, str]:
    """将数据源连接参数统一转换为字符串映射。Args: source。"""
    return {str(key): str(value) for key, value in source.options_json.items()}
