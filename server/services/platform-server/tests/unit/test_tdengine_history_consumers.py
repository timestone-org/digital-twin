"""验证台账八档聚合、报告归档读取与大屏质检对 TDengine 历史源的消费契约。"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from unittest.mock import AsyncMock

import pytest

from lib.db import AsyncTdengineClient, TdengineError, TdengineErrorKind
from lib.utils.ids import uuid7
from platform_server.apps.collect.services import TdengineHistorySource
from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.batch_bindings import DataQualityIn
from platform_server.apps.dashboard.services import data_quality_service
from platform_server.apps.dataset.services.aggregate import (
    BucketWindow,
    PointColumn,
    aggregate_cells,
)
from platform_server.apps.report.schemas.collect_source import (
    ReportCollectPoint,
    ReportCollectSource,
)
from platform_server.apps.report.services.collect_source import (
    CollectPorts,
    fetch_collect_sources,
)
from timeseries import point_subtable_name
from unit.dashboard_sqlite import dashboard_sqlite_session
from unit.test_tdengine_history import _project_select_rows

SOURCE_A = uuid.UUID("0192f0c0-0000-7000-8000-00000000c001")  # 测试数据源甲
SOURCE_B = uuid.UUID("0192f0c0-0000-7000-8000-00000000c002")  # 测试数据源乙
SHANGHAI = "Asia/Shanghai"  # 固定偏移东八区
NEW_YORK = "America/New_York"  # 含夏令时跳变时区


class _FakeTdengineClient:
    """记录查询语句并按处理器返回结果的客户端测试替身。"""

    def __init__(
        self,
        handler: Callable[[str], list[dict[str, object]]] | None = None,
    ) -> None:
        """初始化客户端替身。Args: handler。"""
        self._handler = handler or (lambda _sql: [])
        self.queries: list[str] = []

    async def query_rows(
        self, sql: str, *, timeout_s: float | None = None
    ) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
        """记录查询并返回投影后的列名与元组行。Args: sql, timeout_s。"""
        del timeout_s
        self.queries.append(sql)
        return _project_select_rows(sql, self._handler(sql))

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """记录查询并返回模拟行。Args: sql, timeout_s。"""
        del timeout_s
        self.queries.append(sql)
        return self._handler(sql)


def _source_with(
    handler: Callable[[str], list[dict[str, object]]] | None = None,
) -> tuple[TdengineHistorySource, _FakeTdengineClient]:
    """构造绑定客户端替身的 TDengine 历史数据源。Args: handler。"""
    client = _FakeTdengineClient(handler)
    return TdengineHistorySource(cast("AsyncTdengineClient", client)), client


async def test_dataset_aggregate_multi_point_and_dst_delta() -> None:
    """验证多点位台账八档聚合、文本回退与跨夏令时增量前驱回看。"""
    t0 = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)
    t1 = t0 + timedelta(hours=1)
    prev_t = t0 - timedelta(hours=1)
    tb_a = point_subtable_name(SOURCE_A, "m1")
    tb_b = point_subtable_name(SOURCE_B, "m2")

    def handler(sql: str) -> list[dict[str, object]]:
        """按多点位聚合、前驱末值与夏令时样本查询返回数据。Args: sql。"""
        if "PARTITION BY tbname" in sql and "num_sum" not in sql:
            return [
                {
                    "tbname": tb_a,
                    "bucket_start": prev_t.isoformat(),
                    "last_num": 100.0,
                },
                {
                    "tbname": tb_a,
                    "bucket_start": t0.isoformat(),
                    "last_num": 125.0,
                },
            ]
        if "PARTITION BY tbname" in sql:
            return [
                {
                    "tbname": tb_a,
                    "bucket_start": t0.isoformat(),
                    "total_count": 2,
                    "num_count": 2,
                    "text_count": 0,
                    "num_sum": 235.0,
                    "num_min": 110.0,
                    "num_max": 125.0,
                    "first_num": 110.0,
                    "last_num": 125.0,
                    "first_text": None,
                    "last_text": None,
                },
                {
                    "tbname": tb_b,
                    "bucket_start": t1.isoformat(),
                    "total_count": 2,
                    "num_count": 0,
                    "text_count": 2,
                    "num_sum": None,
                    "num_min": None,
                    "num_max": None,
                    "first_num": None,
                    "last_num": None,
                    "first_text": "冷态",
                    "last_text": "运行",
                },
            ]
        return [
            {
                "ts": "2026-03-08 06:30:00 UTC",
                "value_num": 50.0,
                "value_text": None,
                "quality": "good",
            },
            {
                "ts": "2026-03-08 07:30:00 UTC",
                "value_num": 80.0,
                "value_text": None,
                "quality": "good",
            },
        ]

    source, _ = _source_with(handler)
    cols = [
        PointColumn("avg_a", f"{SOURCE_A}:m1", "avg", SOURCE_A, "m1"),
        PointColumn("delta_a", f"{SOURCE_A}:m1", "delta", SOURCE_A, "m1"),
        PointColumn("first_b", f"{SOURCE_B}:m2", "first", SOURCE_B, "m2"),
        PointColumn("last_b", f"{SOURCE_B}:m2", "last", SOURCE_B, "m2"),
    ]
    cells = await aggregate_cells(
        source,
        columns=cols,
        window=BucketWindow(
            starts=(t0, t1), interval=timedelta(hours=1), timezone=SHANGHAI
        ),
    )
    assert cells[t0]["avg_a"].value == 117.5
    assert cells[t0]["delta_a"].value == 25.0
    assert cells[t1]["first_b"].value == "冷态"
    assert cells[t1]["last_b"].value == "运行"

    dst_ends = await source.read_previous_bucket_ends(
        points=[(SOURCE_A, "m1")],
        starts=(datetime(2026, 3, 8, 7, 0, tzinfo=UTC),),
        interval=timedelta(hours=1),
        timezone=NEW_YORK,
        lookback_span=timedelta(hours=6),
        range_start=datetime(2026, 3, 8, 6, 0, tzinfo=UTC),
        range_end=datetime(2026, 3, 8, 8, 0, tzinfo=UTC),
    )
    assert dst_ends[0]["value_num"] == 50.0
    assert (
        await source.aggregate_grid_cells(
            points=[],
            aggs=["avg"],
            starts=(t0,),
            interval=timedelta(hours=1),
            timezone=SHANGHAI,
            range_start=t0,
            range_end=t1,
        )
        == []
    )
    assert (
        await source.read_previous_bucket_ends(
            points=[],
            starts=(t0,),
            interval=timedelta(hours=1),
            timezone=SHANGHAI,
            lookback_span=timedelta(hours=6),
            range_start=t0,
            range_end=t1,
        )
        == []
    )


async def test_report_archive_single_and_multi_point_month_and_buckets() -> (
    None
):
    """验证报告消费方覆盖单多点自然月并发聚合、各档口径与参数校验。"""
    tb_a = point_subtable_name(SOURCE_A, "p1")
    tb_b = point_subtable_name(SOURCE_B, "p2")

    def handler(sql: str) -> list[dict[str, object]]:
        """响应原始、分桶及单多点自然月模拟查询。Args: sql。"""
        if "ORDER BY ts ASC" in sql:
            return [
                {
                    "ts": "2026-11-01 00:00:00 UTC",
                    "value_num": 12.5,
                    "value_text": None,
                    "quality": "good",
                }
            ]
        if "INTERVAL(" in sql:
            return [
                {
                    "bucket_start": "2026-11-01 00:00:00 UTC",
                    "total_count": 3,
                    "num_count": 2,
                    "text_count": 1,
                    "num_sum": 30.0,
                    "num_min": 10.0,
                    "num_max": 20.0,
                    "first_num": 20.0,
                    "last_num": 10.0,
                    "first_text": "ok",
                    "last_text": "done",
                }
            ]
        if "PARTITION BY tbname" in sql:
            return [
                {
                    "tbname": tb_a,
                    "total_count": 2,
                    "value_num": 10.0,
                    "value_text": "首文",
                },
                {
                    "tbname": tb_b,
                    "total_count": 0,
                    "value_num": None,
                    "value_text": None,
                },
            ]
        if "FIRST(value_num) AS first_num, LAST(value_num) AS last_num" in sql:
            return [{"total_count": 2, "first_num": 50.0, "last_num": 42.0}]
        if "COUNT(*) AS total_count, COUNT(*) AS value_num" in sql:
            return [{"total_count": 3, "value_num": 3}]
        return [{"total_count": 1, "value_num": 9.0, "value_text": "末文"}]

    source, _ = _source_with(handler)
    nk_a = f"{SOURCE_A}:p1"
    nk_b = f"{SOURCE_B}:p2"
    specs = {
        nk_a: PointSpec(nk_a, SOURCE_A, "p1", "功率", "float", "kW", True),
        nk_b: PointSpec(nk_b, SOURCE_B, "p2", "状态", "string", "", True),
    }
    ports = CollectPorts(history=source)
    fetched = await fetch_collect_sources(
        [
            ReportCollectSource(
                code="raw_s",
                name="原始",
                mode="archive",
                bucket="raw",
                agg="avg",
                points=[
                    ReportCollectPoint(node_key=nk_a, key="p", name="功率")
                ],
            ),
            ReportCollectSource(
                code="hour_d",
                name="时差",
                mode="archive",
                bucket="hour",
                agg="delta",
                points=[
                    ReportCollectPoint(node_key=nk_a, key="p", name="功率")
                ],
            ),
            ReportCollectSource(
                code="mon_d",
                name="月差",
                mode="archive",
                bucket="month",
                agg="delta",
                points=[
                    ReportCollectPoint(node_key=nk_a, key="p", name="功率")
                ],
            ),
            ReportCollectSource(
                code="mon_c",
                name="月数",
                mode="archive",
                bucket="month",
                agg="count",
                points=[
                    ReportCollectPoint(node_key=nk_a, key="p", name="功率")
                ],
            ),
            ReportCollectSource(
                code="mon_multi",
                name="多点月首",
                mode="archive",
                bucket="month",
                agg="first",
                points=[
                    ReportCollectPoint(node_key=nk_a, key="p", name="功率"),
                    ReportCollectPoint(node_key=nk_b, key="s", name="状态"),
                ],
            ),
        ],
        specs,
        ports,
        "2026-11",
        "month",
        SHANGHAI,
    )
    assert fetched["collect:raw_s"].rows[0].values["p"] == Decimal("12.5")
    assert fetched["collect:hour_d"].rows[0].values["p"] == Decimal("-10.0")
    assert fetched["collect:mon_d"].rows[0].values["p"] == Decimal("-8.0")
    assert fetched["collect:mon_c"].rows[0].values["p"] == Decimal("3")
    assert fetched["collect:mon_multi"].rows[0].values["p"] == Decimal("10.0")

    last_month = await source.read_report_archive(
        pairs=[(SOURCE_A, "p1")],
        bucket="month",
        agg="last",
        since=datetime(2026, 11, 1, tzinfo=UTC),
        until=datetime(2026, 11, 2, tzinfo=UTC),
        timezone=SHANGHAI,
        row_limit=10,
    )
    assert last_month[0]["value_text"] == "末文"

    with pytest.raises(ValueError, match="不支持的报告归档粒度"):
        await source.read_report_archive(
            pairs=[(SOURCE_A, "p1")],
            bucket="week",
            agg="avg",
            since=datetime(2026, 11, 1, tzinfo=UTC),
            until=datetime(2026, 11, 2, tzinfo=UTC),
            timezone=SHANGHAI,
            row_limit=10,
        )
    with pytest.raises(ValueError, match="不支持的报告聚合口径"):
        await source.read_report_archive(
            pairs=[(SOURCE_A, "p1")],
            bucket="month",
            agg="median",
            since=datetime(2026, 11, 1, tzinfo=UTC),
            until=datetime(2026, 11, 2, tzinfo=UTC),
            timezone=SHANGHAI,
            row_limit=10,
        )


async def test_data_quality_prefetches_batch_and_recovers_on_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证大屏质检批量预取消除 N+1，且批量异常时安全回退单点隔离。

    Args: monkeypatch。
    """
    now = datetime(2026, 12, 22, 12, 0, tzinfo=UTC)
    tb1 = point_subtable_name(SOURCE_A, "p1")
    tb2 = point_subtable_name(SOURCE_A, "p2")

    def handler(sql: str) -> list[dict[str, object]]:
        """响应批量分区最新值查询返回两个点位样本。Args: sql。"""
        assert "PARTITION BY tbname" in sql
        return [
            {
                "tbname": tb1,
                "last_row(ts)": now.isoformat(),
                "last_row(value_num)": 10.0,
                "last_row(value_text)": None,
                "last_row(quality)": "good",
            },
            {
                "tbname": tb2,
                "last_row(ts)": now.isoformat(),
                "last_row(value_num)": 20.0,
                "last_row(value_text)": None,
                "last_row(quality)": "bad",
            },
        ]

    source, client = _source_with(handler)
    monkeypatch.setattr(
        data_quality_service, "read_point_specs", AsyncMock(return_value={})
    )

    async with dashboard_sqlite_session() as session:
        project = DashboardProject(
            id=uuid7(), name="批量测试", created_at=now, updated_at=now
        )
        dashboard = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="批查屏",
            row_version=1,
            design_width=1920,
            design_height=1080,
            created_at=now,
            updated_at=now,
        )
        node = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            client_key="card",
            module_type="data-card",
            x_px=0,
            y_px=0,
            width_px=400,
            height_px=200,
            z_index=1,
            config_json={"title": "卡"},
            created_at=now,
            updated_at=now,
        )
        session.add(project)
        await session.flush()
        session.add(dashboard)
        await session.flush()
        session.add(node)
        await session.flush()
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="cells[0].value",
                    source_kind="opcua",
                    node_key=f"{SOURCE_A}:p1",
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="cells[1].value",
                    source_kind="archive",
                    detail_json={"node_key": f"{SOURCE_A}:p2"},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="cells[2].value",
                    source_kind="opcua",
                    node_key=f"{SOURCE_A}:missing",
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="cells[3].value",
                    source_kind="opcua",
                    node_key="invalid-key",
                ),
            ]
        )
        await session.flush()

        report = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(now_ms=int(now.timestamp() * 1000)),
            history_source=source,
            permissions=frozenset({"dashboard:edit", "collect:view"}),
        )

        def fail(_sql: str) -> list[dict[str, object]]:
            """模拟连接故障触发降级路径。Args: _sql。"""
            raise TdengineError(
                "down [0xE001]",
                kind=TdengineErrorKind.CONNECTION,
                vendor_code=0xE001,
            )

        broken_source, _ = _source_with(fail)
        degraded = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(now_ms=int(now.timestamp() * 1000)),
            history_source=broken_source,
            permissions=frozenset({"dashboard:edit", "collect:view"}),
        )

    assert len(client.queries) == 1
    by_key = {item.field_key: item for item in report.items}
    assert by_key["cells[0].value"].state == "ok"
    assert by_key["cells[1].value"].state == "bad_quality"
    assert by_key["cells[2].value"].state == "no_sample"
    assert by_key["cells[3].value"].state == "invalid_source"
    assert all(item.state == "invalid_source" for item in degraded.items)
