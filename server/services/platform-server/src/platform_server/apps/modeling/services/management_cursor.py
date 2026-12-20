"""管理列表游标的范围绑定及稳定分页。"""

import hashlib
import uuid
from datetime import datetime

from pydantic import BaseModel

from lib.errors import ValidationFailed
from lib.web import CursorPage, Page, decode_cursor, encode_cursor
from platform_server.apps.modeling.schemas.management import (
    ManagementCursor,
    ManagementListQuery,
    VersionListQuery,
)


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


def paginate[ItemT: BaseModel](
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
    has_more = len(items) > query.limit
    selected = items[: query.limit]
    next_cursor = None
    if has_more and selected:
        final = selected[-1]
        moment = getattr(final, "created_at", None)
        identity = getattr(final, "id", None)
        if not isinstance(moment, datetime) or not isinstance(
            identity, uuid.UUID
        ):
            raise ValueError("游标条目缺少时间与标识")
        next_cursor = encode_cursor(
            {
                "scope": query_fingerprint(query, resource),
                "created_at": moment.isoformat(timespec="microseconds"),
                "id": str(identity),
            }
        )
    return CursorPage(items=selected, next=next_cursor, has_more=has_more)
