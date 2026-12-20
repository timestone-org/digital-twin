"""验证页码分页与游标分页的偏移计算、编解码及畸形输入拒绝契约。

游标形状见 docs/agents/api-contract.md §5.1–§5.2：时序集合不返回 total。
"""

from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from lib.errors.base import ValidationFailed
from lib.web import (
    MAX_OFFSET,
    MAX_PAGE,
    CursorPage,
    Page,
    PageParams,
    decode_cursor,
    encode_cursor,
    page_params,
)
from lib.web.pagination import DEFAULT_CURSOR_LIMIT, MAX_PAGE_SIZE

ANCHOR = {"ts": "2026-08-12T00:00:00.000Z"}  # 示例游标锚点
ANCHOR_CURSOR = "eyJ0cyI6IjIwMjYtMDgtMTJUMDA6MDA6MDAuMDAwWiJ9"  # 示例游标串


def test_page_params_turn_a_page_number_into_an_offset() -> None:
    """验证页码与每页大小能正确换算为偏移量。"""
    assert PageParams(page=3, size=20).offset == 40


def test_page_params_start_at_the_first_row() -> None:
    """验证第一页对应的偏移量为零。"""
    assert PageParams(page=1, size=20).offset == 0


def test_cursor_limit_shares_the_page_size_ceiling() -> None:
    """验证游标默认条数与最大页大小常量取值。"""
    assert (DEFAULT_CURSOR_LIMIT, MAX_PAGE_SIZE) == (100, 200)


def test_cursor_page_carries_no_total() -> None:
    """验证游标分页结果不包含 total 字段。"""
    page = CursorPage[str](items=["a"], next=ANCHOR_CURSOR, has_more=True)
    assert set(page.model_dump()) == {"items", "next", "has_more"}


def test_page_still_carries_a_total() -> None:
    """验证页码分页结果保留 total 字段。"""
    page = Page[str](items=[], page=1, size=20, total=0)
    assert page.model_dump() == {
        "items": [],
        "page": 1,
        "size": 20,
        "total": 0,
    }


def test_encode_cursor_is_url_safe_base64_of_compact_json() -> None:
    """验证游标编码结果符合预期格式。"""
    assert encode_cursor(ANCHOR) == ANCHOR_CURSOR


def test_decode_cursor_reads_back_what_encode_wrote() -> None:
    """验证游标解码能还原编码前的锚点。"""
    assert decode_cursor(ANCHOR_CURSOR) == ANCHOR


def test_decode_cursor_accepts_an_empty_anchor() -> None:
    """验证空锚点游标可正常解码为空字典。"""
    assert decode_cursor("e30=") == {}


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "!!!",
        "中文",
        "bm90IGpzb24gYXQgYWxs",
        "WzEsIDJd",
        "eyJ0cyI6IDF9",
        "eyJ0cyI6ICJ4IiwgIm4iOiBudWxsfQ==",
    ],
    ids=[
        "empty",
        "not-base64",
        "not-ascii",
        "not-json",
        "json-array",
        "number-value",
        "null-value",
    ],
)
def test_decode_cursor_rejects_anything_malformed(raw: str) -> None:
    """验证畸形游标输入会被拒绝。

    Args: raw。
    """
    with pytest.raises(ValidationFailed):
        decode_cursor(raw)


def test_rejected_cursor_points_at_the_after_parameter() -> None:
    """验证畸形游标错误会定位到 after 参数并返回 400。"""
    with pytest.raises(ValidationFailed) as caught:
        decode_cursor("!!!")
    assert [(item.field, item.code) for item in caught.value.details] == [
        ("after", "invalid_cursor")
    ]
    assert caught.value.http_status == 400


def test_page_params_caps_page_below_int32_offset_overflow() -> None:
    """验证页码参数上限可避免偏移量溢出并拒绝越界请求。"""
    assert (MAX_PAGE - 1) * MAX_PAGE_SIZE < 2**31
    assert MAX_OFFSET < 2**31
    app = FastAPI()

    @app.get("/items")
    def _items(
        params: Annotated[PageParams, Depends(page_params)],
    ) -> dict[str, int]:
        """返回解析后的分页参数与偏移量。

        Args: params。
        """
        return {
            "page": params.page,
            "size": params.size,
            "offset": params.offset,
        }

    client = TestClient(app)
    assert (
        client.get(f"/items?page={MAX_PAGE}&size={MAX_PAGE_SIZE}").status_code
        == 200
    )
    assert (
        client.get(
            f"/items?page={MAX_PAGE + 1}&size={MAX_PAGE_SIZE}"
        ).status_code
        == 422
    )
    assert (
        client.get("/items?page=1000000000000000000&size=200").status_code
        == 422
    )
