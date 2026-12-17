"""报告内嵌图片的安全上传与只读读取。

图片存入对象存储 `reports/images/`，编辑器正文只保存轻量 URL/键，避免 base64
撑爆模板 1 MB 体积上限；Word 生成时由 worker 从对象存储安全读取并嵌入。
"""

import io
import re
import uuid
from dataclasses import dataclass

from PIL import Image, UnidentifiedImageError

from lib.objectstore import ObjectStore
from platform_server.apps.report.errors import ReportInvalid, ReportNotFound
from platform_server.apps.report.schemas.jobs import ReportAssetUploadOut
from platform_server.settings import API_PREFIX

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGE_DIMENSION = 8192
MAX_IMAGE_PIXELS = 25_000_000
ASSET_PREFIX = "reports/images/"
_KEY_PATTERN = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
    r"\.(png|jpg|jpeg|gif|webp)$"
)
_FORMAT_MAP: dict[str, tuple[str, str]] = {
    "PNG": ("png", "image/png"),
    "JPEG": ("jpg", "image/jpeg"),
    "GIF": ("gif", "image/gif"),
    "WEBP": ("webp", "image/webp"),
}
_EXT_MEDIA: dict[str, str] = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
}


@dataclass(frozen=True)
class LoadedAsset:
    """对象存储中读出的已校验图片字节与媒体类型。"""

    payload: bytes
    content_type: str


def is_valid_asset_key(asset_key: str) -> bool:
    """判断图片键是否符合安全白名单格式。Args: asset_key。"""
    return bool(_KEY_PATTERN.fullmatch(asset_key))


def extract_asset_key(src: str) -> str | None:
    """从编辑器图片 src 提取报告图片键，非法或外链返回 None。Args: src。"""
    cleaned = src.strip().split("?", 1)[0].split("#", 1)[0]
    marker = f"{API_PREFIX}/report-assets/"
    if marker not in cleaned:
        return None
    candidate = cleaned.split(marker, 1)[1].strip("/")
    return candidate if is_valid_asset_key(candidate) else None


def validate_image_bytes(payload: bytes) -> tuple[str, str, int, int]:
    """校验图片大小、格式与像素边界，返回 (ext, content_type, width, height)。

    Args: payload。
    """
    if not payload:
        raise ReportInvalid("图片文件不能为空")
    if len(payload) > MAX_IMAGE_BYTES:
        raise ReportInvalid("图片大小不能超过 5 MB")
    try:
        with Image.open(io.BytesIO(payload)) as img:
            fmt = (img.format or "").upper()
            if fmt not in _FORMAT_MAP:
                raise ReportInvalid("仅支持 PNG、JPEG、GIF 或 WEBP 图片")
            width, height = img.size
            if (
                width <= 0
                or height <= 0
                or width > MAX_IMAGE_DIMENSION
                or height > MAX_IMAGE_DIMENSION
                or width * height > MAX_IMAGE_PIXELS
            ):
                raise ReportInvalid("图片分辨率超过安全上限")
            img.verify()
    except ReportInvalid:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as error:
        raise ReportInvalid("图片文件损坏或不受支持") from error
    ext, content_type = _FORMAT_MAP[fmt]
    return ext, content_type, width, height


async def upload_image(
    store: ObjectStore, payload: bytes
) -> ReportAssetUploadOut:
    """校验并将图片存入对象存储。Args: store, payload。"""
    ext, content_type, width, height = validate_image_bytes(payload)
    asset_key = f"{uuid.uuid4()}.{ext}"
    object_key = f"{ASSET_PREFIX}{asset_key}"
    await store.put_bytes(object_key, payload, content_type=content_type)
    return ReportAssetUploadOut(
        asset_key=asset_key,
        url=f"{API_PREFIX}/report-assets/{asset_key}",
        content_type=content_type,
        size_bytes=len(payload),
        width_px=width,
        height_px=height,
    )


async def load_image(store: ObjectStore, asset_key: str) -> LoadedAsset:
    """按白名单键读取图片字节流。Args: store, asset_key。"""
    if not is_valid_asset_key(asset_key):
        raise ReportNotFound("图片资源不存在")
    object_key = f"{ASSET_PREFIX}{asset_key}"
    if await store.stat(object_key) is None:
        raise ReportNotFound("图片资源不存在")
    payload = await store.get_bytes(object_key)
    ext = asset_key.rsplit(".", 1)[-1]
    return LoadedAsset(
        payload=payload,
        content_type=_EXT_MEDIA.get(ext, "application/octet-stream"),
    )
