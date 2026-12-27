"""验证特效插件状态机校验、并发导入与删除竞态契约。"""

from __future__ import annotations

import base64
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
    EffectPluginArchiveInvalid,
    EffectPluginConflict,
    EffectPluginInUse,
    EffectPluginNotFound,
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
    publish_plugin_version,
    upload_effect_plugin_thumbnail,
)
from platform_server.apps.assets.services.plugin_security import (
    ExtractedPluginFile,
    ValidatedPluginBundle,
)


class _DummySessions:
    """提供占位会话上下文并统计事务开启次数的会话工厂测试桩。"""

    def __init__(self, session: AsyncSession | None = None) -> None:
        """初始化测试会话工厂。Args: session。"""
        self._session = session or AsyncMock(spec=AsyncSession)
        self.opened = 0

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession, None]:
        """提供占位会话上下文并累加事务计数。"""
        self.opened += 1
        yield self._session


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


async def test_delete_effect_plugin_uses_two_root_prefix_cleanups(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证整包删除按暂存根与公开根两次前缀清理全部版本与封面。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000604")
    v1 = _sample_version(plugin_id, version="1.0.0", status="published")
    v2 = _sample_version(plugin_id, version="2.0.0", status="draft")
    v1_pub = keys.effect_plugin_public_key(plugin_id, "1.0.0", "shader.json")
    v2_stg = keys.effect_plugin_staging_key(plugin_id, "2.0.0", "shader.json")
    cover = keys.effect_plugin_thumbnail_key(plugin_id, "png")
    await store.put_bytes(v1_pub, b"{}", content_type="application/json")
    await store.put_bytes(v2_stg, b"{}", content_type="application/json")
    await store.put_bytes(cover, b"\x89PNG\r\n\x1a\n", content_type="image/png")

    deleted_prefixes: list[str] = []
    real_delete_prefix = store.delete_prefix

    async def spy_delete_prefix(prefix: str) -> int:
        """记录删除前缀并透传到假存储。Args: prefix。"""
        deleted_prefixes.append(prefix)
        return await real_delete_prefix(prefix)

    monkeypatch.setattr(store, "delete_prefix", spy_delete_prefix)
    monkeypatch.setattr(
        plugin_crud,
        "get_plugin",
        AsyncMock(return_value=_sample_plugin(plugin_id=plugin_id)),
    )
    monkeypatch.setattr(
        plugin_crud, "list_plugin_references", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[v2, v1])
    )
    monkeypatch.setattr(plugin_crud, "remove_plugin", AsyncMock())
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )
    await delete_effect_plugin(env, plugin_id, actor="tester")
    assert deleted_prefixes == [
        keys.effect_plugin_staging_root(plugin_id),
        keys.effect_plugin_prefix(plugin_id),
    ]
    assert await store.stat(v1_pub) is None
    assert await store.stat(v2_stg) is None
    assert await store.stat(cover) is None


async def test_publish_noop_and_version_switch_close_in_single_tx(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重复发布走单事务只读快路径，多发布版切换单事务更新摘要。

    Args: monkeypatch。
    """
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000605")
    v1 = _sample_version(plugin_id, version="1.0.0", status="published")
    v2 = _sample_version(plugin_id, version="2.0.0", status="published")
    plugin = _sample_plugin(plugin_id=plugin_id, status="published")
    plugin.latest_version = "2.0.0"

    session = AsyncMock(spec=AsyncSession)
    sessions = _DummySessions(session)
    store = FakeObjectStore()
    env = PluginRuntimeEnv(
        sessions=sessions, store=store, public_base="/oss/", esm_enabled=True
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(plugin_crud, "get_version", AsyncMock(return_value=v2))
    list_versions_spy = AsyncMock(return_value=[v2, v1])
    monkeypatch.setattr(plugin_crud, "list_versions", list_versions_spy)
    monkeypatch.setattr(
        plugin_crud,
        "count_references_by_versions",
        AsyncMock(return_value={v2.id: 3, v1.id: 1}),
    )

    same = await publish_plugin_version(env, plugin_id, "2.0.0", actor="tester")
    assert same.version == "2.0.0"
    assert same.reference_count == 3
    assert sessions.opened == 1
    assert list_versions_spy.await_count == 0
    assert session.flush.await_count == 0

    monkeypatch.setattr(plugin_crud, "get_version", AsyncMock(return_value=v1))
    switched = await publish_plugin_version(
        env, plugin_id, "1.0.0", actor="tester"
    )
    assert switched.version == "1.0.0"
    assert switched.reference_count == 1
    assert plugin.latest_version == "1.0.0"
    assert sessions.opened == 2
    assert list_versions_spy.await_count == 1
    assert session.flush.await_count == 1
    assert session.refresh.await_count == 1


async def test_import_new_draft_preserves_long_notes_and_skips_extra_flush(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新插件草稿导入保留超过 500 字说明并跳过冗余摘要回写。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    session = AsyncMock(spec=AsyncSession)
    sessions = _DummySessions(session)
    env = PluginRuntimeEnv(
        sessions=sessions, store=store, public_base="/oss/", esm_enabled=True
    )
    bundle = _sample_bundle("acme.long-notes")
    recorded_notes: list[str] = []
    created_plugin: list[EffectPlugin] = []
    created_ver: list[EffectPluginVersion] = []

    async def fake_insert_plugin(
        _session: AsyncSession, data: plugin_crud.PluginCreateData
    ) -> EffectPlugin:
        """捕获新插件记录。Args: _session, data。"""
        row = _sample_plugin(
            plugin_id=data.plugin_id, slug=data.slug, status=data.status
        )
        created_plugin.append(row)
        return row

    async def fake_insert_version(
        _session: AsyncSession, data: plugin_crud.PluginVersionWriteData
    ) -> EffectPluginVersion:
        """捕获新版本记录及发布说明。Args: _session, data。"""
        recorded_notes.append(data.release_notes)
        row = _sample_version(
            data.plugin_id, version=data.version, status=data.status
        )
        row.release_notes = data.release_notes
        created_ver.append(row)
        return row

    monkeypatch.setattr(
        effect_plugin_service, "validate_plugin_archive", lambda _raw: bundle
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin_by_slug", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(plugin_crud, "insert_plugin", fake_insert_plugin)
    monkeypatch.setattr(plugin_crud, "insert_version", fake_insert_version)
    monkeypatch.setattr(
        plugin_crud,
        "get_plugin",
        AsyncMock(side_effect=lambda _s, _pid: created_plugin[0]),
    )
    monkeypatch.setattr(
        plugin_crud,
        "get_version",
        AsyncMock(side_effect=lambda _s, _pid, _v: created_ver[0]),
    )
    monkeypatch.setattr(
        plugin_crud,
        "list_versions",
        AsyncMock(side_effect=lambda _s, _pid: [created_ver[0]]),
    )
    long_notes = "说" * 750
    result = await import_effect_plugin(
        env,
        PluginImportRequest(
            archive_bytes=b"zip",
            actor="tester",
            should_auto_publish=False,
            release_notes=f"  {long_notes}  ",
        ),
    )
    assert recorded_notes == [long_notes]
    assert result.version.release_notes == long_notes
    assert session.flush.await_count == 0
    assert session.refresh.await_count == 0

    monkeypatch.setattr(plugin_crud, "get_plugin", AsyncMock(return_value=None))
    monkeypatch.setattr(plugin_crud, "remove_version", AsyncMock())
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(plugin_crud, "remove_plugin", AsyncMock())
    with pytest.raises(EffectPluginNotFound):
        await import_effect_plugin(
            env,
            PluginImportRequest(archive_bytes=b"zip", actor="tester"),
        )


async def test_import_draft_into_existing_empty_plugin_syncs_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证向已有空版本插件导入草稿版本时同步主表摘要并刷新记录。

    Args: monkeypatch。
    """
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000607")
    existing = _sample_plugin(
        plugin_id=plugin_id, slug="acme.empty-parent", status="disabled"
    )
    existing.name = "旧名称"
    existing.latest_version = "0.1.0"
    existing.runtime = "declarative"
    existing.thumbnail_path = "old.png"
    manifest = EffectPluginManifestIn(
        apiVersion=1,
        slug="acme.empty-parent",
        name="新版草稿",
        version="2.0.0",
        category="thermal",
        runtime="shader",
        entry="shader.json",
        thumbnail="new.png",
    )
    file_item = ExtractedPluginFile(
        path="shader.json",
        payload=b'{"ok":true}',
        content_type="application/json",
        sha256="b" * 64,
    )
    bundle = ValidatedPluginBundle(
        manifest=manifest,
        manifest_payload=manifest.model_dump(
            mode="json", by_alias=True, exclude_none=True
        ),
        files=(file_item,),
        warnings=(),
        checksum="c" * 64,
        package_size_bytes=11,
    )
    inserted_ver: list[EffectPluginVersion] = []

    async def fake_insert_version(
        _session: AsyncSession, data: plugin_crud.PluginVersionWriteData
    ) -> EffectPluginVersion:
        """构造并返回新插入的草稿版本记录。Args: _session, data。"""
        row = _sample_version(
            data.plugin_id, version=data.version, status=data.status
        )
        row.runtime = data.runtime
        row.manifest_json = data.manifest_json
        inserted_ver.append(row)
        return row

    session = AsyncMock(spec=AsyncSession)
    env = PluginRuntimeEnv(
        sessions=_DummySessions(session),
        store=FakeObjectStore(),
        public_base="/oss/",
        esm_enabled=True,
    )
    monkeypatch.setattr(
        effect_plugin_service, "validate_plugin_archive", lambda _raw: bundle
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin_by_slug", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        plugin_crud,
        "get_version",
        AsyncMock(
            side_effect=lambda _s, _pid, _v: (
                inserted_ver[0] if inserted_ver else None
            )
        ),
    )
    monkeypatch.setattr(plugin_crud, "insert_version", fake_insert_version)
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        plugin_crud,
        "list_versions",
        AsyncMock(side_effect=lambda _s, _pid: [inserted_ver[0]]),
    )

    result = await import_effect_plugin(
        env,
        PluginImportRequest(
            archive_bytes=b"zip",
            actor="tester",
            should_auto_publish=False,
        ),
    )
    assert existing.latest_version == "2.0.0"
    assert existing.name == "新版草稿"
    assert existing.runtime == "shader"
    assert existing.thumbnail_path == "new.png"
    assert existing.status == "draft"
    assert result.plugin.latest_version == "2.0.0"
    assert session.flush.await_count == 1
    assert session.refresh.await_count == 1


async def test_thumbnail_upload_rejects_bad_magic_and_accepts_valid_webp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证封面上传通过共享魔数校验拦截伪造头并接受合法 WebP。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000606")
    plugin = _sample_plugin(plugin_id=plugin_id)
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )
    bad_b64 = base64.b64encode(b"not-webp-data").decode("ascii")
    with pytest.raises(EffectPluginArchiveInvalid, match="文件头校验失败"):
        await upload_effect_plugin_thumbnail(
            env, plugin_id, f"data:image/webp;base64,{bad_b64}", actor="tester"
        )

    valid_webp = b"RIFF\x18\x00\x00\x00WEBP" + b"\x00" * 16
    good_b64 = base64.b64encode(valid_webp).decode("ascii")
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        plugin_crud, "count_references_by_versions", AsyncMock(return_value={})
    )
    saved = await upload_effect_plugin_thumbnail(
        env, plugin_id, f"data:image/webp;base64,{good_b64}", actor="tester"
    )
    assert saved.thumbnail_url == (
        f"/oss/{keys.effect_plugin_thumbnail_key(plugin_id, 'webp')}"
    )
