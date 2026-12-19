"""对象存储下载前先结束只读数据库事务，避免连接在外部 I/O 期间空闲占池。"""

import json
import uuid
from pathlib import Path
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.testing import FakeObjectStore
from platform_server.apps.assets import crud as asset_crud
from platform_server.apps.assets import keys as asset_keys
from platform_server.apps.assets.crud import effect_plugin as plugin_crud
from platform_server.apps.assets.services.effect_plugin_service import (
    read_plugin_bundle_file,
)
from platform_server.apps.assets.services.model_effect import (
    read_model_effect_definition,
)
from platform_server.apps.modeling.services import frame_export


class _TrackingSession:
    """记录事务状态的只读会话替身。"""

    def __init__(self, *, is_active: bool = True) -> None:
        self._active = is_active
        self.commits = 0

    def in_transaction(self) -> bool:
        return self._active

    async def commit(self) -> None:
        self.commits += 1
        self._active = False


class _TxAssertingStore(FakeObjectStore):
    """在对象存储网络读取发生时断言数据库事务已经释放。"""

    def __init__(self, session: _TrackingSession) -> None:
        super().__init__()
        self._session = session
        self.observed_in_tx: list[bool] = []

    async def get_bytes(self, key: str) -> bytes:
        self.observed_in_tx.append(self._session.in_transaction())
        return await super().get_bytes(key)

    async def download_to(self, key: str, path: Path) -> None:
        self.observed_in_tx.append(self._session.in_transaction())
        await super().download_to(key, path)


async def test_frame_export_releases_read_tx_before_s3_download(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _TrackingSession(is_active=True)
    store = _TxAssertingStore(session)
    object_key = frame_export.frame_key("run-tx", "node-1", "frame")
    payload = b"ts,value\n2026-01-01,1\n"
    await store.put_bytes(object_key, payload, content_type="text/csv")

    class _FakeRow:
        def __init__(self) -> None:
            self.frames_json = {"frame": {"object_key": object_key}}

    async def _get_node(*_args: object, **_kwargs: object) -> _FakeRow:
        return _FakeRow()

    monkeypatch.setattr(frame_export.node_run_crud, "get_node", _get_node)

    stream = await frame_export.open_stream(
        cast(AsyncSession, session),
        store,
        frame_export.Wanted(uuid.uuid4(), "node-1", "frame"),
    )
    chunks = [chunk async for chunk in stream.chunks()]
    assert b"".join(chunks) == payload
    assert session.commits == 1
    assert store.observed_in_tx == [False]

    session2 = _TrackingSession(is_active=True)
    store2 = _TxAssertingStore(session2)
    await store2.put_bytes(object_key, payload, content_type="text/csv")
    downloaded = await frame_export.fetch(
        cast(AsyncSession, session2),
        store2,
        frame_export.Wanted(uuid.uuid4(), "node-1", "frame"),
    )
    assert downloaded.payload == payload
    assert session2.commits == 1
    assert store2.observed_in_tx == [False]


async def test_read_model_effect_definition_releases_tx_before_s3_get(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _TrackingSession(is_active=True)
    store = _TxAssertingStore(session)
    asset_id = uuid.uuid4()
    effect_id = uuid.uuid4()
    body = {"version": "1", "layers": []}
    await store.put_bytes(
        asset_keys.model_effect_key(asset_id, effect_id),
        json.dumps(body).encode("utf-8"),
        content_type="application/json",
    )

    async def _get_effect(*_args: object, **_kwargs: object) -> object:
        return object()

    monkeypatch.setattr(asset_crud.asset_effect, "get_for_asset", _get_effect)

    result = await read_model_effect_definition(
        cast(AsyncSession, session), store, asset_id, effect_id
    )
    assert result == body
    assert session.commits == 1
    assert store.observed_in_tx == [False]


async def test_read_plugin_bundle_file_releases_tx_before_s3_get(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _TrackingSession(is_active=True)
    store = _TxAssertingStore(session)
    plugin_id = uuid.uuid4()
    version = "1.0.0"
    rel_path = "entry.js"
    await store.put_bytes(
        asset_keys.effect_plugin_public_key(plugin_id, version, rel_path),
        b"export default {};",
        content_type="application/javascript",
    )

    class _FakeVersion:
        def __init__(self) -> None:
            self.status = "published"
            self.files_json = [
                {"path": rel_path, "content_type": "application/javascript"}
            ]

    async def _get_version(*_args: object, **_kwargs: object) -> _FakeVersion:
        return _FakeVersion()

    monkeypatch.setattr(plugin_crud, "get_version", _get_version)

    data, content_type = await read_plugin_bundle_file(
        cast(AsyncSession, session), store, plugin_id, version, rel_path
    )
    assert data == b"export default {};"
    assert content_type == "application/javascript"
    assert session.commits == 1
    assert store.observed_in_tx == [False]
