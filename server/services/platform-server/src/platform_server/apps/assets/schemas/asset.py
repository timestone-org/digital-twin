"""定义素材管理接口的请求与响应数据模型。"""

import uuid

from pydantic import Field

from platform_server.apps.assets.schemas.common import (
    AssetKind,
    AssetName,
    ContentType,
    InputModel,
    OutputModel,
    Utc,
)


class AssetVariantOut(OutputModel):
    """表示模型素材某一档压缩产物的响应模型。"""

    variant: str
    label: str
    hint: str
    status: str
    size_bytes: int | None
    checksum: str | None
    error: str


class AssetOut(OutputModel):
    """表示单个素材的响应模型。"""

    id: uuid.UUID
    ref: str
    kind: str
    name: str
    content_type: str
    size_bytes: int
    checksum: str
    created_at: Utc
    created_by: str
    variants: list[AssetVariantOut] = Field(
        default_factory=list[AssetVariantOut]
    )
    effect_count: int = 0


class AssetKindOut(OutputModel):
    """表示单类素材上传限制信息的响应模型。"""

    kind: str
    label: str
    content_types: list[str]
    max_bytes: int


class UploadTicketOut(OutputModel):
    """表示素材直传凭证的响应模型。"""

    asset_id: uuid.UUID
    url: str
    fields: dict[str, str]
    expires_seconds: int


class PresignUploadIn(InputModel):
    """表示申请素材直传凭证的请求模型。"""

    kind: AssetKind
    content_type: ContentType
    size_bytes: int = Field(gt=0)


class FinalizeUploadIn(InputModel):
    """表示确认素材直传完成的请求模型。"""

    name: AssetName


class AssetUpdateIn(InputModel):
    """表示更新素材显示名的请求模型。"""

    name: AssetName


class ReplaceUploadIn(InputModel):
    """表示确认替换素材内容的请求模型。"""

    upload_id: uuid.UUID
    expected_checksum: str = Field(min_length=1, max_length=256)
