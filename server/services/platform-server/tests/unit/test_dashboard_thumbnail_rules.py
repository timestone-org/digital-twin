"""校验大屏缩略图的体积限制与 data URL 格式校验契约。"""

import pytest
from pydantic import ValidationError

from platform_server.apps.dashboard.errors import ThumbnailTooLarge
from platform_server.apps.dashboard.models.thumbnail import (
    MAX_THUMBNAIL_CHARS,
)
from platform_server.apps.dashboard.schemas.thumbnail import (
    DATA_URL_PREFIX,
    ThumbnailPutIn,
)
from platform_server.apps.dashboard.services.thumbnail_service import (
    require_within_limit,
)

SAMPLE = f"{DATA_URL_PREFIX}png;base64,AAAA"  # 示例缩略图 data URL
_PNG_PREFIX = f"{DATA_URL_PREFIX}png;base64,"  # PNG data URL 前缀


def data_url_of(total_chars: int) -> str:
    """构造指定总长度的 PNG data URL。

    Args: total_chars。
    """
    return _PNG_PREFIX + "A" * (total_chars - len(_PNG_PREFIX))


def test_a_thumbnail_at_the_limit_is_accepted() -> None:
    """验证恰好达到长度上限的缩略图可通过校验。"""
    exact = data_url_of(MAX_THUMBNAIL_CHARS)
    require_within_limit(exact)
    assert ThumbnailPutIn(data=exact).data == exact


def test_a_thumbnail_one_character_over_the_limit_is_refused() -> None:
    """验证超出长度上限的缩略图会被拒绝。"""
    with pytest.raises(ThumbnailTooLarge):
        require_within_limit(data_url_of(MAX_THUMBNAIL_CHARS + 1))


def test_the_refusal_maps_to_payload_too_large() -> None:
    """验证缩略图超限异常映射为 HTTP 413 状态码。"""
    assert ThumbnailTooLarge.http_status == 413


def test_a_data_url_is_accepted() -> None:
    """验证合法图片 data URL 可通过输入模型校验。"""
    assert ThumbnailPutIn(data=SAMPLE).data == SAMPLE


def test_a_remote_address_is_refused() -> None:
    """验证远程 HTTP URL 缩略图会被拒绝。"""
    with pytest.raises(ValidationError):
        ThumbnailPutIn(data="https://example.invalid/shot.png")


def test_a_non_image_data_url_is_refused() -> None:
    """验证非图片类型的 data URL 会被拒绝。"""
    with pytest.raises(ValidationError):
        ThumbnailPutIn(data="data:text/html;base64,AAAA")


def test_an_empty_payload_is_refused() -> None:
    """验证空字符串缩略图会被拒绝。"""
    with pytest.raises(ValidationError):
        ThumbnailPutIn(data="")


def test_an_unknown_field_is_refused() -> None:
    """验证包含未知字段的缩略图输入会被拒绝。"""
    with pytest.raises(ValidationError):
        ThumbnailPutIn.model_validate({"data": SAMPLE, "width": 320})


@pytest.mark.parametrize(
    "bad_data",
    [
        'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        "data:image/x",
        "data:image/png;base64,not valid base64!!!",
    ],
)
def test_svg_and_malformed_image_data_urls_are_refused(bad_data: str) -> None:
    """验证拒绝 SVG 与畸形图片 data URL。

    Args: bad_data。
    """
    with pytest.raises(ValidationError):
        ThumbnailPutIn(data=bad_data)


@pytest.mark.parametrize(
    "good_data",
    [
        "data:image/png;base64,AAAA",
        "data:image/jpeg;base64,/9j/4AAQ",
        "data:image/webp;base64,UklGRg==",
    ],
)
def test_raster_base64_thumbnails_are_accepted(good_data: str) -> None:
    """验证支持 PNG、JPEG、WEBP 位图 base64 缩略图。

    Args: good_data。
    """
    assert ThumbnailPutIn(data=good_data).data == good_data
