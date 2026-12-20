"""采集实时快照与归档历史数据来源（collect:）的单元测试。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from decimal import Decimal

import pytest

from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.collect.services.snapshot_source import PointReading
from platform_server.apps.report.schemas.collect_source import (
    ReportCollectPoint,
    ReportCollectSource,
)
from platform_server.apps.report.services.collect_source import (
    CollectPorts,
    _archive_sql,
    fetch_collect_sources,
)


class _FakeSnapshots:
    """内存态点位快照读取器桩。"""

    def __init__(self, data: Mapping[str, PointReading]) -> None:
        """保存初始点位读数映射。

        Args: data。
        """
        self._data = dict(data)

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """按节点键读取匹配的快照读数。

        Args: node_keys。
        """
        return {key: self._data[key] for key in node_keys if key in self._data}

    async def ping(self) -> bool:
        """返回快照源健康状态。"""
        return True

    async def close(self) -> None:
        """关闭快照读取器桩。"""
        return None  # noqa: RET501


class _FakeOnlineStates:
    """内存态采集源在线状态查询桩。"""

    def __init__(self, online: set[uuid.UUID]) -> None:
        """记录在线采集源标识集合。

        Args: online。
        """
        self._online = frozenset(online)

    async def online_ids(
        self, source_ids: Sequence[uuid.UUID]
    ) -> frozenset[uuid.UUID]:
        """筛选传入列表中处于在线状态的采集源标识。

        Args: source_ids。
        """
        return self._online & frozenset(source_ids)


class _FakeHistoryReader:
    """记录查询语句的归档历史读取器桩。"""

    def __init__(self, rows: list[dict[str, object]]) -> None:
        """保存待返回的归档结果行。

        Args: rows。
        """
        self._rows = rows
        self.captured: list[tuple[str, dict[str, object]]] = []

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """记录查询参数并返回预设历史行。

        Args: sql, params。
        """
        self.captured.append((sql, dict(params)))
        return self._rows


def test_collect_source_schema_validation() -> None:
    """验证采集来源配置的模式校验与字段编码去重约束。"""
    source = ReportCollectSource(
        code="chiller_live",
        name="冷机实时",
        mode="live",
        points=[
            ReportCollectPoint(
                node_key="src:temp", key="temp", name="供水温度", unit="℃"
            )
        ],
    )
    assert source.mode == "live"
    with pytest.raises(ValueError, match="采集来源的字段编码不能重复"):
        ReportCollectSource(
            code="dup",
            name="重复",
            points=[
                ReportCollectPoint(node_key="s:a", key="k1", name="A"),
                ReportCollectPoint(node_key="s:b", key="k1", name="B"),
            ],
        )


@pytest.mark.asyncio
async def test_fetch_collect_sources_live_marks_offline_stale() -> None:
    """验证实时采集源离线时结果被标记为陈旧并保留快照值。"""
    sid = uuid.uuid4()
    nk1 = f"{sid}:temp"
    nk2 = f"{sid}:flag"
    specs = {
        nk1: PointSpec(
            node_key=nk1,
            source_id=sid,
            code="temp",
            name="供水温度",
            data_type="float",
            unit="℃",
            archive_enabled=True,
        ),
        nk2: PointSpec(
            node_key=nk2,
            source_id=sid,
            code="flag",
            name="运行状态",
            data_type="bool",
            unit="",
            archive_enabled=True,
        ),
    }
    ts_ms = int(datetime(2026, 11, 10, 8, 0, tzinfo=UTC).timestamp() * 1000)
    ports = CollectPorts(
        snapshots=_FakeSnapshots(
            {
                nk1: PointReading(
                    value=7.25, timestamp_ms=ts_ms, quality="good"
                ),
                nk2: PointReading(
                    value=True, timestamp_ms=ts_ms, quality="good"
                ),
            }
        ),
        states=_FakeOnlineStates(set()),
        history=None,
    )
    source = ReportCollectSource(
        code="chiller",
        name="冷机实时",
        mode="live",
        points=[
            ReportCollectPoint(node_key=nk1, key="temp", name="温度"),
            ReportCollectPoint(node_key=nk2, key="flag", name="状态"),
        ],
    )
    fetched = await fetch_collect_sources(
        [source], specs, ports, "2026-11", "month", "Asia/Shanghai"
    )
    data = fetched["collect:chiller"]
    assert data.is_stale is True
    assert len(data.rows) == 1
    assert data.rows[0].values["temp"] == Decimal("7.25")
    assert data.rows[0].values["flag"] is True


@pytest.mark.asyncio
async def test_fetch_collect_sources_archive_builds_bucket_sql_and_rows() -> (
    None
):
    """验证归档采集源按分桶生成查询并正确映射返回行。"""
    sid = uuid.uuid4()
    nk = f"{sid}:power"
    specs = {
        nk: PointSpec(
            node_key=nk,
            source_id=sid,
            code="power",
            name="总功率",
            data_type="float",
            unit="kW",
            archive_enabled=True,
        )
    }
    t1 = datetime(2026, 11, 1, 0, 0, tzinfo=UTC)
    t2 = datetime(2026, 11, 1, 1, 0, tzinfo=UTC)
    history = _FakeHistoryReader(
        [
            {
                "bucket_ts": t1,
                "source_id": sid,
                "point_code": "power",
                "value_num": Decimal("120.5"),
                "value_text": None,
            },
            {
                "bucket_ts": t2,
                "source_id": sid,
                "point_code": "power",
                "value_num": Decimal("135.0"),
                "value_text": None,
            },
        ]
    )
    ports = CollectPorts(
        snapshots=_FakeSnapshots({}),
        states=_FakeOnlineStates({sid}),
        history=history,
    )
    source = ReportCollectSource(
        code="meter_arc",
        name="电表归档",
        mode="archive",
        bucket="hour",
        agg="avg",
        points=[ReportCollectPoint(node_key=nk, key="power", name="总功率")],
    )
    fetched = await fetch_collect_sources(
        [source], specs, ports, "2026-11", "month", "Asia/Shanghai"
    )
    data = fetched["collect:meter_arc"]
    assert len(data.rows) == 2
    assert data.rows[0].values["power"] == Decimal("120.5")
    assert data.rows[1].values["power"] == Decimal("135.0")
    assert "time_bucket" in history.captured[0][0]


def test_archive_sql_covers_raw_and_month_delta() -> None:
    """验证原始归档查询与月度差值聚合 SQL 的关键子句。"""
    sid = uuid.uuid4()
    since = datetime(2026, 11, 1, tzinfo=UTC)
    until = datetime(2026, 12, 1, tzinfo=UTC)
    raw_sql, raw_params = _archive_sql(
        [(sid, "p1")], "raw", "avg", since, until, "Asia/Shanghai"
    )
    assert "FROM collect.point_history" in raw_sql
    assert raw_params["c0"] == "p1"
    month_sql, _ = _archive_sql(
        [(sid, "p1")], "month", "delta", since, until, "Asia/Shanghai"
    )
    assert "date_trunc('month'" in month_sql
    assert "last(value_num, ts)" in month_sql
    assert "first(value_num, ts)" in month_sql
