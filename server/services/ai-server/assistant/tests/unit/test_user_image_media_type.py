"""验证用户贴图按实际内容重写媒体类型而非沿用声明值。"""

import base64

from ai_assistant.apps.chat.api import advance as advance_api
from ai_assistant.apps.chat.schemas.advance import AdvanceIn

# 示例 PNG 数据载荷
PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 32).decode("ascii")


def _checked(*uris: str) -> list[str]:
    """构造包含指定贴图的回合输入并返回校验后的图片列表。

    Args: uris。
    """
    payload = AdvanceIn(
        surface_kind="dashboard-editor", user_text="看图", user_images=[*uris]
    )
    return advance_api._checked_images(  # pyright: ignore[reportPrivateUsage]
        payload
    )


def test_a_mislabelled_picture_goes_out_with_its_real_type() -> None:
    """验证声明类型与实际格式不符的图片会按真实类型输出。"""
    assert _checked(f"data:image/gif;base64,{PNG}") == [
        f"data:image/png;base64,{PNG}"
    ]


def test_a_correctly_labelled_picture_is_untouched() -> None:
    """验证声明类型与实际格式一致的图片保持原样。"""
    uri = f"data:image/png;base64,{PNG}"
    assert _checked(uri) == [uri]


def test_the_checked_images_are_what_the_turn_receives() -> None:
    """验证回合输入接收的是校验重写后的图片列表。"""
    payload = AdvanceIn(
        surface_kind="dashboard-editor",
        user_text="看图",
        user_images=[f"data:text/html;base64,{PNG}"],
    )
    got = advance_api._to_input(  # pyright: ignore[reportPrivateUsage]
        payload,
        advance_api._checked_images(  # pyright: ignore[reportPrivateUsage]
            payload
        ),
        [],
    )
    assert got.user_images == [f"data:image/png;base64,{PNG}"]
