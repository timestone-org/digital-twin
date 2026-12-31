"""验证流水线收敛清理会删除无节点记录的中断运行产物前缀。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import cast

import pytest

from lib.objectstore import ObjectStore
from platform_server.apps.modeling.services import retention
from platform_server.apps.modeling.services.artifact_store import run_prefix
from platform_server.apps.modeling.services.retention import converge_pipeline
from platform_server.apps.modeling.services.run_dispatch import (
    INTERRUPTED_REASON,
    ORCHESTRATION_REASON,
)
from platform_server.apps.modeling.services.sessions import Sessions


class BareSessions:
    """提供占位异步会话的测试替身。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[object]:
        """产出占位会话对象。"""
        yield object()


@dataclass
class RecordingStore:
    """记录被删除对象存储前缀的测试替身。"""

    deleted: list[str] = field(default_factory=list[str])

    async def delete_prefix(self, prefix: str) -> None:
        """记录待删除的对象存储前缀。Args: prefix。"""
        self.deleted.append(prefix)


async def test_a_listed_run_without_node_rows_has_its_bytes_dropped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证清理名单中的运行即使无节点行也会删除对象存储产物。

    Args: monkeypatch。
    """
    run_id = uuid.uuid4()
    seen: dict[str, object] = {}

    async def deployed(*_args: object) -> frozenset[uuid.UUID]:
        """返回空的已部署运行集合。Args: _args。"""
        return frozenset()

    async def listed(*_args: object, **kwargs: object) -> list[uuid.UUID]:
        """记录查询参数并返回待清理运行标识列表。Args: _args, kwargs。"""
        seen.update(kwargs)
        return [run_id]

    async def no_rows(*_args: object) -> int:
        """模拟节点运行记录删除数量为零。Args: _args。"""
        return 0

    monkeypatch.setattr(
        retention.model_version_crud, "deployed_run_ids", deployed
    )
    monkeypatch.setattr(retention.run_crud, "ids_beyond_keep", listed)
    monkeypatch.setattr(retention.node_run_crud, "delete_by_run", no_rows)
    store = RecordingStore()
    removed = await converge_pipeline(
        cast("Sessions", BareSessions()),
        pipeline_id=uuid.uuid4(),
        keep=1,
        store=cast("ObjectStore", store),
    )
    assert removed == 0
    assert seen["leftover_reasons"] == {
        INTERRUPTED_REASON,
        ORCHESTRATION_REASON,
    }
    assert store.deleted == [run_prefix(str(run_id))]
