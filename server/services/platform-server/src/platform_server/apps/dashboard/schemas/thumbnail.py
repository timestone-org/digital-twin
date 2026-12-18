"""缩略图的入参与出参。"""

import uuid

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

# 只收内联位图。⚠ 不收远程地址与 SVG：缩略图会被渲染进工作台卡片，
# 限定 PNG/JPEG/WEBP 的 base64 编码位图，避免主动内容与畸形串落库
DATA_URL_PREFIX = "data:image/"
_RASTER_DATA_URL_PATTERN = (
    r"^data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$"
)
# 至少要有最短合法位图前缀加有效编码
_MIN_DATA_CHARS = len("data:image/png;base64,") + 1


class ThumbnailOut(OutputModel):
    """一张大屏的缩略图。"""

    dashboard_id: uuid.UUID
    data: str
    updated_at: Utc


class ThumbnailPutIn(InputModel):
    """整张替换缩略图。

    ⚠ 这里**不**限上限长度：超限的口径是 413，而 pydantic 的 `max_length`
    回的是 422。体积闸因此在 service 层，见 `thumbnail_service`。
    """

    data: str = Field(
        min_length=_MIN_DATA_CHARS, pattern=_RASTER_DATA_URL_PATTERN
    )
