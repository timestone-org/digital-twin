"""提供页码分页与游标分页的参数解析、响应模型及游标编解码能力。"""

import json
from base64 import urlsafe_b64decode, urlsafe_b64encode
from collections.abc import Mapping
from dataclasses import dataclass
from typing import cast

from fastapi import Query
from pydantic import BaseModel

from lib.errors.base import FieldError, ValidationFailed

DEFAULT_PAGE_SIZE = 20  # 默认页码分页大小
MAX_PAGE_SIZE = 200  # 单页最大记录数
MAX_PAGE = 100_000  # 允许的最大页码
MAX_OFFSET = MAX_PAGE * MAX_PAGE_SIZE  # 允许的最大查询偏移量
DEFAULT_CURSOR_LIMIT = 100  # 默认游标分页条数
CURSOR_FIELD = "after"  # 游标错误字段名


@dataclass(frozen=True)
class PageParams:
    """表示页码分页查询的页码与页大小参数。"""

    page: int
    size: int

    @property
    def offset(self) -> int:
        """计算当前页码对应的记录偏移量。"""
        return (self.page - 1) * self.size


@dataclass(frozen=True)
class CursorParams:
    """表示游标分页查询的条数上限与不透明游标参数。"""

    limit: int
    after: str | None


class Page[ItemT](BaseModel):
    """表示页码分页的集合响应模型。"""

    items: list[ItemT]
    page: int
    size: int
    total: int


class CursorPage[ItemT](BaseModel):
    """表示游标分页的集合响应模型。"""

    items: list[ItemT]
    next: str | None
    has_more: bool


def page_params(
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    size: int = Query(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE),
) -> PageParams:
    """解析并校验页码分页查询参数。

    Args: page, size。
    """
    return PageParams(page=page, size=size)


def cursor_params(
    limit: int = Query(default=DEFAULT_CURSOR_LIMIT, ge=1, le=MAX_PAGE_SIZE),
    after: str | None = Query(default=None),
) -> CursorParams:
    """解析并校验游标分页查询参数。

    Args: limit, after。
    """
    return CursorParams(limit=limit, after=after)


def encode_cursor(payload: Mapping[str, str]) -> str:
    """将翻页锚点映射编码为不透明游标字符串。

    Args: payload。
    """
    compact = json.dumps(
        dict(payload), ensure_ascii=False, separators=(",", ":")
    )
    return urlsafe_b64encode(compact.encode("utf-8")).decode("ascii")


def decode_cursor(raw: str) -> dict[str, str]:
    """将不透明游标字符串解码为翻页锚点映射。

    Args: raw。
    """
    try:
        payload = json.loads(urlsafe_b64decode(raw.encode("ascii")))
    except (ValueError, TypeError) as error:
        raise _cursor_rejected() from error
    entries = _as_text_map(payload)
    if entries is None:
        raise _cursor_rejected()
    return entries


def _as_text_map(payload: object) -> dict[str, str] | None:
    """校验并将解码对象收敛为字符串键值映射。

    Args: payload。
    """
    if not isinstance(payload, dict):
        return None
    entries: dict[str, str] = {}
    for key, value in cast(dict[object, object], payload).items():
        if not isinstance(key, str) or not isinstance(value, str):
            return None
        entries[key] = value
    return entries


def _cursor_rejected() -> ValidationFailed:
    """构造游标格式非法时的校验异常。"""
    return ValidationFailed(
        "游标不可解析",
        details=(
            FieldError(
                field=CURSOR_FIELD,
                code="invalid_cursor",
                message="游标不可解析，请从上一页响应里原样带回",
            ),
        ),
    )
