"""定义台账记录、人工修正、序列查询与重算任务的请求响应模型。"""

import uuid
from datetime import datetime
from typing import Annotated, Any

from pydantic import Field, PlainSerializer, StringConstraints

from lib.utils.timeutils import to_utc
from platform_server.apps.dataset.protocols import (
    CollectMode,
    RecomputeStatus,
    RecordSource,
)
from platform_server.apps.dataset.schemas.common import (
    ColumnKey,
    InputModel,
    Note,
    OutputModel,
    Utc,
)

MAX_VALUE_KEYS = 500  # 单次提交最大列键数量
MAX_CLEAR_KEYS = 200  # 单次批量撤销最大列数量


def _locator_time(value: datetime) -> str:
    """将时间格式化为高精度定位时间文本。

    Args: value。
    """
    return (
        to_utc(value).isoformat(timespec="microseconds").removesuffix("+00:00")
        + "Z"
    )


LocatorTime = Annotated[Utc, PlainSerializer(_locator_time, return_type=str)]
MAX_SERIES_KEYS = 50  # 单次序列查询最大列数量
MAX_SERIES_ROWS = 20_000  # 单次序列查询最大返回行数
MAX_BATCH_LATEST_CODES = 100  # 单次批量查询最新值的台账编码上限

# 单次批量查询使用的台账编码文本
BatchCode = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]

# 单行原始值字典
RawValues = Annotated[dict[str, Any], Field(max_length=MAX_VALUE_KEYS)]


class OverrideOut(OutputModel):
    """单元格人工修正记录响应模型。"""

    value: Any
    by: str | None
    by_name: str | None
    at: Utc
    reason: str | None


class RecordOut(OutputModel):
    """台账单行记录响应模型。"""

    row_id: uuid.UUID
    ts: Utc
    locator_ts: LocatorTime | None = None
    #: 生效后的列值映射
    values: dict[str, Any]
    #: 人工修正信息，整行无修正时为空
    overrides: dict[str, OverrideOut] | None
    #: 点位汇总列的桶内样本数
    samples: dict[str, int] | None
    computed: dict[str, Any]
    #: 求值失败的列与错误原因映射，全部成功时为空
    compute_error: dict[str, str] | None
    source: RecordSource
    created_by_name: str | None
    created_at: Utc
    updated_at: Utc


class RecordWriteOut(OutputModel):
    """台账记录写入回执，标示是否存在受影响的下游行。"""

    record: RecordOut
    has_stale_downstream: bool


class RecordDeleteOut(OutputModel):
    """台账记录删除回执，标示是否存在受影响的下游行。"""

    deleted_row_id: uuid.UUID
    has_stale_downstream: bool


class OverrideWriteOut(RecordWriteOut):
    """人工修正写入或撤销回执。"""

    cleared: list[str]


class RecordCreateIn(InputModel):
    """录入台账记录请求模型。"""

    #: 记录时间，缺省使用当前时刻
    ts: Utc | None = None
    values: RawValues = Field(default_factory=dict[str, Any])


class RecordUpdateIn(InputModel):
    """更新台账记录请求模型，支持同时修改数据时间。"""

    ts: Utc | None = None
    values: RawValues = Field(default_factory=dict[str, Any])


class OverrideWriteIn(InputModel):
    """写入人工修正请求模型，传入空值表示撤销对应列修正。"""

    values: RawValues = Field(min_length=1)
    reason: Note | None = None


class OverrideClearIn(InputModel):
    """撤销单行人工修正请求模型，未指定列键时撤销整行。"""

    keys: list[ColumnKey] | None = Field(
        default=None, max_length=MAX_CLEAR_KEYS
    )


class OverrideBulkClearIn(InputModel):
    """按列与时间范围批量撤销人工修正请求模型。"""

    column_keys: list[ColumnKey] = Field(
        min_length=1, max_length=MAX_CLEAR_KEYS
    )
    since: Utc | None = None
    until: Utc | None = None


class OverrideBulkClearOut(OutputModel):
    """批量撤销人工修正回执。"""

    cleared_rows: int
    #: 已清除的修正单元格总数
    cleared_cells: int
    recomputed: int
    #: 重算过程中失败的行数
    failed: int
    #: 待处理行数是否达到上限
    is_truncated: bool
    limit: int


class LatestOut(OutputModel):
    """台账最新一行取值响应模型。"""

    #: 最新记录时间，无记录时为空
    ts: Utc | None
    values: dict[str, Any]
    computed: dict[str, Any]


class BatchLatestIn(InputModel):
    """按台账编码批量读取最新值的请求模型。"""

    codes: list[BatchCode] = Field(
        min_length=1, max_length=MAX_BATCH_LATEST_CODES
    )


class BatchLatestItemOut(OutputModel):
    """批量最新值响应中的单张台账结果。"""

    code: str
    table_id: uuid.UUID | None = None
    collect_mode: CollectMode | None = None
    collect_interval_ms: int | None = None
    is_enabled: bool | None = None
    ts: Utc | None = None
    values: dict[str, Any] = Field(default_factory=dict[str, Any])
    computed: dict[str, Any] = Field(default_factory=dict[str, Any])
    column_keys: list[str] = Field(default_factory=list[str])
    is_missing: bool = False


class BatchLatestOut(OutputModel):
    """按台账编码批量查询最新值的响应模型。"""

    items: list[BatchLatestItemOut]


class DatasetSeriesPointOut(OutputModel):
    """台账时间序列数据点模型。"""

    ts: Utc
    value: Any


class SeriesOut(OutputModel):
    """台账多列时间序列响应模型。"""

    series: dict[str, list[DatasetSeriesPointOut]]
    is_truncated: bool
    limit: int


class RecomputeIn(InputModel):
    """公式重算请求模型，时间范围留空表示整表。"""

    since: Utc | None = None
    until: Utc | None = None


class RecomputeJobOut(OutputModel):
    """公式重算任务对外状态，供发起与查询进度复用。"""

    table_id: uuid.UUID
    table_code: str
    status: RecomputeStatus
    #: 目标时间范围，两端为空表示整表
    since: Utc | None
    until: Utc | None
    recomputed: int
    failed: int
    #: 待重算行数是否达到上限
    is_truncated: bool
    limit: int
    started_at: Utc
    updated_at: Utc
    finished_at: Utc | None
    #: 失败时的错误信息
    error: str | None
    message: str
