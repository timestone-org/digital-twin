"""提供基于完整 HTTP 配置契约的兼容性测试夹具。"""

from dataclasses import dataclass

from conftest import AppContext, CollectFakes

from integration.collect_helpers import create_points, create_source, point_item


@dataclass(frozen=True)
class HttpRows:
    """封装已创建的 HTTP 数据源与点位标识。"""

    source_id: str
    point_id: str


async def seeded_http(context: AppContext, fakes: CollectFakes) -> HttpRows:
    """创建符合完整配置校验的 HTTP 数据源与点位。

    Args: context, fakes。
    """
    source = await create_source(
        context.client,
        protocol="http",
        endpoint="http://data.test/data",
        read_mode="poll",
        options_json={"auth_type": "none"},
        is_enabled=False,
    )
    points = await create_points(
        context.client, source["id"], point_item(address="/value")
    )
    fakes.bus.sent.clear()
    fakes.plans.published.clear()
    return HttpRows(source["id"], points["items"][0]["id"])
