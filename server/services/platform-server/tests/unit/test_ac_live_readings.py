"""验证空调实时读数回看窗口配置与批同步延迟下的预测时刻对齐契约。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

import pytest

from platform_server.apps.hvac.datasets import RAW_MINUTE_METRICS
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_model_predictor import (
    _conditions_of,
)
from platform_server.apps.hvac.services.ac_publish_service import (
    live_conditions,
)
from platform_server.apps.hvac.services.ac_room_configuration import BoundUnit
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader

OBJECT = "KTStartData_K01"  # 单测外部视图名
COLUMNS = {  # 单测外部视图列结构
    "CT": "datetime",
    **{metric.key: "float" for metric in RAW_MINUTE_METRICS},
}


def _source_time(text: str) -> datetime:
    """解析外库无时区本地时刻。Args: text。"""
    return datetime.fromisoformat(text)


@dataclass
class RecordingSource:
    """记录查询参数并返回预设分钟行的外库替身。"""

    rows: list[dict[str, object]] = field(default_factory=list)
    queries: list[tuple[str, dict[str, object]]] = field(default_factory=list)

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """记录 SQL 参数并按锚点区间筛选样本行。

        Args: sql, params。
        """
        bound = dict(params)
        self.queries.append((sql, bound))
        anchor = bound.get("anchor")
        range_end = bound.get("range_end")
        if not isinstance(anchor, datetime) or not isinstance(
            range_end, datetime
        ):
            return list(self.rows)
        return [
            row
            for row in self.rows
            if isinstance(row.get("CT"), datetime)
            and anchor <= row["CT"] < range_end
        ]

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """返回预设对象的列类型字典。Args: object_names。"""
        return {name: dict(COLUMNS) for name in object_names}


def _bound_unit(serial: str = "K01") -> BoundUnit:
    """构造带外部对象绑定的单测机组。Args: serial。"""
    return BoundUnit(
        unit=RoomUnit(serial=serial, bands={}),
        source_object=OBJECT,
    )


def _minute_row(local_ct: datetime) -> dict[str, object]:
    """构造单条有效分钟实测样本。Args: local_ct。"""
    return {
        "CT": local_ct,
        "workshop_temp_avg": 23.5,
        "workshop_humidity_avg": 58.0,
        "ac_temp_setpoint": 23.0,
        "ac_humidity_setpoint": 60.0,
        "fresh_air_temp": 12.0,
        "fresh_air_humidity": 45.0,
        "chilled_water_supply_temp": 8.0,
        "fan_frequency": 35.0,
    }


async def test_fetch_live_uses_reader_configured_lookback_window() -> None:
    """验证实时读数按读取器配置的回看分钟数查询并暴露给下游。"""
    source = RecordingSource(
        rows=[_minute_row(_source_time("2026-12-21T09:00:00"))]
    )
    reader = AcSourceReader(
        source=source, timezone="Asia/Shanghai", live_lookback_minutes=25
    )
    as_of = datetime(2026, 12, 21, 1, 17, tzinfo=UTC)

    live = await fetch_live(reader, [_bound_unit()], at=as_of)

    assert live.lookback_minutes == 25
    assert live.units[0].sampled_at == datetime(2026, 12, 21, 1, 0, tzinfo=UTC)
    assert live.prediction_at == datetime(2026, 12, 21, 1, 1, tzinfo=UTC)
    params = source.queries[-1][1]
    assert params["anchor"] == _source_time("2026-12-21T08:52:00")
    assert params["range_end"] == _source_time("2026-12-21T09:17:00")


async def test_prediction_at_aligns_beyond_five_minute_lag() -> None:
    """验证批量延迟超过五分钟仍在回看窗内时预测时刻对齐实测下一分钟。"""
    source = RecordingSource(
        rows=[_minute_row(_source_time("2026-12-21T09:00:00"))]
    )
    reader = AcSourceReader(source=source, timezone="Asia/Shanghai")
    as_of = datetime(2026, 12, 21, 1, 9, tzinfo=UTC)

    live = await fetch_live(reader, [_bound_unit()], at=as_of)

    assert live.prediction_at == datetime(2026, 12, 21, 1, 1, tzinfo=UTC)
    recommend = live_conditions(live)
    assert recommend is not None
    conditions = _conditions_of(
        recommend, ["K01"], should_use_preceding_minute=True
    )
    assert "K01" in conditions.readings
    assert conditions.readings["K01"]["workshop_temp_avg"] == 23.5
    assert conditions.started_at == datetime(2026, 12, 21, 1, 1, tzinfo=UTC)


async def test_prediction_at_stays_at_as_of_without_readings() -> None:
    """验证回看窗内无可用实测时预测时刻保留查询时刻且不构造推荐入参。"""
    source = RecordingSource(
        rows=[_minute_row(_source_time("2026-12-21T08:30:00"))]
    )
    reader = AcSourceReader(
        source=source, timezone="Asia/Shanghai", live_lookback_minutes=20
    )
    as_of = datetime(2026, 12, 21, 1, 0, tzinfo=UTC)

    live = await fetch_live(reader, [_bound_unit()], at=as_of)

    assert live.prediction_at == as_of
    assert live.units[0].sampled_at is None
    assert live_conditions(live) is None


def test_reader_rejects_non_positive_live_lookback_minutes() -> None:
    """验证读取器拒绝非正整数的实时回看分钟数。"""
    source = RecordingSource()
    with pytest.raises(ValueError, match="回看窗口"):
        AcSourceReader(
            source=source, timezone="Asia/Shanghai", live_lookback_minutes=0
        )


async def test_prediction_at_does_not_exceed_as_of_for_sub_minute_lag() -> None:
    """验证采样延迟不足一分钟时预测时刻不超过当前查询时刻。"""
    source = RecordingSource(
        rows=[_minute_row(_source_time("2026-12-21T09:00:00"))]
    )
    reader = AcSourceReader(source=source, timezone="Asia/Shanghai")
    as_of = datetime(2026, 12, 21, 1, 0, 30, tzinfo=UTC)

    live = await fetch_live(reader, [_bound_unit()], at=as_of)

    assert live.prediction_at == as_of
    sampled_at = live.units[0].sampled_at
    assert sampled_at is not None
    assert live.prediction_at - sampled_at <= timedelta(minutes=1)
