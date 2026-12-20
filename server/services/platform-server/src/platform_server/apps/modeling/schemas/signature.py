"""定义已部署模型公开输入输出签名的响应契约。"""

from typing import Literal

from pydantic import ConfigDict, Field

from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas.common import OutputModel


class OpenModelMissingPolicyOut(OutputModel):
    """模型推理输入缺值处理策略契约。"""

    on_missing: Literal["reject", "fitted_default"]
    on_null: Literal["return_null", "fitted_default"]


class OpenModelInputOut(OutputModel):
    """模型调用单行输入字段契约。"""

    model_config = ConfigDict(extra="allow")

    key: str = Field(description="请求行中的字段名，保持签名中的顺序")
    label: str = ""
    unit: str = ""
    dtype: str = Field(default="number", description="训练入口的类型元信息")
    is_required: bool = True
    default_on_missing: float | None = None
    missing_policy: OpenModelMissingPolicyOut | None = None


class OpenModelDerivedOut(OutputModel):
    """推理阶段自动生成的字段契约。"""

    model_config = ConfigDict(extra="allow")

    key: str
    by: str = ""
    label: str = ""


class OpenModelOutputOut(OutputModel):
    """固定模型版本的输出字段契约。"""

    model_config = ConfigDict(extra="allow")

    task: ModelTask
    key: str = ""
    label: str = ""
    unit: str = ""
    dtype: str = ""


class OpenModelFixedDataPeriodOut(OutputModel):
    """固定时长数据周期契约。"""

    kind: Literal["fixed"]
    interval_ms: int = Field(gt=0, description="每行输入代表的数据周期，毫秒")
    calendar_unit: None = None
    timezone: None = None


class OpenModelCalendarDataPeriodOut(OutputModel):
    """按业务时区计算的日历数据周期契约。"""

    kind: Literal["calendar"]
    interval_ms: None = None
    calendar_unit: Literal["day", "month"]
    timezone: str = Field(min_length=1, description="日历周期的 IANA 业务时区")


class OpenModelSignatureOut(OutputModel):
    """模型公开签名与推荐调用路径契约。"""

    model_config = ConfigDict(extra="allow")

    task: ModelTask
    invoke_url: str = Field(description="此任务的同源 POST 调用路径")
    timestamp_key: Literal["__ts__"] | None = Field(
        description="需要逐行时间时为 __ts__，否则为 null"
    )
    format_version: str | None = None
    is_timestamp_required: bool = Field(
        default=False, alias="requires_timestamp"
    )
    data_period: (
        OpenModelFixedDataPeriodOut | OpenModelCalendarDataPeriodOut | None
    ) = Field(
        default=None,
        description="冻结的输入数据周期；未知为 null，与调用频率无关",
    )
    inputs: list[OpenModelInputOut]
    derived: list[OpenModelDerivedOut] = Field(
        default_factory=list[OpenModelDerivedOut]
    )
    output: OpenModelOutputOut
