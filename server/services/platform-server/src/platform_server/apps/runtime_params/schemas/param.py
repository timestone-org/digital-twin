"""运行参数查询与更新的数据结构定义。"""

from pydantic import Field

from platform_server.apps.runtime_params.catalog import (
    Number,
    ParamDanger,
    ParamKind,
    ParamTier,
    ParamValue,
)
from platform_server.apps.runtime_params.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)


class RuntimeParamOut(OutputModel):
    """单项运行参数的元数据与当前状态。"""

    section: str
    key: str
    env_name: str
    write_code: str
    label: str
    hint: str
    kind: ParamKind
    unit: str
    step: Number
    minimum: Number
    maximum: Number
    tier: ParamTier
    danger: ParamDanger | None
    value: ParamValue
    default_value: ParamValue
    previous_value: ParamValue | None
    is_overridden: bool
    updated_at: Utc | None
    updated_by: str | None
    updated_by_name: str | None = None


class RuntimeParamWriteIn(InputModel):
    """分组运行参数的批量更新请求，未包含的参数保持不变。"""

    values: dict[str, ParamValue] = Field(min_length=1)
