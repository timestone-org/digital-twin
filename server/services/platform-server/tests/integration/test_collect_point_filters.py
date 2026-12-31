"""验证点位状态筛选、精确编码匹配与分页在运行态异常下的行为契约。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

import httpx
import pytest
from conftest import CollectFakes
from sqlalchemy.ext.asyncio import AsyncSession
from unit.collect_fakes import FakeHistorySource
from unit.publish_fakes import FakeSnapshotSource

from integration.collect_helpers import (
    POINTS,
    create_points,
    create_source,
    payload,
    point_item,
)
from lib.errors import DependencyUnavailable
from lib.web import PageParams
from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.services.point_query import (
    PointFilters,
    PointQueryContext,
    list_points,
)
from platform_server.apps.collect.services.snapshot_source import (
    PointReading,
    RedisSnapshotSource,
)
from platform_server.apps.collect.services.state_source import SourceStateSource

pytestmark = pytest.mark.requires_postgres


@pytest.fixture
def snapshots(monkeypatch: pytest.MonkeyPatch) -> FakeSnapshotSource:
    """提供可替换快照读取结果的测试夹具。

    Args: monkeypatch。
    """
    fake = FakeSnapshotSource()

    async def read(
        _self: RedisSnapshotSource, node_keys: Sequence[str]
    ) -> dict[str, PointReading]:
        """将快照读取请求转发到测试替身。

        Args: _self, node_keys。
        """
        return await fake.read(node_keys)

    monkeypatch.setattr(RedisSnapshotSource, "read", read)
    return fake


def online(collect_fakes: CollectFakes, source_id: str) -> None:
    """将指定数据源的运行态标记为在线。

    Args: collect_fakes, source_id。
    """
    collect_fakes.history.rows.append(
        {
            "source_id": source_id,
            "state": "online",
            "point_count": 2,
            "error_category": None,
            "error_detail": None,
            "leader_instance": "collector-test",
            "updated_at": None,
        }
    )


@pytest.mark.parametrize("status", ["all", "abnormal"])
async def test_exact_code_is_applied_before_pagination_and_status_filtering(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
    status: str,
) -> None:
    """验证精确编码过滤在分页与状态筛选之前生效。

    Args: app_client, collect_fakes, snapshots, status。
    """
    source = await create_source(app_client)
    other = await create_source(app_client, code="line-2")
    await create_points(
        app_client, source["id"], point_item("a-pump"), point_item("pump")
    )
    await create_points(app_client, other["id"], point_item("pump"))
    online(collect_fakes, source["id"])
    snapshots.readings.update(
        {
            f"{source['id']}:a-pump": PointReading(None, 1, "bad"),
            f"{source['id']}:pump": PointReading(None, 1, "bad"),
        }
    )
    response = await app_client.get(
        POINTS,
        params={
            "source_id": source["id"],
            "q": "pump",
            "code": "pump",
            "status": status,
            "size": 1,
        },
    )
    assert response.status_code == 200
    data = payload(response)
    assert data["total"] == 1
    assert [(row["source_id"], row["code"]) for row in data["items"]] == [
        (source["id"], "pump")
    ]


async def test_abnormal_filter_finds_points_beyond_the_unfiltered_first_page(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
) -> None:
    """验证异常状态筛选能检索到超出未筛选首页的异常点位。

    Args: app_client, collect_fakes, snapshots。
    """
    source = await create_source(app_client)
    await create_points(
        app_client, source["id"], point_item("alpha"), point_item("zeta")
    )
    online(collect_fakes, source["id"])
    snapshots.readings.update(
        {
            f"{source['id']}:alpha": PointReading(1.0, 1, "good"),
            f"{source['id']}:zeta": PointReading(None, 1, "bad"),
        }
    )

    response = await app_client.get(
        POINTS,
        params={"source_id": source["id"], "status": "abnormal", "size": 1},
    )

    assert response.status_code == 200
    result = payload(response)
    assert (result["total"], [item["code"] for item in result["items"]]) == (
        1,
        ["zeta"],
    )


@pytest.mark.parametrize(
    ("status", "codes"),
    [
        ("all", ["alpha", "beta", "gamma", "zeta"]),
        ("abnormal", ["beta", "gamma", "zeta"]),
        ("waiting", ["zeta"]),
        ("stale", []),
        ("good", ["alpha"]),
    ],
)
async def test_status_filters_use_quality_and_snapshot_presence(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
    status: str,
    codes: list[str],
) -> None:
    """验证各类状态筛选正确依据数据质量与快照存在性划分点位。

    Args: app_client, collect_fakes, snapshots, status, codes。
    """
    source = await create_source(app_client)
    await create_points(
        app_client,
        source["id"],
        *(point_item(code) for code in ("alpha", "beta", "gamma", "zeta")),
    )
    online(collect_fakes, source["id"])
    snapshots.readings.update(
        {
            f"{source['id']}:alpha": PointReading(0, 1, "good"),
            f"{source['id']}:beta": PointReading(None, 1, "bad"),
            f"{source['id']}:gamma": PointReading(False, 1, "uncertain"),
        }
    )
    response = await app_client.get(
        POINTS, params={"source_id": source["id"], "status": status}
    )
    assert response.status_code == 200
    result = payload(response)
    assert (result["total"], [item["code"] for item in result["items"]]) == (
        len(codes),
        codes,
    )


@pytest.mark.parametrize("state", ["offline", "unknown", None])
async def test_a_source_that_is_not_online_cannot_have_good_points(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
    state: str | None,
) -> None:
    """验证非在线数据源下的点位不会被判定为正常状态。

    Args: app_client, collect_fakes, snapshots, state。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    if state is not None:
        online(collect_fakes, source["id"])
        collect_fakes.history.rows[-1]["state"] = state
    snapshots.readings[f"{source['id']}:outlet_temp"] = PointReading(
        1.0, 1, "good"
    )
    for status, total in (("good", 0), ("stale", 1), ("abnormal", 1)):
        response = await app_client.get(
            POINTS, params={"source_id": source["id"], "status": status}
        )
        assert response.status_code == 200
        assert payload(response)["total"] == total


async def test_status_filters_combine_with_source_and_keyword(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
) -> None:
    """验证状态筛选可与数据源和关键词条件组合生效。

    Args: app_client, collect_fakes, snapshots。
    """
    first = await create_source(app_client)
    other = await create_source(app_client, code="other")
    for source in (first, other):
        await create_points(
            app_client,
            source["id"],
            point_item("alpha", name="正常温度"),
            point_item("beta", name="异常温度"),
            point_item("other", name="异常压力"),
        )
        online(collect_fakes, source["id"])
        snapshots.readings[f"{source['id']}:alpha"] = PointReading(
            1.0, 1, "good"
        )
    response = await app_client.get(
        POINTS,
        params={
            "source_id": first["id"],
            "q": "温度",
            "status": "abnormal",
        },
    )
    assert response.status_code == 200
    result = payload(response)
    assert (result["total"], [item["code"] for item in result["items"]]) == (
        1,
        ["beta"],
    )
    assert snapshots.asked == [(f"{first['id']}:alpha", f"{first['id']}:beta")]


async def test_status_filters_work_across_sources(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
) -> None:
    """验证未指定数据源时状态筛选覆盖多个数据源下的点位。

    Args: app_client, collect_fakes, snapshots。
    """
    first = await create_source(app_client)
    second = await create_source(app_client, code="other")
    for source in (first, second):
        await create_points(app_client, source["id"])
        online(collect_fakes, source["id"])
    snapshots.readings[f"{first['id']}:outlet_temp"] = PointReading(
        1.0, 1, "good"
    )
    response = await app_client.get(POINTS, params={"status": "abnormal"})
    assert response.status_code == 200
    result = payload(response)
    assert result["total"] == 1
    assert [item["source_id"] for item in result["items"]] == [second["id"]]


async def test_filtered_pagination_crosses_snapshot_read_batches(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
) -> None:
    """验证状态筛选分页可跨多个快照读取批次并保持总数准确。

    Args: app_client, collect_fakes, snapshots。
    """
    source = await create_source(app_client)
    for start in range(0, 503, 200):
        await create_points(
            app_client,
            source["id"],
            *(
                point_item(f"point{index:04d}")
                for index in range(start, min(start + 200, 503))
            ),
        )
    online(collect_fakes, source["id"])
    snapshots.readings.update(
        {
            f"{source['id']}:point{index:04d}": PointReading(1.0, 1, "good")
            for index in range(503)
            if index not in (499, 500, 502)
        }
    )
    response = await app_client.get(
        POINTS,
        params={
            "source_id": source["id"],
            "status": "abnormal",
            "page": 2,
            "size": 2,
        },
    )
    assert response.status_code == 200
    result = payload(response)
    assert (result["total"], [item["code"] for item in result["items"]]) == (
        3,
        ["point0502"],
    )
    assert sum(len(batch) for batch in snapshots.asked) == 503
    assert all(len(batch) <= 500 for batch in snapshots.asked)


async def test_unfiltered_lists_do_not_depend_on_snapshots(
    app_client: httpx.AsyncClient, snapshots: FakeSnapshotSource
) -> None:
    """验证全量点位列表查询不依赖运行态快照可用性。

    Args: app_client, snapshots。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    snapshots.failure = DependencyUnavailable("缓存暂时不可用")
    response = await app_client.get(
        POINTS, params={"source_id": source["id"], "status": "all"}
    )
    assert response.status_code == 200
    assert payload(response)["total"] == 1
    assert snapshots.asked == []


async def test_empty_configuration_matches_need_no_runtime_reads(
    app_client: httpx.AsyncClient,
    snapshots: FakeSnapshotSource,
    collect_fakes: CollectFakes,
) -> None:
    """验证配置筛选结果为空时不触发运行态查询。

    Args: app_client, snapshots, collect_fakes。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    collect_fakes.history.queries.clear()
    response = await app_client.get(
        POINTS,
        params={"source_id": source["id"], "q": "不存在", "status": "abnormal"},
    )
    assert response.status_code == 200
    assert (payload(response)["total"], payload(response)["items"]) == (0, [])
    assert snapshots.asked == []
    assert collect_fakes.history.queries == []


async def test_an_out_of_range_filtered_page_preserves_the_matching_total(
    app_client: httpx.AsyncClient, snapshots: FakeSnapshotSource
) -> None:
    """验证筛选页码越界时仍返回匹配项总数与空列表。

    Args: app_client, snapshots。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    response = await app_client.get(
        POINTS,
        params={"source_id": source["id"], "status": "waiting", "page": 2},
    )
    assert response.status_code == 200
    assert (payload(response)["total"], payload(response)["items"]) == (1, [])
    assert len(snapshots.asked) == 1


async def test_snapshot_failure_does_not_look_like_no_abnormal_points(
    app_client: httpx.AsyncClient, snapshots: FakeSnapshotSource
) -> None:
    """验证快照服务故障时返回 503 而非空异常列表。

    Args: app_client, snapshots。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    snapshots.failure = DependencyUnavailable("缓存暂时不可用")
    response = await app_client.get(
        POINTS, params={"source_id": source["id"], "status": "abnormal"}
    )
    assert response.status_code == 503
    assert payload(response) is None


async def test_invalid_status_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证非法状态筛选参数返回 400。

    Args: app_client。
    """
    response = await app_client.get(POINTS, params={"status": "invalid"})
    assert response.status_code == 400


async def test_runtime_dependency_failure_is_reported_unavailable(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    snapshots: FakeSnapshotSource,
) -> None:
    """验证运行态依赖故障时状态查询返回 503。

    Args: app_client, collect_fakes, snapshots。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    snapshots.readings[f"{source['id']}:outlet_temp"] = PointReading(
        1.0, 1, "good"
    )
    collect_fakes.history.failure = HistoryUnavailable("运行态暂时不可用")
    response = await app_client.get(
        POINTS, params={"source_id": source["id"], "status": "abnormal"}
    )
    assert response.status_code == 503
    assert response.json()["data"] is None


async def test_status_query_timeouts_are_reported_unavailable(
    app_client: httpx.AsyncClient, snapshots: FakeSnapshotSource
) -> None:
    """验证状态查询超时时返回 503 并提示超时原因。

    Args: app_client, snapshots。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    snapshots.failure = TimeoutError("快照读取超时")
    response = await app_client.get(
        POINTS, params={"source_id": source["id"], "status": "abnormal"}
    )
    assert response.status_code == 503
    assert "超时" in response.json()["message"]


@dataclass
class OutsideTransactionSnapshots(FakeSnapshotSource):
    """校验快照读取发生在配置事务之外的测试替身。"""

    session: AsyncSession | None = None

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """断言无活动事务后读取模拟快照结果。

        Args: node_keys。
        """
        assert self.session is not None
        assert not self.session.in_transaction()
        return await super().read(node_keys)


async def test_runtime_reads_release_the_configuration_transaction(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证运行态读取前已释放配置查询事务。

    Args: app_client, db_session。
    """
    source = await create_source(app_client)
    await create_points(app_client, source["id"])
    snapshots = OutsideTransactionSnapshots(session=db_session)
    context = PointQueryContext(
        snapshots=snapshots,
        states=SourceStateSource(history=FakeHistorySource()),
    )
    result = await list_points(
        db_session,
        context,
        filters=PointFilters(
            source_id=uuid.UUID(source["id"]), status="abnormal"
        ),
        page=PageParams(page=1, size=20),
    )
    assert result.total == 1
    assert len(snapshots.asked) == 1
