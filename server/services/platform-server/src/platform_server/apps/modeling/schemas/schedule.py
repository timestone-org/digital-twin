"""定义定时重训配置与运行水位的请求和响应契约。"""

import uuid

from pydantic import AwareDatetime, Field

from platform_server.apps.modeling.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)


class ModelingScheduleIn(InputModel):
    """更新定时重训规则的请求契约，含并发修订校验。"""

    is_enabled: bool
    interval_minutes: int = Field(default=1440, ge=5, le=525600)
    should_auto_publish: bool = Field(default=False, alias="auto_publish")
    first_run_at: AwareDatetime | None = None
    expected_revision: int = Field(ge=0)


class ModelingScheduleOut(OutputModel):
    """工作流定时重训配置及最近执行状态契约。"""

    pipeline_id: uuid.UUID
    is_enabled: bool = False
    interval_minutes: int = 1440
    should_auto_publish: bool = Field(default=False, alias="auto_publish")
    next_run_at: Utc | None = None
    last_run_at: Utc | None = None
    last_run_id: uuid.UUID | None = None
    last_error: str | None = None
    revision: int = 0
    updated_at: Utc | None = None
