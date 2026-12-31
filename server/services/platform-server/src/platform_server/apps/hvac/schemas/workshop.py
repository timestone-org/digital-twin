"""定义车间管理相关的入参与出参数据模型。"""

import uuid

from platform_server.apps.hvac.schemas.common import (
    InputModel,
    Label,
    OutputModel,
    Utc,
)


class WorkshopOut(OutputModel):
    """车间详情及房间与空调数量响应模型。"""

    id: uuid.UUID
    name: str
    room_count: int
    ac_unit_count: int
    created_at: Utc
    updated_at: Utc


class WorkshopCreateIn(InputModel):
    """创建车间的请求模型。"""

    name: Label


class WorkshopUpdateIn(InputModel):
    """更新车间的请求模型。"""

    name: Label | None = None
