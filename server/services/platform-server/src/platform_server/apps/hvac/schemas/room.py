"""定义房间管理相关的入参与出参数据模型。"""

import uuid

from platform_server.apps.hvac.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    Utc,
    WorkshopRef,
)


class RoomOut(OutputModel):
    """房间详情及空调数量响应模型。"""

    id: uuid.UUID
    name: str
    workshop: WorkshopRef
    ac_unit_count: int
    created_at: Utc
    updated_at: Utc


class RoomCreateIn(InputModel):
    """创建房间的请求模型。"""

    workshop_id: uuid.UUID
    name: Label


class RoomUpdateIn(InputModel):
    """更新房间的请求模型。"""

    name: Label | None = None
    workshop_id: uuid.UUID | None = None
