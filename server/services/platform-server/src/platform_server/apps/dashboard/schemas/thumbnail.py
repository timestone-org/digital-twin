"""定义大屏缩略图相关的入参与出参模型。"""

import uuid

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

DATA_URL_PREFIX = "data:image/"  # 图片 Data URL 前缀
_RASTER_DATA_URL_PATTERN = (  # 允许的位图 Data URL 校验正则
    r"^data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$"
)
_MIN_DATA_CHARS = len("data:image/png;base64,") + 1  # 合法位图最小字符数


class ThumbnailOut(OutputModel):
    """定义大屏缩略图出参。"""

    dashboard_id: uuid.UUID
    data: str
    updated_at: Utc


class ThumbnailPutIn(InputModel):
    """定义替换大屏缩略图的请求参数。"""

    data: str = Field(
        min_length=_MIN_DATA_CHARS, pattern=_RASTER_DATA_URL_PATTERN
    )
