"""定义点位管理相关的请求与响应模型及常量。"""

import uuid

from pydantic import Field

from collectwire import DataType
from platform_server.apps.collect.models import MIN_INTERVAL_MS
from platform_server.apps.collect.schemas.common import (
    MAX_INT4,
    Address,
    InputModel,
    Label,
    OutputModel,
    PointCode,
    UpdateModel,
    Utc,
)

MAX_BATCH = 200  # 单次批量建点数量上限
MAX_DELETE_BATCH = 200  # 单次批量删点数量上限
DEFAULT_ARCHIVE_MAX_INTERVAL_MS = 60_000  # 默认归档心跳间隔（毫秒）

CHECK_PASSED = "passed"  # 寻址校验通过
CHECK_REJECTED = "rejected"  # 寻址校验被拒绝
CHECK_UNVERIFIED = "unverified"  # 寻址未完成校验


class PointOut(OutputModel):
    """点位信息响应模型。"""

    id: uuid.UUID
    source_id: uuid.UUID
    node_key: str
    code: str
    name: str
    description: str | None = None
    address: str
    data_type: DataType
    unit: str | None
    sampling_interval_ms: int
    deadband: float
    archive_enabled: bool
    archive_max_interval_ms: int
    archive_retention_days: int | None
    created_at: Utc
    updated_at: Utc


class PointItemIn(InputModel):
    """批量建点中的单个点位请求项。"""

    code: PointCode
    name: Label
    description: str | None = Field(default=None, max_length=1000)
    address: Address
    data_type: DataType = Field(
        default="float",
        description=(
            "S7 与 Modbus TCP 省略时按地址的解码类型填写；"
            "其他协议默认 float。"
        ),
    )
    unit: str | None = Field(default=None, max_length=32)
    sampling_interval_ms: int = Field(
        default=1000, ge=MIN_INTERVAL_MS, le=MAX_INT4
    )
    deadband: float = Field(default=0.0, ge=0.0, allow_inf_nan=False)
    archive_enabled: bool = True
    archive_max_interval_ms: int = Field(
        default=DEFAULT_ARCHIVE_MAX_INTERVAL_MS, gt=0, le=MAX_INT4
    )
    archive_retention_days: int | None = Field(default=None, gt=0, le=MAX_INT4)


class PointCreateIn(InputModel):
    """批量创建点位请求模型。"""

    source_id: uuid.UUID
    items: list[PointItemIn] = Field(min_length=1, max_length=MAX_BATCH)


class PointUpdateIn(UpdateModel):
    """更新单个点位请求模型。"""

    NON_NULLABLE = frozenset(  # 不允许置空的字段名集合
        {
            "name",
            "address",
            "data_type",
            "sampling_interval_ms",
            "deadband",
            "archive_enabled",
            "archive_max_interval_ms",
        }
    )

    name: Label | None = None
    description: str | None = Field(default=None, max_length=1000)
    address: Address | None = None
    data_type: DataType | None = None
    unit: str | None = Field(default=None, max_length=32)
    sampling_interval_ms: int | None = Field(
        default=None, ge=MIN_INTERVAL_MS, le=MAX_INT4
    )
    deadband: float | None = Field(default=None, ge=0.0, allow_inf_nan=False)
    archive_enabled: bool | None = None
    archive_max_interval_ms: int | None = Field(default=None, gt=0, le=MAX_INT4)
    archive_retention_days: int | None = Field(default=None, gt=0, le=MAX_INT4)


class PointDeleteIn(InputModel):
    """批量删除点位请求模型。"""

    point_ids: list[uuid.UUID] = Field(
        min_length=1, max_length=MAX_DELETE_BATCH
    )
    is_forced: bool = False


class AddressCheckOut(OutputModel):
    """单条寻址串校验结果响应模型。"""

    address: str
    status: str
    detail: str | None


class PointBatchOut(OutputModel):
    """批量创建点位结果响应模型。"""

    items: list[PointOut]
    address_checks: list[AddressCheckOut]


class PointSavedOut(OutputModel):
    """更新点位结果响应模型。"""

    point: PointOut
    address_check: AddressCheckOut | None
