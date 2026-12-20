"""定义台账历史回填任务的请求与响应数据模型。"""

import uuid

from platform_server.apps.dataset.protocols import BackfillStatus
from platform_server.apps.dataset.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)


class BackfillStartIn(InputModel):
    """历史回填请求参数，指定目标起止时间。"""

    since: Utc
    until: Utc


class BackfillJobOut(OutputModel):
    """历史回填任务对外状态，供发起与查询进度复用。"""

    table_id: uuid.UUID
    table_code: str
    status: BackfillStatus
    interval_ms: int
    #: 实际回填的时间区间（闭区间）
    since: Utc
    until: Utc
    #: 请求提交的原始时间区间
    requested_since: Utc
    requested_until: Utc
    is_clamped: bool
    #: 历史取数路径标识
    fast_path: str
    total_buckets: int
    done_buckets: int
    written_rows: int
    recomputed: int
    recompute_failed: int
    #: 待重算行数是否达到上限
    is_recompute_truncated: bool
    #: 当前已回填到的时间桶起点
    cursor: Utc | None
    started_at: Utc
    updated_at: Utc
    finished_at: Utc | None
    #: 失败时的错误信息
    error: str | None
    message: str
    #: 面向用户的状态补充说明
    notes: list[str]
