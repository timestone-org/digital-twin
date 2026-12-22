"""提供遵循 ADR-0023 状态归属的受控限时浏览器草稿桥接服务（DT-17）。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from pydantic import JsonValue
from sqlalchemy.ext.asyncio import AsyncSession

from lib.cache import CacheLike
from lib.errors import Conflict, NotFound, PermissionDenied
from lib.logging import get_logger
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.schemas.p2_runtime import (
    DraftBridgeOpenIn,
    DraftBridgeOut,
    DraftBridgeRevokeOut,
    DraftBridgeScope,
    DraftBridgeSyncIn,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)

_logger = get_logger("platform.dashboard.draft_bridge")
_KEY_PREFIX = "platform:dashboard:draft-bridge"  # 草稿桥接缓存键前缀


def _cache_key(dashboard_id: uuid.UUID, bridge_id: uuid.UUID) -> str:
    """生成限定大屏与会话标识的草稿桥接缓存键。

    Args: dashboard_id, bridge_id。
    """
    return f"{_KEY_PREFIX}:{dashboard_id}:{bridge_id}"


def _parse_iso(raw: object) -> datetime:
    """将 ISO8601 字符串解析为 UTC datetime。Args: raw。"""
    return datetime.fromisoformat(str(raw)).astimezone(UTC)


def _to_out(record: dict[str, Any], *, saved_version: int) -> DraftBridgeOut:
    """将缓存中的桥接记录组装为带并发冲突标注的出参。

    Args: record, saved_version。
    """
    base_version = int(record["base_version"])
    return DraftBridgeOut(
        bridge_id=uuid.UUID(str(record["bridge_id"])),
        dashboard_id=uuid.UUID(str(record["dashboard_id"])),
        owner_id=uuid.UUID(str(record["owner_id"])),
        tab_id=str(record["tab_id"]),
        scope=cast(DraftBridgeScope, str(record["scope"])),
        base_version=base_version,
        saved_version=saved_version,
        has_concurrent_save_conflict=saved_version != base_version,
        revision=int(record["revision"]),
        is_dirty=bool(record["is_dirty"]),
        undo_depth=int(record["undo_depth"]),
        redo_depth=int(record["redo_depth"]),
        selected_node_ids=[
            str(item)
            for item in cast(
                list[object], record.get("selected_node_ids") or []
            )
        ],
        draft_document=cast(
            dict[str, JsonValue], record.get("draft_document") or {}
        ),
        created_at=_parse_iso(record["created_at"]),
        updated_at=_parse_iso(record["updated_at"]),
        expires_at=_parse_iso(record["expires_at"]),
    )


async def _load_active_record(
    cache: CacheLike,
    *,
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    caller_id: uuid.UUID,
) -> dict[str, Any]:
    """读取并校验草稿桥接记录的存活期与归属权限。

    Args: cache, dashboard_id, bridge_id, caller_id。
    """
    raw = await cache.get_json(_cache_key(dashboard_id, bridge_id))
    if not isinstance(raw, dict):
        raise NotFound("草稿桥接会话已过期、已撤销或不存在")
    record = cast(dict[str, Any], raw)
    expires_at = _parse_iso(record["expires_at"])
    if expires_at <= datetime.now(UTC):
        await cache.delete(_cache_key(dashboard_id, bridge_id))
        raise NotFound("草稿桥接会话已过期，请重新在浏览器显式授权")
    if uuid.UUID(str(record["owner_id"])) != caller_id:
        raise PermissionDenied("无权访问其他账号授权的浏览器草稿桥接会话")
    return record


async def open_draft_bridge(
    session: AsyncSession,
    cache: CacheLike,
    *,
    dashboard_id: uuid.UUID,
    payload: DraftBridgeOpenIn,
    caller_id: uuid.UUID,
) -> DraftBridgeOut:
    """为当前浏览器标签页开启显式限时草稿桥接，严禁自动保存已存文档。

    Args: session, cache, dashboard_id, payload, caller_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    bridge_id = uuid7()
    now = datetime.now(UTC)
    expires_at = now + timedelta(seconds=payload.ttl_seconds)
    record: dict[str, Any] = {
        "bridge_id": str(bridge_id),
        "dashboard_id": str(dashboard.id),
        "owner_id": str(caller_id),
        "tab_id": payload.tab_id,
        "scope": payload.scope,
        "base_version": payload.base_version,
        "revision": 1,
        "is_dirty": payload.is_dirty,
        "undo_depth": payload.undo_depth,
        "redo_depth": payload.redo_depth,
        "selected_node_ids": list(payload.selected_node_ids),
        "draft_document": dict(payload.draft_document),
        "created_at": now.isoformat(),
        "updated_at": now.isoformat(),
        "expires_at": expires_at.isoformat(),
    }
    await cache.set_json(
        _cache_key(dashboard.id, bridge_id),
        record,
        ttl_s=payload.ttl_seconds,
    )
    _logger.info(
        "dashboard_draft_bridge_opened",
        "已显式开启限定标签页的浏览器草稿桥接",
        dashboard_id=str(dashboard.id),
        bridge_id=str(bridge_id),
        ttl_seconds=payload.ttl_seconds,
    )
    return _to_out(record, saved_version=dashboard.row_version)


async def sync_draft_bridge(
    session: AsyncSession,
    cache: CacheLike,
    *,
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    payload: DraftBridgeSyncIn,
    caller_id: uuid.UUID,
) -> DraftBridgeOut:
    """仅允许原授权标签页同步草稿与撤销栈深度，切标签即拒绝。

    Args: session, cache, dashboard_id, bridge_id, payload, caller_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    record = await _load_active_record(
        cache,
        dashboard_id=dashboard.id,
        bridge_id=bridge_id,
        caller_id=caller_id,
    )
    if str(record["tab_id"]) != payload.tab_id:
        raise Conflict("浏览器标签页已切换，拒绝写入非授权标签页草稿")
    now = datetime.now(UTC)
    remaining_s = max(
        1, int((_parse_iso(record["expires_at"]) - now).total_seconds())
    )
    updated: dict[str, Any] = {
        **record,
        "base_version": payload.base_version,
        "revision": int(record["revision"]) + 1,
        "is_dirty": payload.is_dirty,
        "undo_depth": payload.undo_depth,
        "redo_depth": payload.redo_depth,
        "selected_node_ids": list(payload.selected_node_ids),
        "draft_document": dict(payload.draft_document),
        "updated_at": now.isoformat(),
    }
    await cache.set_json(
        _cache_key(dashboard.id, bridge_id), updated, ttl_s=remaining_s
    )
    return _to_out(updated, saved_version=dashboard.row_version)


async def read_draft_bridge(
    session: AsyncSession,
    cache: CacheLike,
    *,
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    caller_id: uuid.UUID,
    expected_tab_id: str | None = None,
) -> DraftBridgeOut:
    """只读读取受控浏览器草稿快照并比对数据库最新版本号。

    Args: session, cache, dashboard_id, bridge_id, caller_id, expected_tab_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    record = await _load_active_record(
        cache,
        dashboard_id=dashboard.id,
        bridge_id=bridge_id,
        caller_id=caller_id,
    )
    if expected_tab_id is not None and str(record["tab_id"]) != expected_tab_id:
        raise Conflict("目标标签页与当前授权草稿桥接不匹配")
    return _to_out(record, saved_version=dashboard.row_version)


async def revoke_draft_bridge(
    session: AsyncSession,
    cache: CacheLike,
    *,
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    caller_id: uuid.UUID,
) -> DraftBridgeRevokeOut:
    """立即撤销指定草稿桥接授权并清除缓存快照。

    Args: session, cache, dashboard_id, bridge_id, caller_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    await _load_active_record(
        cache,
        dashboard_id=dashboard.id,
        bridge_id=bridge_id,
        caller_id=caller_id,
    )
    await cache.delete(_cache_key(dashboard.id, bridge_id))
    _logger.info(
        "dashboard_draft_bridge_revoked",
        "已撤销浏览器草稿桥接授权",
        dashboard_id=str(dashboard.id),
        bridge_id=str(bridge_id),
    )
    return DraftBridgeRevokeOut(
        bridge_id=bridge_id, dashboard_id=dashboard.id, is_revoked=True
    )
