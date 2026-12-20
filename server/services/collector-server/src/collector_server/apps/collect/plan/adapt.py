"""将采集计划对象转换为驱动连接、点位配置与重连比对所需的形态。"""

from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    DriverTimeouts,
    PointSpec,
    RequestLimiter,
)
from collectwire import PlanPoint, PlanSource


def to_spec(point: PlanPoint) -> PointSpec:
    """将单个计划点位转换为驱动点位配置。

    Args: point。
    """
    return PointSpec(
        point_code=point.point_code,
        address=point.address,
        sampling_interval_ms=point.sampling_interval_ms,
        data_type=point.data_type,
    )


def specs_of(source: PlanSource) -> tuple[PointSpec, ...]:
    """提取数据源下全部点位的驱动配置。

    Args: source。
    """
    return tuple(to_spec(point) for point in source.points)


def to_connection(
    source: PlanSource,
    timeouts: DriverTimeouts,
    request_limiter: RequestLimiter | None = None,
    is_network_access_enabled: bool = False,
    allowed_endpoints: frozenset[str] = frozenset(),
) -> DriverConnection:
    """构建数据源会话所需的驱动连接参数。

    Args: source, timeouts, request_limiter, is_network_access_enabled,
        allowed_endpoints。
    """
    return DriverConnection(
        endpoint=source.endpoint,
        options=dict(source.options),
        username=source.username,
        password=source.password,
        timeouts=timeouts,
        request_limiter=request_limiter,
        is_network_access_enabled=is_network_access_enabled,
        allowed_endpoints=allowed_endpoints,
    )


def without_points(source: PlanSource) -> PlanSource:
    """返回移除点位列表后的数据源副本，用于连接参数比对。

    Args: source。
    """
    return source.model_copy(update={"points": ()})
