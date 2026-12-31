"""管理列表游标的范围绑定及稳定分页。"""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime
from typing import Protocol

from lib.errors import ValidationFailed
from lib.web import CursorPage, Page, decode_cursor, encode_cursor
from platform_server.apps.modeling.schemas.management import (
    ManagementCursor,
    ManagementListQuery,
    VersionListQuery,
)


class CursorItem(Protocol):
    """定义支持游标分页锚点提取的列表条目协议。"""

    @property
    def id(self) -> uuid.UUID:
        """返回条目的唯一标识。"""
        ...

    @property
    def created_at(self) -> datetime:
        """返回条目的创建时间。"""
        ...


def query_fingerprint(query: ManagementListQuery, resource: str) -> str:
    """计算资源类型与过滤条件对应的查询指纹。Args: query, resource。"""
    excluded = {"page", "size", "after", "limit", "pagination"}
    if isinstance(query, VersionListQuery):
        if query.folder_id is None:
            excluded.add("folder_id")
        if not query.is_unfiled:
            excluded.add("is_unfiled")
    payload = query.model_dump_json(exclude=excluded)
    return hashlib.sha256(f"{resource}:{payload}".encode()).hexdigest()


def read_cursor(
    query: ManagementListQuery, resource: str
) -> ManagementCursor | None:
    """解析并校验分页游标与当前查询范围是否匹配。Args: query, resource。"""
    if query.after is None:
        return None
    try:
        payload = decode_cursor(query.after)
        if payload.get("scope") != query_fingerprint(query, resource):
            raise ValueError("scope")
        moment = datetime.fromisoformat(payload["created_at"])
        if moment.utcoffset() is None:
            raise ValueError("timezone")
        return ManagementCursor(moment, uuid.UUID(payload["id"]))
    except (ValueError, KeyError) as error:
        raise ValidationFailed(
            "游标无效或查询条件已改变，请从首页读取"
        ) from error


def cursor_page[ItemT: CursorItem](
    items: list[ItemT],
    query: ManagementListQuery,
    resource: str,
) -> CursorPage[ItemT]:
    """按游标模式截取单页条目并编码续页游标。

    Args: items, query, resource。
    """
    has_more = len(items) > query.limit
    selected = items[: query.limit]
    next_cursor = None
    if has_more:
        final = selected[-1]
        next_cursor = encode_cursor(
            {
                "scope": query_fingerprint(query, resource),
                "created_at": final.created_at.isoformat(
                    timespec="microseconds"
                ),
                "id": str(final.id),
            }
        )
    return CursorPage(items=selected, next=next_cursor, has_more=has_more)


def paginate[ItemT: CursorItem](
    items: list[ItemT],
    total: int,
    query: ManagementListQuery,
    resource: str,
) -> Page[ItemT] | CursorPage[ItemT]:
    """按查询模式返回页码分页或游标分页结果。

    Args: items, total, query, resource。
    """
    if query.pagination == "page":
        return Page(items=items, page=query.page, size=query.size, total=total)
    return cursor_page(items, query, resource)
