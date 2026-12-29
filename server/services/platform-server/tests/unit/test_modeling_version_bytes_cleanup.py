"""验证模型版本退役或复用已有版本时在提交后清理对象存储字节。"""

import uuid
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import run_after_commit_hooks
from lib.objectstore import ObjectStore
from platform_server.apps.modeling.services import artifact_store, model_service

# 测试用模型版本标识
VERSION_ID = uuid.UUID("01900000-0000-7000-8000-000000000001")
# 测试用预上传模型对象键
PROMOTED = "modeling/models/01900000-0000-7000-8000-000000000002/model.pkl"


@dataclass
class RecordingStore:
    """记下被整片删除的前缀。"""

    deleted: list[str] = field(default_factory=list[str])

    async def delete_prefix(self, prefix: str) -> None:
        """记录待删除的前缀。Args: prefix。"""
        self.deleted.append(prefix)


def _session() -> AsyncSession:
    """构造仅支持提交后钩子登记的假会话。"""
    return cast("AsyncSession", SimpleNamespace(info={}))


def _store(store: RecordingStore) -> ObjectStore:
    """将记录型假存储适配为对象存储接口。Args: store。"""
    return cast("ObjectStore", store)


async def test_retiring_a_version_drops_its_bytes_after_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证版本退役仅在提交后清理对应对象存储前缀。Args: monkeypatch。"""

    async def retired(session: AsyncSession, version_id: uuid.UUID) -> None:
        """模拟退役版本操作。Args: session, version_id。"""
        del session, version_id

    monkeypatch.setattr(model_service, "retire_version", retired)
    store = RecordingStore()
    session = _session()
    await model_service.retire_version_command(
        session, VERSION_ID, _store(store)
    )
    assert store.deleted == []
    await run_after_commit_hooks(session)
    assert store.deleted == [artifact_store.model_key(str(VERSION_ID))]


async def test_a_publish_that_hits_an_existing_version_drops_its_copy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布复用已有版本时在提交后删除多余副本。Args: monkeypatch。"""

    async def anything(*args: Any, **kwargs: Any) -> Any:
        """返回带测试版本标识的桩对象。Args: args, kwargs。"""
        del args, kwargs
        return SimpleNamespace(id=VERSION_ID)

    for name in ("next_version", "get_by_run"):
        monkeypatch.setattr(model_service.model_version_crud, name, anything)
    monkeypatch.setattr(model_service, "require_active_instance", anything)
    monkeypatch.setattr(model_service, "present_version", anything)
    prepared = model_service.PreparedVersion(
        draft=cast(
            "Any", SimpleNamespace(run=SimpleNamespace(pipeline_id=1, id=2))
        ),
        artifact={"object_key": PROMOTED},
    )
    store = RecordingStore()
    session = _session()
    await model_service.save_prepared_version(
        session, prepared, is_reusing_existing=True, store=_store(store)
    )
    await run_after_commit_hooks(session)
    assert store.deleted == [PROMOTED]
