"""模板持久化的采集点位数据来源配置（实时快照与历史归档）。"""

from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from platform_server.apps.report.schemas.common import (
    Aggregation,
    Code,
    InputModel,
    Label,
)

MAX_COLLECT_SOURCES = 20  # 单个模板最大采集来源数
MAX_COLLECT_POINTS = 50  # 单个采集来源最大点位数

type CollectSourceMode = Literal["live", "archive"]
type CollectBucket = Literal["raw", "minute", "hour", "day", "month"]


class ReportCollectPoint(InputModel):
    """采集来源中的一个点位列映射。"""

    key: Code
    name: Label
    node_key: str = Field(min_length=3, max_length=256)
    unit: str | None = Field(default=None, max_length=32)

    @model_validator(mode="after")
    def validate_node_key(self) -> Self:
        """校验点位身份格式。"""
        source_part, sep, point_part = self.node_key.partition(":")
        if not sep or not source_part.strip() or not point_part.strip():
            raise ValueError("点位身份格式必须为 数据源ID:点位编码")
        return self


class ReportCollectSource(InputModel):
    """采集实时或归档数据来源定义，表前缀为 collect:<code>。"""

    code: Annotated[Code, Field(max_length=56)]
    name: Label
    mode: CollectSourceMode = "archive"
    points: list[ReportCollectPoint] = Field(
        min_length=1, max_length=MAX_COLLECT_POINTS
    )
    bucket: CollectBucket = "hour"
    agg: Aggregation = "avg"
    offset: int = Field(default=0, ge=-120, le=120)
    window: str | None = Field(default=None, max_length=16)

    @model_validator(mode="after")
    def validate_points(self) -> Self:
        """校验来源内字段编码唯一。"""
        if len({item.key for item in self.points}) != len(self.points):
            raise ValueError("采集来源的字段编码不能重复")
        return self
