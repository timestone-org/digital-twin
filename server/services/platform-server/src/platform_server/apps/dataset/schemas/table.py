"""定义台账管理的请求与响应数据模型。"""

import uuid

from pydantic import Field

from platform_server.apps.dataset.models import (
    MAX_INTERVAL_MS,
    MIN_INTERVAL_MS,
)
from platform_server.apps.dataset.protocols import CollectMode
from platform_server.apps.dataset.schemas.column import ColumnOut
from platform_server.apps.dataset.schemas.common import (
    InputModel,
    Label,
    Note,
    OutputModel,
    TableCode,
    UpdateModel,
    Utc,
)

DEFAULT_INTERVAL_MS = 60_000  # 默认采集桶宽（毫秒）
MAX_RETENTION_DAYS = 36_500  # 最大数据保留天数


class TableSummaryOut(OutputModel):
    """台账列表摘要响应模型，包含列数量而不含列明细。"""

    id: uuid.UUID
    code: str
    name: str
    description: str | None
    collect_mode: CollectMode
    collect_interval_ms: int
    # 为空表示永久保留
    retention_days: int | None
    # 最近已完成采集的时间桶起点
    last_collected_ts: Utc | None
    is_enabled: bool
    column_count: int
    created_at: Utc
    updated_at: Utc


class TableOut(TableSummaryOut):
    """台账详情响应模型，包含完整列定义。"""

    columns: list[ColumnOut]


class TableCreateIn(InputModel):
    """新建台账请求模型。"""

    code: TableCode
    name: Label
    description: Note | None = None
    collect_mode: CollectMode = "manual"
    collect_interval_ms: int = Field(
        default=DEFAULT_INTERVAL_MS, ge=MIN_INTERVAL_MS, le=MAX_INTERVAL_MS
    )
    # 留空表示永久保留
    retention_days: int | None = Field(
        default=None, ge=1, le=MAX_RETENTION_DAYS
    )
    is_enabled: bool = True


class TableUpdateIn(UpdateModel):
    """更新台账请求模型，未提供的字段保持不变。"""

    NON_NULLABLE = frozenset(  # 不允许置空的字段名
        {"name", "collect_mode", "collect_interval_ms", "is_enabled"}
    )

    name: Label | None = None
    description: Note | None = None
    collect_mode: CollectMode | None = None
    collect_interval_ms: int | None = Field(
        default=None, ge=MIN_INTERVAL_MS, le=MAX_INTERVAL_MS
    )
    # 置空表示改为永久保留
    retention_days: int | None = Field(
        default=None, ge=1, le=MAX_RETENTION_DAYS
    )
    is_enabled: bool | None = None
