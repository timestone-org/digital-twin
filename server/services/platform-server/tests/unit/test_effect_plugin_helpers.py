"""特效插件 Schema、对象键、展示转换器与服务辅助函数的单元测试。"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from fastapi.routing import APIRoute
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets.api import effect_plugins as plugin_api
from platform_server.apps.assets.crud import effect_plugin as plugin_crud
from platform_server.apps.assets.deps import get_object_store
from platform_server.apps.assets.errors import (
    AssetNotFound,
    AssetStoreUnavailable,
    EffectPluginArchiveInvalid,
    EffectPluginBuiltinProtected,
    EffectPluginNotFound,
    ModelEffectInvalid,
    ModelEffectNotFound,
)
from platform_server.apps.assets.models.asset import Asset
from platform_server.apps.assets.models.asset_effect import AssetModelEffect
from platform_server.apps.assets.models.effect_plugin import (
    EffectPlugin,
    EffectPluginVersion,
)
from platform_server.apps.assets.schemas.effect import (
    ModelEffectCreateIn,
    ModelEffectDefinitionIn,
    ModelEffectUpdateIn,
)
from platform_server.apps.assets.schemas.effect_plugin import (
    ConfigFieldSpec,
    ConfigSchemaSpec,
    EffectPluginManifestIn,
)
from platform_server.apps.assets.services import (
    effect_plugin_service,
    model_effect,
)
from platform_server.apps.assets.services.effect_plugin_presenter import (
    present_plugin,
    present_version,
    public_base_url,
    with_slash,
)
from platform_server.apps.assets.services.effect_plugin_service import (
    PluginImportRequest,
    PluginRuntimeEnv,
    delete_plugin_version,
    import_effect_plugin,
    publish_plugin_version,
    read_plugin_bundle_file,
)
from platform_server.apps.assets.services.plugin_security import (
    ExtractedPluginFile,
    ValidatedPluginBundle,
    has_valid_image_magic,
)


class _DummySessions:
    """单元测试专用的轻量短事务会话工厂。"""

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession, None]:
        """提供占位会话上下文。"""
        yield cast(AsyncSession, object())


def _sample_plugin(
    *,
    plugin_id: uuid.UUID | None = None,
    slug: str = "acme.demo",
    source: str = "uploaded",
    runtime: str = "shader",
    status: str = "published",
    latest_version: str = "1.0.0",
    thumbnail_path: str = "",
) -> EffectPlugin:
    """构造测试用特效插件实体。

    Args: plugin_id, slug, source, runtime, status, latest_version,
    thumbnail_path。
    """
    now = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)
    return EffectPlugin(
        id=plugin_id or uuid.UUID("0192f0aa-0000-7000-8000-000000000101"),
        slug=slug,
        name="演示插件",
        description="描述",
        category="fluid",
        source=source,
        runtime=runtime,
        status=status,
        latest_version=latest_version,
        tags_json=["fluid"],
        thumbnail_path=thumbnail_path,
        created_by="tester",
        created_at=now,
        updated_at=now,
    )


def _sample_version(
    plugin_id: uuid.UUID,
    *,
    version_id: uuid.UUID | None = None,
    version: str = "1.0.0",
    runtime: str = "shader",
    status: str = "published",
    entry_file: str = "shader.json",
    files_json: list[dict[str, Any]] | None = None,
) -> EffectPluginVersion:
    """构造测试用插件版本实体。

    Args: plugin_id, version_id, version, runtime, status, entry_file,
    files_json。
    """
    now = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)
    return EffectPluginVersion(
        id=version_id or uuid.UUID("0192f0aa-0000-7000-8000-000000000201"),
        plugin_id=plugin_id,
        version=version,
        api_version=1,
        runtime=runtime,
        status=status,
        entry_file=entry_file,
        package_size_bytes=256,
        checksum="abc123",
        manifest_json={"slug": "acme.demo", "version": version},
        files_json=files_json or [],
        release_notes="notes",
        published_at=now if status == "published" else None,
        created_by="tester",
        created_at=now,
        updated_at=now,
    )


def _sample_asset(asset_id: uuid.UUID, *, kind: str = "model") -> Asset:
    """构造测试用资产实体。Args: asset_id, kind。"""
    now = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)
    return Asset(
        id=asset_id,
        kind=kind,
        name="pump.glb" if kind == "model" else "logo.png",
        content_type="model/gltf-binary" if kind == "model" else "image/png",
        size_bytes=12,
        checksum="abc",
        created_by="tester",
        created_at=now,
        updated_at=now,
    )


def test_effect_plugin_schema_validators_reject_invalid_specs() -> None:
    """验证配置字段与架构校验器拒绝非法定义。"""
    with pytest.raises(ValidationError, match="options"):
        ConfigFieldSpec.model_validate(
            {"key": "mode", "label": "模式", "type": "select"}
        )

    valid_select = ConfigFieldSpec.model_validate(
        {
            "key": "mode",
            "label": "模式",
            "type": "select",
            "options": [{"value": "a", "label": "A"}],
        }
    )
    assert len(valid_select.options) == 1

    with pytest.raises(ValidationError, match="itemFields"):
        ConfigFieldSpec.model_validate(
            {"key": "items", "label": "列表", "type": "list"}
        )

    list_field = ConfigFieldSpec.model_validate(
        {
            "key": "items",
            "label": "列表",
            "type": "list",
            "itemFields": [{"key": "title", "label": "标题", "type": "string"}],
        }
    )
    assert len(list_field.item_fields) == 1

    with pytest.raises(ValidationError, match="min 不能大于 max"):
        ConfigFieldSpec.model_validate(
            {
                "key": "speed",
                "label": "速度",
                "type": "number",
                "min": 10.0,
                "max": 2.0,
            }
        )

    with pytest.raises(ValidationError, match="配置分组标识重复"):
        ConfigSchemaSpec.model_validate(
            {
                "groups": [
                    {"key": "base", "label": "基础"},
                    {"key": "base", "label": "重复"},
                ]
            }
        )

    with pytest.raises(ValidationError, match="配置字段标识重复"):
        ConfigSchemaSpec.model_validate(
            {
                "fields": [
                    {"key": "color", "label": "颜色", "type": "color"},
                    {"key": "color", "label": "重复", "type": "color"},
                ]
            }
        )


def test_effect_plugin_manifest_rejects_duplicate_keys_and_bad_tags() -> None:
    """验证插件清单校验拒绝重复标识与非法标签。"""
    base: dict[str, Any] = {
        "apiVersion": 1,
        "slug": "acme.demo",
        "name": "插件",
        "version": "1.0.0",
        "category": "fluid",
        "runtime": "shader",
        "entry": "shader.json",
    }
    with pytest.raises(ValidationError, match="变量标识重复"):
        EffectPluginManifestIn.model_validate(
            {
                **base,
                "variables": [
                    {"key": "dup", "label": "变量1"},
                    {"key": "dup", "label": "变量2"},
                ],
            }
        )
    with pytest.raises(ValidationError, match="预设标识重复"):
        EffectPluginManifestIn.model_validate(
            {
                **base,
                "presets": [
                    {"key": "p1", "label": "预设1"},
                    {"key": "p1", "label": "预设2"},
                ],
            }
        )
    with pytest.raises(ValidationError, match="标签长度"):
        EffectPluginManifestIn.model_validate({**base, "tags": ["   "]})
    with pytest.raises(ValidationError, match="标签长度"):
        EffectPluginManifestIn.model_validate({**base, "tags": ["a" * 33]})


def test_asset_keys_cover_all_prefixes_variants_revisions_and_plugins() -> None:
    """验证资产与插件对象键构造及公开性判断。"""
    asset_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000010")
    revision_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000020")
    upload_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000030")
    effect_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000040")
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000050")

    assert keys.upload_claim_key(asset_id) == f"upload-claims/{asset_id}"
    assert (
        keys.confirmation_prefix(asset_id)
        == f"staging/confirmations/{asset_id}/"
    )
    assert keys.staging_key("model", asset_id) == f"staging/model/{asset_id}"
    assert keys.model_key(asset_id) == f"models/{asset_id}/original"
    assert (
        keys.model_variant_key(asset_id, "original")
        == f"models/{asset_id}/original"
    )
    assert keys.model_variant_key(asset_id, "low") == f"models/{asset_id}/low"
    assert keys.image_key(asset_id) == f"images/{asset_id}"
    assert keys.icon_key(asset_id) == f"icons/{asset_id}"
    assert keys.object_key("icon", asset_id) == f"icons/{asset_id}"
    assert keys.owned_prefix("model", asset_id) == f"models/{asset_id}/"
    assert keys.owned_prefix("image", asset_id) == f"images/{asset_id}"
    assert keys.revision_key(asset_id, None) == f"models/{asset_id}/original"
    assert (
        keys.revision_key(asset_id, revision_id, "high")
        == f"models/{asset_id}/revisions/{revision_id}/high"
    )
    assert (
        keys.replacement_key(asset_id, upload_id)
        == f"staging/replacements/{asset_id}/{upload_id}"
    )
    assert (
        keys.model_effect_key(asset_id, effect_id)
        == f"models/{asset_id}/effects/{effect_id}.json"
    )
    pub_key = keys.effect_plugin_public_key(
        plugin_id, "1.0.0", "/shaders/a.glsl"
    )
    stage_root = keys.effect_plugin_staging_root(plugin_id)
    stage_key = keys.effect_plugin_staging_key(
        plugin_id, "1.0.0", "/shader.json"
    )
    assert stage_root == f"staging/effect-plugins/{plugin_id}/"
    assert stage_key.startswith(stage_root)
    assert pub_key == f"effect-plugins/{plugin_id}/1.0.0/shaders/a.glsl"
    assert stage_key == f"staging/effect-plugins/{plugin_id}/1.0.0/shader.json"
    assert keys.is_public(pub_key) is True
    assert keys.is_public(stage_key) is False


def test_presenter_covers_slash_public_url_thumbnails_and_latest_pick() -> None:
    """验证展示转换器对路径斜杠、公开地址与缩略图的选择逻辑。"""
    assert with_slash("/oss/") == "/oss/"
    assert with_slash("/oss") == "/oss/"

    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000101")
    builtin_ver = _sample_version(
        plugin_id, status="published", entry_file="builtin:airflow"
    )
    draft_ver = _sample_version(
        plugin_id,
        version_id=uuid.UUID("0192f0aa-0000-7000-8000-000000000202"),
        version="2.0.0",
        status="draft",
    )
    published_ver = _sample_version(
        plugin_id,
        version="1.0.0",
        status="published",
        files_json=[
            {
                "path": "shader.json",
                "size_bytes": 12,
                "content_type": "application/json",
                "sha256": "deadbeef",
            }
        ],
    )
    assert public_base_url("/oss", builtin_ver) == ""
    assert public_base_url("/oss", draft_ver) == ""
    assert (
        public_base_url("/oss", published_ver)
        == f"/oss/effect-plugins/{plugin_id}/1.0.0/"
    )

    ver_out = present_version(published_ver, public_base="/oss/", ref_count=3)
    assert ver_out.reference_count == 3
    assert len(ver_out.files) == 1

    plugin_pub = _sample_plugin(
        plugin_id=plugin_id,
        latest_version="1.0.0",
        thumbnail_path="/thumb.png",
    )
    out_pub = present_plugin(
        plugin_pub,
        [draft_ver, published_ver],
        {published_ver.id: 2},
        public_base="/oss",
    )
    assert out_pub.thumbnail_url == (
        f"/oss/effect-plugins/{plugin_id}/1.0.0/thumb.png"
    )
    assert out_pub.reference_count == 2

    plugin_draft = _sample_plugin(
        plugin_id=plugin_id,
        latest_version="9.9.9",
        thumbnail_path="cover.png",
    )
    out_draft = present_plugin(
        plugin_draft, [draft_ver], {}, public_base="/oss/"
    )
    assert out_draft.thumbnail_url == (
        f"/api/v1/platform/effect-plugins/{plugin_id}"
        "/versions/2.0.0/files/cover.png"
    )

    out_empty = present_plugin(plugin_draft, [], {}, public_base="/oss/")
    assert out_empty.thumbnail_url == ""
    assert out_empty.latest_manifest == {}


def test_model_effect_enrich_stamps_resolved_plugin_metadata() -> None:
    """验证模型特效插件元数据补全正确写入已解析插件字段。"""
    plugin = _sample_plugin(slug="acme.flow")
    version = _sample_version(
        plugin.id,
        files_json=[{"path": "shader.json", "sha256": "111"}],
    )
    resolved = {("acme.flow", "1.0.0"): (plugin, version)}
    payload: dict[str, Any] = {
        "plugins": [{"pluginSlug": "acme.flow", "pluginVersion": "1.0.0"}]
    }
    model_effect._enrich_v2_plugins(payload, resolved)
    stamped = payload["plugins"][0]
    assert stamped["pluginId"] == str(plugin.id)
    assert stamped["runtime"] == version.runtime
    assert stamped["entryFile"] == version.entry_file
    assert stamped["checksum"] == version.checksum
    assert stamped["source"] == plugin.source
    assert stamped["files"] == [{"path": "shader.json", "sha256": "111"}]


def test_has_valid_image_magic_covers_supported_and_unknown_extensions() -> (
    None
):
    """验证基本图片魔数校验覆盖 PNG、JPEG、WebP 与未知扩展名。"""
    assert has_valid_image_magic("png", b"\x89PNG\r\n\x1a\nxxxx") is True
    assert has_valid_image_magic(".PNG", b"bad") is False
    assert has_valid_image_magic("jpg", b"\xff\xd8\xff\xe0") is True
    assert has_valid_image_magic(".jpeg", b"\xff\xd8\x00") is False
    assert has_valid_image_magic("webp", b"RIFF\x10\x00\x00\x00WEBP") is True
    assert has_valid_image_magic("webp", b"RIFF") is False
    assert has_valid_image_magic("gif", b"GIF89a") is False


async def test_list_plugins_endpoint_uses_direct_config_deps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证插件列表端点仅依赖公开前缀与开关而不装配存储或会话工厂。

    Args: monkeypatch。
    """
    captured: dict[str, object] = {}

    async def fake_list(
        _session: AsyncSession,
        query: plugin_crud.PluginQuery,
        *,
        public_base: str,
        esm_enabled: bool,
    ) -> object:
        """记录入参并返回空插件列表。

        Args: _session, query, public_base, esm_enabled。
        """
        captured["query"] = query
        captured["public_base"] = public_base
        captured["esm_enabled"] = esm_enabled
        return {
            "items": [],
            "page": 1,
            "size": 20,
            "total": 0,
            "esm_enabled": esm_enabled,
        }

    monkeypatch.setattr(plugin_api, "list_effect_plugins", fake_list)
    route = next(
        item
        for item in plugin_api.router.routes
        if isinstance(item, APIRoute)
        and item.endpoint is plugin_api.list_plugins_endpoint
    )
    dep_calls: set[object] = set()
    stack = list(route.dependant.dependencies)
    while stack:
        dep = stack.pop()
        dep_calls.add(dep.call)
        stack.extend(dep.dependencies)
    assert plugin_api.get_asset_sessions not in dep_calls
    assert get_object_store not in dep_calls
    assert plugin_api.get_asset_public_base in dep_calls
    assert plugin_api.get_effect_plugin_esm_enabled in dep_calls

    env_dep = next(
        dep for dep in route.dependant.dependencies if dep.name == "env"
    )
    assert callable(env_dep.call)
    list_env = env_dep.call(public_base="/oss/", esm_enabled=False)
    query = plugin_crud.PluginQuery(page=1, size=20)
    response = await plugin_api.list_plugins_endpoint(
        cast(AsyncSession, object()),
        cast(Any, object()),
        env=list_env,
        query=query,
    )
    assert response.code == 0
    assert captured == {
        "query": query,
        "public_base": "/oss/",
        "esm_enabled": False,
    }


async def test_model_effect_service_guards_and_metadata_patch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模型特效服务的前置校验与元数据更新。Args: monkeypatch。"""
    store = FakeObjectStore()
    dummy_session = cast(AsyncSession, object())
    asset_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000601")
    effect_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000602")
    now = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)

    monkeypatch.setattr(crud, "get", AsyncMock(return_value=None))
    with pytest.raises(AssetNotFound):
        await model_effect.list_model_effects(dummy_session, asset_id)

    monkeypatch.setattr(
        crud,
        "get",
        AsyncMock(return_value=_sample_asset(asset_id, kind="image")),
    )
    with pytest.raises(ModelEffectInvalid):
        await model_effect.list_model_effects(dummy_session, asset_id)

    monkeypatch.setattr(
        crud.asset_effect, "get_for_asset", AsyncMock(return_value=None)
    )
    with pytest.raises(ModelEffectNotFound):
        await model_effect.read_model_effect(dummy_session, asset_id, effect_id)
    with pytest.raises(ModelEffectNotFound):
        await model_effect.update_model_effect(
            _DummySessions(),
            store,
            asset_id,
            effect_id,
            ModelEffectUpdateIn(name="改名"),
        )
    await model_effect.delete_model_effect(
        _DummySessions(), store, asset_id, effect_id
    )

    existing_row = AssetModelEffect(
        id=effect_id,
        asset_id=asset_id,
        name="改名后",
        description="",
        schema_version=2,
        size_bytes=10,
        checksum="abc",
        manifest_json={},
        created_by="tester",
        created_at=now,
        updated_at=now,
    )
    get_spy = AsyncMock(return_value=existing_row)
    monkeypatch.setattr(crud.asset_effect, "get_for_asset", get_spy)
    monkeypatch.setattr(
        crud.asset_effect, "apply_patch", AsyncMock(return_value=existing_row)
    )
    patched = await model_effect.update_model_effect(
        _DummySessions(),
        store,
        asset_id,
        effect_id,
        ModelEffectUpdateIn(name="改名后"),
    )
    assert patched.name == "改名后"
    assert get_spy.await_count == 1

    monkeypatch.setattr(
        crud.asset_effect,
        "get_for_asset",
        AsyncMock(side_effect=[existing_row, None]),
    )
    with pytest.raises(ModelEffectNotFound):
        await model_effect.update_model_effect(
            _DummySessions(),
            store,
            asset_id,
            effect_id,
            ModelEffectUpdateIn(
                name="并发删除",
                definition=ModelEffectDefinitionIn(
                    schemaVersion=1, name="并发删除"
                ),
            ),
        )
    assert await store.list_prefix("staging/model-effects/") == []


def _sample_bundle(slug: str) -> ValidatedPluginBundle:
    """构造通过校验的示例插件包对象。Args: slug。"""
    manifest = EffectPluginManifestIn.model_validate(
        {
            "apiVersion": 1,
            "slug": slug,
            "name": "内置碰撞",
            "version": "1.0.0",
            "category": "fluid",
            "runtime": "shader",
            "entry": "shader.json",
        }
    )
    return ValidatedPluginBundle(
        manifest=manifest,
        manifest_payload=manifest.model_dump(mode="json", by_alias=True),
        files=(
            ExtractedPluginFile(
                path="shader.json",
                payload=b"{}",
                content_type="application/json",
                sha256="aaa",
            ),
        ),
        checksum="bbb",
        package_size_bytes=10,
        warnings=(),
    )


async def test_model_effect_service_oversize_store_errors_and_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模型特效服务超限、写入失败与清理行为。Args: monkeypatch。"""
    store = FakeObjectStore()
    asset_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000603")
    effect_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000604")
    monkeypatch.setattr(
        crud, "get", AsyncMock(return_value=_sample_asset(asset_id))
    )
    body = ModelEffectCreateIn(
        name="特效方案",
        definition=ModelEffectDefinitionIn(schemaVersion=1, name="超大定义"),
    )

    with monkeypatch.context() as scoped:
        scoped.setattr(model_effect, "MAX_EFFECT_BYTES", 16)
        with pytest.raises(ModelEffectInvalid, match="2 MiB"):
            await model_effect.create_model_effect(
                _DummySessions(), store, asset_id, body, actor="tester"
            )

    with monkeypatch.context() as scoped:
        scoped.setattr(
            store, "put_bytes", AsyncMock(side_effect=ObjectStoreError("put"))
        )
        with pytest.raises(AssetStoreUnavailable):
            await model_effect.create_model_effect(
                _DummySessions(), store, asset_id, body, actor="tester"
            )

    monkeypatch.setattr(
        crud.asset_effect, "insert", AsyncMock(side_effect=RuntimeError("db"))
    )
    delete_mock = AsyncMock(side_effect=ObjectStoreError("cleanup down"))
    monkeypatch.setattr(store, "delete", delete_mock)
    with pytest.raises(RuntimeError, match="db"):
        await model_effect.create_model_effect(
            _DummySessions(), store, asset_id, body, actor="tester"
        )
    assert delete_mock.await_count == 1

    existing_row = AssetModelEffect(
        id=effect_id,
        asset_id=asset_id,
        name="待删特效",
        description="",
        schema_version=1,
        size_bytes=10,
        checksum="abc",
        manifest_json={},
        created_by="tester",
    )
    monkeypatch.setattr(
        crud.asset_effect, "get_for_asset", AsyncMock(return_value=existing_row)
    )
    with pytest.raises(AssetStoreUnavailable):
        await model_effect.delete_model_effect(
            _DummySessions(), store, asset_id, effect_id
        )


async def test_plugin_service_builtin_collision_copy_skip_and_races(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证内置插件保护及发布竞态时的处理行为。Args: monkeypatch。"""
    store = FakeObjectStore()
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000401")
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )
    builtin_plugin = _sample_plugin(
        plugin_id=plugin_id, slug="acme.builtin-like", source="builtin"
    )
    bundle = _sample_bundle("acme.builtin-like")

    def _fake_validate(_raw: bytes) -> ValidatedPluginBundle:
        """返回预设示例插件包。Args: _raw。"""
        return bundle

    monkeypatch.setattr(
        effect_plugin_service, "validate_plugin_archive", _fake_validate
    )
    monkeypatch.setattr(
        plugin_crud,
        "get_plugin_by_slug",
        AsyncMock(return_value=builtin_plugin),
    )
    with pytest.raises(EffectPluginBuiltinProtected):
        await import_effect_plugin(
            env, PluginImportRequest(archive_bytes=b"zip", actor="tester")
        )

    draft_plugin = _sample_plugin(plugin_id=plugin_id, status="draft")
    draft_ver = _sample_version(
        plugin_id, status="draft", files_json=[{"path": "shader.json"}]
    )
    existing_dst = keys.effect_plugin_public_key(
        plugin_id, "1.0.0", "shader.json"
    )
    await store.put_bytes(
        existing_dst, b'{"ok":true}', content_type="application/json"
    )
    copy_spy = AsyncMock()
    monkeypatch.setattr(store, "copy", copy_spy)
    monkeypatch.setattr(
        plugin_crud,
        "get_plugin",
        AsyncMock(side_effect=[draft_plugin, draft_plugin]),
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(side_effect=[draft_ver, None])
    )
    with pytest.raises(EffectPluginNotFound):
        await publish_plugin_version(env, plugin_id, "1.0.0", actor="tester")
    assert copy_spy.await_count == 0


async def test_plugin_service_delete_cleanup_error_and_bad_bundle_paths(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证版本删除清理失败容忍与非法文件路径拒绝。Args: monkeypatch。"""
    store = FakeObjectStore()
    plugin_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000501")
    plugin = _sample_plugin(plugin_id=plugin_id, status="draft")
    version = _sample_version(plugin_id, status="draft")
    remaining_ver = _sample_version(plugin_id, version="0.9.0")
    env = PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=store,
        public_base="/oss/",
        esm_enabled=True,
    )

    cleanup_mock = AsyncMock(side_effect=ObjectStoreError("cleanup error"))
    monkeypatch.setattr(store, "delete_prefix", cleanup_mock)
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(side_effect=[plugin, None])
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=version)
    )
    monkeypatch.setattr(
        plugin_crud, "list_version_references", AsyncMock(return_value=[])
    )
    remove_version_mock = AsyncMock()
    monkeypatch.setattr(plugin_crud, "remove_version", remove_version_mock)
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[remaining_ver])
    )
    await delete_plugin_version(env, plugin_id, "1.0.0", actor="tester")
    assert cleanup_mock.await_count == 2
    assert remove_version_mock.await_count == 1

    dummy_session = cast(AsyncSession, object())
    for bad_path in ("", ".", "../secret.json", "sub\\file.json"):
        with pytest.raises(EffectPluginArchiveInvalid):
            await read_plugin_bundle_file(
                dummy_session, store, plugin_id, "1.0.0", bad_path
            )
