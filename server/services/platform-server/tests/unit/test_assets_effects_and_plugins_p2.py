"""BUG-088/089/090 回归单测：插件摘要同步、特效原子发布与非有限浮点校验。"""

from __future__ import annotations

import io
import json
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors.handlers import register_exception_handlers
from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from lib.web import ok
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets.crud import effect_plugin as plugin_crud
from platform_server.apps.assets.errors import (
    AssetStoreUnavailable,
    EffectPluginManifestInvalid,
    ModelEffectInvalid,
    ModelEffectNotFound,
)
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
from platform_server.apps.assets.services import (
    effect_plugin_service as plugin_svc,
)
from platform_server.apps.assets.services import model_effect
from platform_server.apps.assets.services.effect_plugin_presenter import (
    present_plugin,
    sync_plugin_summary,
)
from platform_server.apps.assets.services.plugin_security import (
    validate_plugin_archive,
)

VALID_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16  # 最小合法 PNG 字节


class _DummySessions:
    """异步会话工厂替身。"""

    def __init__(self, session: AsyncSession | None = None) -> None:
        """初始化会话工厂替身。Args: session。"""
        self._session = session or AsyncMock(spec=AsyncSession)

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession, None]:
        """产出预置异步会话。"""
        yield self._session


def _make_zip(
    manifest: dict[str, Any], extra_files: dict[str, str | bytes]
) -> bytes:
    """打包插件归档字节。Args: manifest, extra_files。"""
    buf = io.BytesIO()
    with ZipFile(buf, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("plugin.json", json.dumps(manifest))
        for path, data in extra_files.items():
            archive.writestr(
                path, data.encode("utf-8") if isinstance(data, str) else data
            )
    return buf.getvalue()


def _make_plugin(
    plugin_id: uuid.UUID,
    *,
    runtime: str = "shader",
    status: str = "published",
    latest_version: str = "1.0.0",
    thumbnail_path: str = "thumb_v1.png",
) -> EffectPlugin:
    """构造测试用插件主记录。

    Args: plugin_id, runtime, status, latest_version, thumbnail_path。
    """
    now = datetime(2026, 12, 18, 0, 0, tzinfo=UTC)
    return EffectPlugin(
        id=plugin_id,
        slug="acme.multi",
        name="V1",
        description="v1 desc",
        category="fluid",
        source="uploaded",
        runtime=runtime,
        status=status,
        latest_version=latest_version,
        tags_json=["v1"],
        thumbnail_path=thumbnail_path,
        created_by="admin",
        created_at=now,
        updated_at=now,
    )


def _make_version(
    plugin_id: uuid.UUID,
    *,
    version: str,
    runtime: str,
    status: str,
    name: str,
    category: str = "fluid",
    thumbnail: str = "",
) -> EffectPluginVersion:
    """构造测试用插件版本记录。

    Args: plugin_id, version, runtime, status, name, category, thumbnail。
    """
    now = datetime(2026, 12, 18, 0, 0, tzinfo=UTC)
    return EffectPluginVersion(
        id=uuid.uuid4(),
        plugin_id=plugin_id,
        version=version,
        api_version=1,
        runtime=runtime,
        status=status,
        entry_file="entry.mjs" if runtime == "esm" else "shader.json",
        package_size_bytes=50,
        checksum="a" * 64,
        manifest_json={
            "slug": "acme.multi",
            "version": version,
            "name": name,
            "description": f"{name} desc",
            "category": category,
            "tags": [version],
            "thumbnail": thumbnail,
        },
        files_json=[],
        release_notes="",
        published_at=now if status == "published" else None,
        created_by="admin",
        created_at=now,
        updated_at=now,
    )


async def test_bug088_draft_import_does_not_clobber_published_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """已发布插件导入草稿新版时不覆写主表摘要。Args: monkeypatch。"""
    pid = uuid.uuid4()
    plugin = _make_plugin(pid)
    ver1 = _make_version(
        pid,
        version="1.0.0",
        runtime="shader",
        status="published",
        name="V1",
        thumbnail="thumb_v1.png",
    )
    ver2_draft = _make_version(
        pid,
        version="2.0.0",
        runtime="esm",
        status="draft",
        name="V2 Draft",
        category="thermal",
        thumbnail="thumb_v2.png",
    )
    v2_zip = _make_zip(
        {
            "apiVersion": 1,
            "slug": "acme.multi",
            "name": "V2 Draft",
            "version": "2.0.0",
            "category": "thermal",
            "runtime": "esm",
            "entry": "entry.mjs",
            "thumbnail": "thumb_v2.png",
        },
        {
            "entry.mjs": "export default () => ({ mount() {} });",
            "thumb_v2.png": VALID_PNG,
        },
    )
    bundle = validate_plugin_archive(v2_zip)
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=ver2_draft)
    )
    monkeypatch.setattr(
        plugin_crud,
        "list_versions",
        AsyncMock(return_value=[ver2_draft, ver1]),
    )
    session = AsyncMock(spec=AsyncSession)
    plugin_out, _ = (
        await plugin_svc._finalize_imported_plugin(  # pyright: ignore[reportPrivateUsage]
            session,
            pid,
            bundle,
            plugin_svc.PluginImportRequest(
                archive_bytes=v2_zip, actor="admin", should_auto_publish=False
            ),
            "/oss",
        )
    )
    assert plugin_out.latest_version == "1.0.0"
    assert plugin_out.runtime == "shader"
    assert plugin_out.name == "V1"
    assert plugin_out.status == "published"
    assert (
        plugin_out.thumbnail_url
        == f"/oss/effect-plugins/{pid}/1.0.0/thumb_v1.png"
    )


async def test_bug088_autopublish_without_thumb_clears_stale_and_keeps_cover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """自动发布无封面新版时清除旧相对封面并保留自定义封面。

    Args: monkeypatch。
    """
    pid = uuid.uuid4()
    plugin = _make_plugin(pid, thumbnail_path="thumb_v1.png")
    ver1 = _make_version(
        pid,
        version="1.0.0",
        runtime="declarative",
        status="published",
        name="V1",
        thumbnail="thumb_v1.png",
    )
    ver2 = _make_version(
        pid,
        version="2.0.0",
        runtime="declarative",
        status="draft",
        name="V2 NoThumb",
        thumbnail="",
    )
    v2_zip = _make_zip(
        {
            "apiVersion": 1,
            "slug": "acme.multi",
            "name": "V2 NoThumb",
            "version": "2.0.0",
            "category": "fluid",
            "runtime": "declarative",
            "entry": "template.json",
        },
        {"template.json": json.dumps({"targetKind": "airflow"})},
    )
    bundle = validate_plugin_archive(v2_zip)
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=ver2)
    )
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[ver2, ver1])
    )
    session = AsyncMock(spec=AsyncSession)
    plugin_out, _ = (
        await plugin_svc._finalize_imported_plugin(  # pyright: ignore[reportPrivateUsage]
            session,
            pid,
            bundle,
            plugin_svc.PluginImportRequest(
                archive_bytes=v2_zip, actor="admin", should_auto_publish=True
            ),
            "/oss",
        )
    )
    assert plugin_out.latest_version == "2.0.0"
    assert plugin_out.thumbnail_url == ""

    custom_key = keys.effect_plugin_thumbnail_key(pid, "webp")
    plugin.thumbnail_path = custom_key
    sync_plugin_summary(plugin, [ver2, ver1])
    assert plugin.thumbnail_path == custom_key


async def test_bug088_publish_and_delete_version_recompute_full_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """删除唯一发布版后重算插件主表摘要。Args: monkeypatch。"""
    pid = uuid.uuid4()
    plugin = _make_plugin(
        pid,
        runtime="shader",
        status="published",
        latest_version="2.0.0",
        thumbnail_path="thumb_v2.png",
    )
    ver1_draft = _make_version(
        pid,
        version="1.0.0",
        runtime="declarative",
        status="draft",
        name="V1 Draft",
        thumbnail="",
    )
    ver2_pub = _make_version(
        pid,
        version="2.0.0",
        runtime="shader",
        status="published",
        name="V2 Pub",
        thumbnail="thumb_v2.png",
    )
    env = plugin_svc.PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=FakeObjectStore(),
        public_base="/oss",
        esm_enabled=True,
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=ver2_pub)
    )
    monkeypatch.setattr(
        plugin_crud, "list_version_references", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(plugin_crud, "remove_version", AsyncMock())
    monkeypatch.setattr(
        plugin_crud, "list_versions", AsyncMock(return_value=[ver1_draft])
    )
    await plugin_svc.delete_plugin_version(env, pid, "2.0.0", actor="admin")
    out = present_plugin(plugin, [ver1_draft], {}, public_base="/oss")
    assert out.latest_version == "1.0.0"
    assert out.status == "draft"
    assert out.runtime == "declarative"
    assert out.name == "V1 Draft"
    assert out.thumbnail_url == ""


async def test_bug088_publish_version_refreshes_summary_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """发布草稿版本时刷新主表摘要字段。Args: monkeypatch。"""
    pid = uuid.uuid4()
    plugin = _make_plugin(
        pid,
        runtime="declarative",
        status="draft",
        latest_version="1.0.0",
        thumbnail_path="",
    )
    ver1_draft = _make_version(
        pid,
        version="1.0.0",
        runtime="declarative",
        status="draft",
        name="V1 Draft",
        thumbnail="",
    )
    ver3 = _make_version(
        pid,
        version="3.0.0",
        runtime="esm",
        status="draft",
        name="V3 ESM",
        thumbnail="thumb_v3.png",
    )
    env = plugin_svc.PluginRuntimeEnv(
        sessions=_DummySessions(),
        store=FakeObjectStore(),
        public_base="/oss",
        esm_enabled=True,
    )
    monkeypatch.setattr(
        plugin_crud, "get_plugin", AsyncMock(return_value=plugin)
    )
    monkeypatch.setattr(
        plugin_crud, "get_version", AsyncMock(return_value=ver3)
    )
    monkeypatch.setattr(
        plugin_crud,
        "list_versions",
        AsyncMock(return_value=[ver3, ver1_draft]),
    )
    monkeypatch.setattr(
        plugin_crud, "count_references_by_versions", AsyncMock(return_value={})
    )
    await plugin_svc.publish_plugin_version(env, pid, "3.0.0", actor="admin")
    assert plugin.latest_version == "3.0.0"
    assert plugin.status == "published"
    assert plugin.runtime == "esm"
    assert plugin.name == "V3 ESM"
    assert plugin.thumbnail_path == "thumb_v3.png"


def _sample_effect_row(
    asset_id: uuid.UUID, effect_id: uuid.UUID, *, checksum: str = "old_sha"
) -> AssetModelEffect:
    """构造测试用模型特效记录。Args: asset_id, effect_id, checksum。"""
    now = datetime(2026, 12, 18, 0, 0, tzinfo=UTC)
    return AssetModelEffect(
        id=effect_id,
        asset_id=asset_id,
        name="OLD",
        description="old",
        schema_version=1,
        content_type="application/json",
        size_bytes=32,
        checksum=checksum,
        manifest_json={},
        created_by="admin",
        created_at=now,
        updated_at=now,
    )


async def test_bug089_update_model_effect_keeps_live_s3_on_tx2_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """更新事务失败或并发冲突时保留线上对象并清理暂存。Args: monkeypatch。"""
    aid, eid = uuid.uuid4(), uuid.uuid4()
    obj_key = keys.model_effect_key(aid, eid)
    old_payload = b'{"schemaVersion":1,"name":"OLD_V1"}'
    store = FakeObjectStore()
    await store.put_bytes(obj_key, old_payload, content_type="application/json")
    existing = _sample_effect_row(aid, eid)
    body = ModelEffectUpdateIn(
        definition=ModelEffectDefinitionIn.model_validate(
            {"schemaVersion": 2, "name": "NEW_V2"}
        )
    )

    monkeypatch.setattr(
        crud.asset_effect, "get_for_asset", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        crud.effect_plugin,
        "list_effect_plugin_version_ids",
        AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(
        crud.asset_effect,
        "apply_patch",
        AsyncMock(
            side_effect=OperationalError("UPDATE", {}, Exception("deadlock"))
        ),
    )
    with pytest.raises(OperationalError):
        await model_effect.update_model_effect(
            _DummySessions(), store, aid, eid, body
        )
    assert await store.get_bytes(obj_key) == old_payload
    assert await store.list_prefix("staging/model-effects/") == []

    await store.delete(obj_key)
    monkeypatch.setattr(
        crud.asset_effect,
        "get_for_asset",
        AsyncMock(side_effect=[existing, None]),
    )
    with pytest.raises(ModelEffectNotFound):
        await model_effect.update_model_effect(
            _DummySessions(), store, aid, eid, body
        )
    assert await store.stat(obj_key) is None
    assert await store.list_prefix("staging/model-effects/") == []

    await store.put_bytes(obj_key, old_payload, content_type="application/json")
    monkeypatch.setattr(
        crud.asset_effect, "get_for_asset", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        crud.asset_effect, "apply_patch", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        crud.effect_plugin,
        "replace_effect_plugin_refs",
        AsyncMock(side_effect=IntegrityError("INSERT", {}, Exception("fk"))),
    )
    with pytest.raises(ModelEffectInvalid, match="插件版本"):
        await model_effect.update_model_effect(
            _DummySessions(), store, aid, eid, body
        )
    assert await store.get_bytes(obj_key) == old_payload
    assert await store.list_prefix("staging/model-effects/") == []


async def test_bug089_update_model_effect_compensates_db_when_publish_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """公开对象发布失败时回滚特效与插件引用并清理暂存。Args: monkeypatch。"""
    aid, eid = uuid.uuid4(), uuid.uuid4()
    obj_key = keys.model_effect_key(aid, eid)
    old_payload = b'{"schemaVersion":1,"name":"OLD_V1"}'
    store = FakeObjectStore()
    await store.put_bytes(obj_key, old_payload, content_type="application/json")
    existing = _sample_effect_row(aid, eid, checksum="old_sha")
    prev_ver_id = uuid.uuid4()
    body = ModelEffectUpdateIn(
        name="NEW",
        definition=ModelEffectDefinitionIn.model_validate(
            {"schemaVersion": 2, "name": "NEW_V2"}
        ),
    )

    async def _fake_apply(
        _session: AsyncSession,
        row: AssetModelEffect,
        patch: crud.asset_effect.ModelEffectPatch,
    ) -> AssetModelEffect:
        """按补丁更新特效行字段。Args: _session, row, patch。"""
        if patch.name is not None:
            row.name = patch.name
        if patch.schema_version is not None:
            row.schema_version = patch.schema_version
        if patch.checksum is not None:
            row.checksum = patch.checksum
        return row

    replace_refs = AsyncMock()
    monkeypatch.setattr(
        crud.asset_effect, "get_for_asset", AsyncMock(return_value=existing)
    )
    monkeypatch.setattr(
        crud.effect_plugin,
        "list_effect_plugin_version_ids",
        AsyncMock(return_value=[prev_ver_id]),
    )
    monkeypatch.setattr(crud.asset_effect, "apply_patch", _fake_apply)
    monkeypatch.setattr(
        crud.effect_plugin, "replace_effect_plugin_refs", replace_refs
    )
    monkeypatch.setattr(
        store, "copy", AsyncMock(side_effect=ObjectStoreError("copy failed"))
    )

    with pytest.raises(AssetStoreUnavailable):
        await model_effect.update_model_effect(
            _DummySessions(), store, aid, eid, body
        )
    assert existing.name == "OLD"
    assert existing.schema_version == 1
    assert existing.checksum == "old_sha"
    assert await store.get_bytes(obj_key) == old_payload
    assert await store.list_prefix("staging/model-effects/") == []
    assert replace_refs.await_count == 2
    assert replace_refs.await_args_list[-1].args[2] == [prev_ver_id]


@pytest.mark.parametrize(
    "raw_json",
    [
        b'{"name":"t","definition":{"variables":[{"key":"v","label":"V","min":NaN}]}}',
        b'{"name":"t","definition":{"variables":[{"key":"v","label":"V","min":"NaN"}]}}',
        b'{"name":"t","definition":{"cameraPresets":[{"key":"c","label":"C","position":["Infinity",0,0],"target":[0,0,0]}]}}',
        b'{"name":"t","definition":{"xray":{"shellOpacity":NaN}}}',
    ],
)
def test_bug090_model_effect_rejects_non_finite_floats_with_400(
    raw_json: bytes,
) -> None:
    """模型特效请求包含非有限浮点时返回 400。Args: raw_json。"""
    app = FastAPI()
    register_exception_handlers(app)

    @app.post("/test")
    async def endpoint(body: ModelEffectCreateIn) -> object:
        """校验并序列化特效定义请求。Args: body。"""
        model_effect._serialize_definition(
            body.definition
        )  # pyright: ignore[reportPrivateUsage]
        return ok({"ok": True})

    response = TestClient(app, raise_server_exceptions=False).post(
        "/test",
        content=raw_json,
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 400


@pytest.mark.parametrize(
    "manifest_json",
    [
        '{"apiVersion":1,"slug":"acme.nan","name":"Nan","version":"1.0.0","category":"custom","runtime":"declarative","entry":"template.json","configSchema":{"fields":[{"key":"x","label":"X","type":"number","min":NaN}]}}',
        '{"apiVersion":1,"slug":"acme.inf","name":"Inf","version":"1.0.0","category":"custom","runtime":"declarative","entry":"template.json","presets":[{"key":"p1","label":"P1","variableValues":{"v":Infinity}}]}',
        '{"apiVersion":1,"slug":"acme.vec","name":"Vec","version":"1.0.0","category":"custom","runtime":"declarative","entry":"template.json","preview":{"stageSize":["Infinity",1,1]}}',
    ],
)
def test_bug090_plugin_archive_rejects_non_finite_floats(
    manifest_json: str,
) -> None:
    """插件清单包含非有限浮点时拒绝归档。Args: manifest_json。"""
    buf = io.BytesIO()
    with ZipFile(buf, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("plugin.json", manifest_json)
        archive.writestr("template.json", json.dumps({"targetKind": "airflow"}))
    with pytest.raises(EffectPluginManifestInvalid):
        validate_plugin_archive(buf.getvalue())
