"""验证素材删除提交后清理与三维模型替换孤儿修订对象回收契约。"""

import datetime as dt
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from integration.asset_fixtures import glb_bytes
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import run_after_commit_hooks
from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.assets import crud as asset_crud
from platform_server.apps.assets import keys as asset_keys
from platform_server.apps.assets.errors import AssetReplaceConflict
from platform_server.apps.assets.models import Asset
from platform_server.apps.assets.schemas.asset import ReplaceUploadIn
from platform_server.apps.assets.services import asset_service, replacement

ASSET_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000001")  # 测试素材标识
UPLOAD_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000002")  # 替换上传标识
NOW = dt.datetime(2026, 8, 25, 0, 0, tzinfo=dt.UTC)  # 固定测试时间
GLB = glb_bytes("safety regression")  # 示例三维模型字节


@dataclass
class _StubSession:
    """支持提交后钩子与回滚计数的异步会话替身。"""

    info: dict[str, object] = field(default_factory=dict[str, object])
    rollbacks: int = 0

    async def rollback(self) -> None:
        """记录回滚调用次数。"""
        self.rollbacks += 1


class _StubSessions:
    """按次产出独立异步会话替身的短事务工厂。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """创建会话并仅在无异常退出时触发提交后回调。"""
        stub = _StubSession()
        yield cast("AsyncSession", stub)
        await run_after_commit_hooks(cast("AsyncSession", stub))


def _model_asset() -> Asset:
    """构造测试用三维模型素材记录。"""
    return Asset(
        id=ASSET_ID,
        kind="model",
        name="pump.glb",
        content_type="model/gltf-binary",
        size_bytes=len(GLB),
        checksum="old-etag",
        created_at=NOW,
        created_by="tester",
    )


async def test_delete_asset_defers_object_cleanup_until_after_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除素材先删库且不回滚，仅在事务提交后清理对象存储。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    object_key = asset_keys.model_key(ASSET_ID)
    await store.put_bytes(object_key, GLB, content_type="model/gltf-binary")
    events: list[str] = []

    async def remove_variants(_session: object, asset_id: uuid.UUID) -> None:
        """记录压缩档删除顺序。Args: _session, asset_id。"""
        assert asset_id == ASSET_ID
        events.append("db:variant")

    async def remove_effects(_session: object, asset_id: uuid.UUID) -> None:
        """记录特效删除顺序。Args: _session, asset_id。"""
        assert asset_id == ASSET_ID
        events.append("db:effect")

    async def remove_asset(_session: object, asset_id: uuid.UUID) -> None:
        """记录主记录删除顺序。Args: _session, asset_id。"""
        assert asset_id == ASSET_ID
        events.append("db:asset")

    monkeypatch.setattr(
        asset_crud, "get", AsyncMock(return_value=_model_asset())
    )
    monkeypatch.setattr(
        asset_crud.asset_variant, "remove_for_asset", remove_variants
    )
    monkeypatch.setattr(
        asset_crud.asset_effect, "remove_for_asset", remove_effects
    )
    monkeypatch.setattr(asset_crud, "remove", remove_asset)

    stub = _StubSession()
    session = cast("AsyncSession", stub)
    await asset_service.delete_asset(session, store, ASSET_ID)

    assert stub.rollbacks == 0
    assert events == ["db:variant", "db:effect", "db:asset"]
    assert await store.stat(object_key) is not None

    await run_after_commit_hooks(session)
    assert await store.list_prefix(asset_keys.model_prefix(ASSET_ID)) == []


async def test_delete_asset_keeps_objects_when_db_delete_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据库删除失败时不清理对象存储。Args: monkeypatch。"""
    store = FakeObjectStore()
    object_key = asset_keys.model_key(ASSET_ID)
    await store.put_bytes(object_key, GLB, content_type="model/gltf-binary")
    monkeypatch.setattr(
        asset_crud, "get", AsyncMock(return_value=_model_asset())
    )
    monkeypatch.setattr(
        asset_crud.asset_variant, "remove_for_asset", AsyncMock()
    )
    monkeypatch.setattr(
        asset_crud.asset_effect, "remove_for_asset", AsyncMock()
    )
    monkeypatch.setattr(
        asset_crud, "remove", AsyncMock(side_effect=RuntimeError("db failed"))
    )

    stub = _StubSession()
    session = cast("AsyncSession", stub)
    with pytest.raises(RuntimeError, match="db failed"):
        await asset_service.delete_asset(session, store, ASSET_ID)

    await run_after_commit_hooks(session)
    assert await store.stat(object_key) is not None


async def test_delete_asset_after_commit_storage_failure_warns_without_raising(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证提交后对象清理失败仅记告警而不破坏删除结果。Args: monkeypatch。"""
    store = FakeObjectStore()
    monkeypatch.setattr(
        asset_crud, "get", AsyncMock(return_value=_model_asset())
    )
    monkeypatch.setattr(
        asset_crud.asset_variant, "remove_for_asset", AsyncMock()
    )
    monkeypatch.setattr(
        asset_crud.asset_effect, "remove_for_asset", AsyncMock()
    )
    monkeypatch.setattr(asset_crud, "remove", AsyncMock())
    monkeypatch.setattr(
        store,
        "delete_prefix",
        AsyncMock(side_effect=ObjectStoreError("s3 unavailable")),
    )
    warn = MagicMock()
    monkeypatch.setattr(asset_service._logger, "warning", warn)

    stub = _StubSession()
    session = cast("AsyncSession", stub)
    await asset_service.delete_asset(session, store, ASSET_ID)
    await run_after_commit_hooks(session)

    warn.assert_called_once()


async def test_replace_content_cleans_orphan_revision_on_conflict_and_db_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模型替换冲突或数据库异常时清理刚写入的孤儿修订对象。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    stage_key = asset_keys.replacement_key(ASSET_ID, UPLOAD_ID)
    await store.put_bytes(stage_key, GLB, content_type="model/gltf-binary")
    model = _model_asset()
    body = ReplaceUploadIn(upload_id=UPLOAD_ID, expected_checksum="old-etag")

    monkeypatch.setattr(asset_crud, "get", AsyncMock(return_value=model))
    monkeypatch.setattr(
        replacement, "switch_content", AsyncMock(return_value=False)
    )
    with pytest.raises(AssetReplaceConflict):
        await replacement.replace_content(
            _StubSessions(), store, ASSET_ID, body
        )

    assert await store.list_prefix(f"models/{ASSET_ID}/revisions/") == []
    assert await store.stat(stage_key) is not None

    monkeypatch.setattr(
        replacement, "switch_content", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        replacement,
        "request_recompression",
        AsyncMock(side_effect=RuntimeError("db down")),
    )
    with pytest.raises(RuntimeError, match="db down"):
        await replacement.replace_content(
            _StubSessions(), store, ASSET_ID, body
        )

    assert await store.list_prefix(f"models/{ASSET_ID}/revisions/") == []


async def test_replace_content_orphan_cleanup_failure_warns_and_rethrows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证孤儿修订对象删除失败仅记告警并原样重抛原异常。Args: monkeypatch。"""
    store = FakeObjectStore()
    stage_key = asset_keys.replacement_key(ASSET_ID, UPLOAD_ID)
    await store.put_bytes(stage_key, GLB, content_type="model/gltf-binary")
    monkeypatch.setattr(
        asset_crud, "get", AsyncMock(return_value=_model_asset())
    )
    monkeypatch.setattr(
        replacement, "switch_content", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(
        store,
        "delete",
        AsyncMock(side_effect=ObjectStoreError("delete failed")),
    )
    warn = MagicMock()
    monkeypatch.setattr(replacement._logger, "warning", warn)

    with pytest.raises(AssetReplaceConflict):
        await replacement.replace_content(
            _StubSessions(),
            store,
            ASSET_ID,
            ReplaceUploadIn(upload_id=UPLOAD_ID, expected_checksum="old-etag"),
        )

    warn.assert_called_once()


async def test_replace_content_skips_orphan_cleanup_on_idempotent_replay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证并发替换命中幂等重放时返回既有结果而不删除对象。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    stage_key = asset_keys.replacement_key(ASSET_ID, UPLOAD_ID)
    await store.put_bytes(stage_key, GLB, content_type="model/gltf-binary")
    model = _model_asset()

    async def switch_loses_race(*_args: object) -> bool:
        """模拟并发胜出方写入相同上传标识。Args: _args。"""
        model.content_upload_id = UPLOAD_ID
        return False

    delete_spy = AsyncMock()
    monkeypatch.setattr(asset_crud, "get", AsyncMock(return_value=model))
    monkeypatch.setattr(
        asset_crud.asset_variant, "list_for_asset", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        asset_crud.asset_effect, "count_for_asset", AsyncMock(return_value=0)
    )
    monkeypatch.setattr(replacement, "switch_content", switch_loses_race)
    monkeypatch.setattr(store, "delete", delete_spy)

    replayed = await replacement.replace_content(
        _StubSessions(),
        store,
        ASSET_ID,
        ReplaceUploadIn(upload_id=UPLOAD_ID, expected_checksum="old-etag"),
    )

    assert replayed.id == ASSET_ID
    delete_spy.assert_not_awaited()
