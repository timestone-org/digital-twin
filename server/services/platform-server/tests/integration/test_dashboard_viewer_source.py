"""验证订阅表只读连接的查询映射、参数绑定、写拒与缺表失败契约。"""

import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.dashboard.services import ReadOnlyViewerSource

pytestmark = pytest.mark.requires_postgres


async def test_a_select_comes_back_mapped_by_column_name(
    viewer_source: ReadOnlyViewerSource,
) -> None:
    """验证查询结果按列名映射为字典列表返回。

    Args: viewer_source。
    """
    rows = await viewer_source.fetch_all("SELECT 1 AS probe", {})
    assert rows == [{"probe": 1}]


async def test_values_travel_as_bound_parameters(
    viewer_source: ReadOnlyViewerSource,
) -> None:
    """验证查询值通过命名参数安全传递并返回。

    Args: viewer_source。
    """
    rows = await viewer_source.fetch_all(
        "SELECT :given AS echoed", {"given": "dashboard:%"}
    )
    assert rows == [{"echoed": "dashboard:%"}]


async def test_the_connection_refuses_to_write(
    viewer_source: ReadOnlyViewerSource,
) -> None:
    """验证只读连接执行写语句时抛出依赖不可用异常。

    Args: viewer_source。
    """
    with pytest.raises(DependencyUnavailable):
        await viewer_source.fetch_all(
            "CREATE TEMP TABLE should_not_exist (id int)", {}
        )


async def test_a_missing_table_fails_loudly_instead_of_reading_empty(
    viewer_source: ReadOnlyViewerSource,
) -> None:
    """验证查询不存在的表时抛出服务不可用异常。

    Args: viewer_source。
    """
    with pytest.raises(DependencyUnavailable) as raised:
        await viewer_source.fetch_all("SELECT 1 FROM realtime.nowhere", {})
    assert raised.value.http_status == 503
