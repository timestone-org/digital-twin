"""定义点位历史数据与聚合查询的请求与响应模型。"""

from datetime import datetime
from typing import Annotated, Any

from pydantic import Field, StringConstraints, field_validator

from platform_server.apps.collect.schemas.common import (
    InputModel,
    NodeKey,
    OutputModel,
    Utc,
)
from timeseries import Quality

MAX_NODE_KEYS = 50  # 单次查询允许的最大点位数

# 聚合时间窗口格式
AggregateInterval = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, pattern=r"^\d{1,4}(s|m|h|d)$", max_length=8
    ),
]

# 支持的聚合函数
AGGREGATES: tuple[str, ...] = ("avg", "count", "max", "min", "sum")

AGGREGATE_SQL: dict[str, str] = {  # 聚合函数与 SQL 表达式映射
    "avg": "avg(value_num)",
    "count": "count(value_num)",
    "max": "max(value_num)",
    "min": "min(value_num)",
    "sum": "sum(value_num)",
}


class HistoryPointOut(OutputModel):
    """单条历史读数响应模型。"""

    node_key: str
    ts: Utc
    value: Any
    quality: Quality


class AggregateBucketOut(OutputModel):
    """单个时间聚合桶响应模型。"""

    node_key: str
    bucket_start: Utc
    value: float | None
    sample_count: int


class AggregateIn(InputModel):
    """历史数据聚合查询请求模型。"""

    node_keys: list[NodeKey] = Field(min_length=1, max_length=MAX_NODE_KEYS)
    range_start: Utc
    range_end: Utc
    interval: AggregateInterval
    aggregate: str = Field(default="avg")
    timezone: str | None = None

    @field_validator("range_start", "range_end")
    @classmethod
    def _aware(cls, moment: datetime) -> datetime:
        """校验时刻必须包含时区信息。

        Args: moment。
        """
        if moment.tzinfo is None or moment.utcoffset() is None:
            raise ValueError("时刻必须带时区，例如 2026-08-01T00:00:00Z")
        return moment


class AggregateOut(OutputModel):
    """历史数据聚合查询响应模型。"""

    items: list[AggregateBucketOut]
    interval: str
    aggregate: str
    timezone: str
    is_truncated: bool = False
