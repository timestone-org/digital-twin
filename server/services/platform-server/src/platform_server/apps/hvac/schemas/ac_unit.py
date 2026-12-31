"""定义空调机组管理相关的入参与出参数据模型。"""

import uuid
from dataclasses import dataclass

from pydantic import Field

from platform_server.apps.hvac.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    RoomRef,
    Utc,
    WorkshopRef,
)

MAX_RELOCATE_BATCH = 200  # 单次批量改派空调台数上限


@dataclass(frozen=True)
class AcUnitFilters:
    """空调列表查询过滤条件。"""

    keyword: str | None = None
    room_id: uuid.UUID | None = None
    workshop_id: uuid.UUID | None = None


class AcUnitOut(OutputModel):
    """空调机组详情及所属空间信息响应模型。"""

    id: uuid.UUID
    serial: str
    name: str
    room: RoomRef
    workshop: WorkshopRef
    created_at: Utc
    updated_at: Utc


class AcUnitCreateIn(InputModel):
    """创建空调机组的请求模型。"""

    serial: Label
    name: Label
    room_id: uuid.UUID


class AcUnitUpdateIn(InputModel):
    """更新空调机组的请求模型。"""

    serial: Label | None = None
    name: Label | None = None
    room_id: uuid.UUID | None = None


class AcUnitRelocateIn(InputModel):
    """批量改派空调所属房间的请求模型。"""

    ac_unit_ids: list[uuid.UUID] = Field(
        min_length=1, max_length=MAX_RELOCATE_BATCH
    )
    room_id: uuid.UUID


class AcUnitRelocateOut(OutputModel):
    """批量改派空调结果响应模型。"""

    moved_count: int
    room: RoomRef
    workshop: WorkshopRef
