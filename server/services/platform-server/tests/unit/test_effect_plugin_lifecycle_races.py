"""验证特效插件状态机校验、并发导入与删除竞态契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.assets import keys
from platform_server.apps.assets.crud import effect_plugin as plugin_crud
from platform_server.apps.assets.errors import (
    AssetStoreUnavailable,
    EffectPluginConflict,
    EffectPluginInUse,
)
from platform_server.apps.assets.models.effect_plugin import (
    EffectPlugin,
    EffectPluginVersion,
)
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginManifestIn,
)
from platform_server.apps.assets.services import effect_plugin_service
from platform_server.apps.assets.services.effect_plugin_service import (
    PluginImportRequest,
    PluginRuntimeEnv,
    PluginStatusChange,
    change_plugin_version_status,
    delete_effect_plugin,
    delete_plugin_version,
    import_effect_plugin,
)
from platform_server.apps.assets.services.plugin_security import (
    ExtractedPluginFile,
    ValidatedPluginBundle,
)


class _DummySessions:
    """提供占位会话上下文的会话工厂测试桩。"""

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession, None]:
        """提供占位会话上下文。"""
        yield cast(AsyncSession, object())


def _sample_plugin(
    *,
    plugin_id: uuid.UUID,
    slug: str = "acme.demo",
    status: str = "published",
) -> EffectPlugin:
    """构造测试用特效插件实体。Args: plugin_id, slug, status。"""
    now = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)
    return EffectPlugin(
        id=plugin_id,
        slug=slug,
        name="演示插件",
        description="描述",
        category="fluid",
        source="uploaded",
        runtime="shader",
        status=status,
        latest_version="1.0.0",
        tags_json=["fluid"],
        thumbnail_path="",
        created_by="tester",
        created_at=now,
        updated_at=now,
    )


def _sample_version(
    plugin_id: uuid.UUID, *, version: str = "1.0.0", status: str = "published"
) -> EffectPluginVersion:
    """构造测试用插件版本实体。Args: plugin_id, version, status。"""
    now = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)
    return EffectPluginVersion(
        id=uuid.uuid4(),
        plugin_id=plugin_id,
        version=version,
        api_version=1,
        runtime="shader",
        status=status,
        entry_file="shader.json",
        package_size_bytes=128,
        checksum="a" * 64,
        manifest_json={"slug": "acme.demo", "version": version},
        files_json=[
            {
                "path": "shader.json",
                "size_bytes": 128,
                "content_type": "application/json",
                "sha256": "b" * 64,
            }
        ],
        release_notes="",
        published_at=now if status == "published" else None,
        created_by="tester",
        created_at=now,
        updated_at=now,
    )


def _sample_bundle(slug: str) -> ValidatedPluginBundle:
    """构造通过校验的示例插件包对象。Args: slug。"""
    manifest = EffectPluginManifestIn(
        apiVersion=1,
        slug=slug,
        name="并发插件",
        version="1.0.0",
        category="fluid",
        runtime="shader",
        entry="shader.json",
    )
    payload = b'{"ok":true}'
    file_item = ExtractedPluginFile(
        path="shader.json",
        payload=payload,
        content_type="application/json",
        sha256="b" * 64,
    )
    return ValidatedPluginBundle(
        manifest=manifest,
        manifest_payload=cast(dict[str, Any], manifest.model_dump()),
        files=(file_item,),
        warnings=(),
        checksum="c" * 64,
        package_size_bytes=len(payload),
    )


@pytest.mark.parametrize("initial_status", ["draft", "disabled"])
async def test_deprecate_rejects_unpublished_versions_and_aggregates_status(
    monkeypatch: pytest.MonkeyPatch, initial_status: str
) -> None:
    """验证未发布版本不可弃用且主表状态按优先级聚合。

    Args: monkeypatch, initial_status。
    """
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000601")
    plugin = _sample_plugin(plugin_id=plugin_id, status=initial_status)
    ver = _sample_version(plugin_id, version="1.0.0", status=initial_status)
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(plugin_crud, "get_version", AsyncMock(return_value=ver))

    with pytest.raises(EffectPluginConflict, match="只有已发布"):
        await change_plugin_version_status(
            session,
            PluginStatusChange(
                plugin_id=plugin_id,
                version="1.0.0",
                target_status="deprecated",
                actor="tester",
            ),
            public_base="/oss/",
        )
    assert ver.status == initial_status

    draft_v = _sample_version(plugin_id, version="2.0.0", status="draft")
    dep_v = _sample_version(plugin_id, version="1.0.0", status="deprecated")
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=draft_v)
    )
    monkeypatch.setattr(
        plugin_crud,
        "list_versions",
        AsyncMock(return_value=[draft_v, dep_v]),
    )
    monkeypatch.setattr(
        plugin_crud, "count_references_by_versions", AsyncMock(return_value={})
    )
    out = await change_plugin_version_status(
        session,
        PluginStatusChange(
            plugin_id=plugin_id,
            version="2.0.0",
            target_status="disabled",
            actor="tester",
        ),
        public_base="/oss/",
    )
    assert out.status == "disabled"
    assert plugin.status == "deprecated"


async def test_concurrent_duplicate_import_keeps_winner_s3_and_returns_409(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证并发重复导入冲突时保留胜出对象并返回冲突。Args: monkeypatch。"""
    store = FakeObjectStore()
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000602")
    winner_key = keys.effect_plugin_public_key(
        plugin_id, "1.0.0", "shader.json"
    )
    await store.put_bytes(
        winner_key, b'{"winner":true}', content_type="application/json"
    )
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )
    existing = _sample_plugin(plugin_id=plugin_id, slug="acme.race")
    bundle = _sample_bundle("acme.race")
    monkeypatch.setattr(
        effect_plugin_service, "validate_plugin_archive", lambda _raw: bundle
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin_by_slug", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        plugin_crud,
        "insert_version",
        AsyncMock(
            side_effect=IntegrityError("insert", {}, Exception("duplicate"))
        ),
    )

    with pytest.raises(EffectPluginConflict, match="已存在"):
        await import_effect_plugin(
            env,
            PluginImportRequest(
                archive_bytes=b"zip",
                actor="loser",
                should_auto_publish=True,
            ),
        )
    assert await store.stat(winner_key) is not None


async def test_delete_fk_restrict_preserves_s3_objects_and_returns_409(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除受引用约束拦截时保留存储对象并返回冲突。Args: monkeypatch。"""
    store = FakeObjectStore()
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000603")
    pub_key = keys.effect_plugin_public_key(plugin_id, "1.0.0", "shader.json")
    await store.put_bytes(
        pub_key, b'{"live":true}', content_type="application/json"
    )
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )
    plugin = _sample_plugin(plugin_id=plugin_id)
    ver = _sample_version(plugin_id, version="1.0.0")
    fk_err = IntegrityError("delete", {}, Exception("foreign key violation"))

    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(plugin_crud, "get_version", AsyncMock(return_value=ver))
    monkeypatch.setattr(
        plugin_crud, "list_version_references", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        plugin_crud, "remove_version", AsyncMock(side_effect=fk_err)
    )
    with pytest.raises(EffectPluginInUse, match="模型特效引用"):
        await delete_plugin_version(env, plugin_id, "1.0.0", actor="tester")
    assert await store.stat(pub_key) is not None

    monkeypatch.setattr(
        plugin_crud, "list_plugin_references", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[ver])
    )
    monkeypatch.setattr(
        plugin_crud, "remove_plugin", AsyncMock(side_effect=fk_err)
    )
    with pytest.raises(EffectPluginInUse, match="模型特效引用"):
        await delete_effect_plugin(env, plugin_id, actor="tester")
    assert await store.stat(pub_key) is not None


async def test_import_upload_failure_cleans_s3_and_rolls_back_reserved_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证导入上传失败时清理对象并回滚占位记录。Args: monkeypatch。"""
    store = FakeObjectStore()
    monkeypatch.setattr(
        store,
        "put_bytes",
        AsyncMock(side_effect=ObjectStoreError("s3 write failed")),
    )
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )
    bundle = _sample_bundle("acme.new-fail")
    monkeypatch.setattr(
        effect_plugin_service, "validate_plugin_archive", lambda _raw: bundle
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin_by_slug", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(plugin_crud, "insert_plugin", AsyncMock())
    monkeypatch.setattr(plugin_crud, "insert_version", AsyncMock())
    remove_version_mock = AsyncMock()
    remove_plugin_mock = AsyncMock()
    monkeypatch.setattr(plugin_crud, "remove_version", remove_version_mock)
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(plugin_crud, "remove_plugin", remove_plugin_mock)

    with pytest.raises(AssetStoreUnavailable):
        await import_effect_plugin(
            env,
            PluginImportRequest(
                archive_bytes=b"zip",
                actor="tester",
                should_auto_publish=False,
            ),
        )
    assert remove_version_mock.await_count == 1
    assert remove_plugin_mock.await_count == 1
