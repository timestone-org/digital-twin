"""读取文档图片字节前先释放只读数据库事务，避免跨 S3 I/O 占用连接池。"""

import uuid
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import document_service
from lib.testing import FakeObjectStore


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
    """在对象存储读取发生时记录数据库会话是否仍在事务中。"""

    def __init__(self, session: _TrackingSession) -> None:
        super().__init__()
        self._session = session
        self.observed_in_tx: list[bool] = []

    async def get_bytes(self, key: str) -> bytes:
        self.observed_in_tx.append(self._session.in_transaction())
        return await super().get_bytes(key)


async def test_read_figure_releases_read_tx_before_s3_get(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _TrackingSession(is_active=True)
    store = _TxAssertingStore(session)
    document_id = uuid.uuid4()
    figure_id = uuid.uuid4()
    object_key = f"knowledge/figures/{document_id}/{figure_id}.png"
    payload = b"\x89PNG\r\n\x1a\nfigure"
    await store.put_bytes(object_key, payload, content_type="image/png")

    row = SimpleNamespace(
        object_key=object_key,
        media_type="image/png",
        content_hash="sha256-abc",
    )

    async def _get_figure(*_args: object, **_kwargs: object) -> object:
        return row

    monkeypatch.setattr(crud.figure, "get_figure", _get_figure)

    result = await document_service.read_figure(
        cast(AsyncSession, session), store, document_id, figure_id
    )
    assert result.content == payload
    assert result.media_type == "image/png"
    assert result.etag == "sha256-abc"
    assert session.commits == 1
    assert store.observed_in_tx == [False]
