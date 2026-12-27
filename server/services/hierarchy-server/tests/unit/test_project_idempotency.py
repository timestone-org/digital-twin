"""验证层级图项目创建幂等键冲突校验与空键拒绝契约。"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from hierarchy_server.apps.projects.crud import projects as crud
from hierarchy_server.apps.projects.errors import RevisionConflict
from hierarchy_server.apps.projects.schemas.graph import HierarchyDocument
from hierarchy_server.apps.projects.services import projects as projects_module
from hierarchy_server.apps.projects.services.projects import ProjectService
from hierarchy_server.deps import get_idempotency_key
from lib.db import Database
from lib.errors import ValidationFailed
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache

# 示例图文档夹具路径
FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "sample.json"


def _doc(title: str) -> HierarchyDocument:
    """按指定标题构造示例层级图文档。

    Args: title。
    """
    payload = json.loads(FIXTURE.read_text(encoding="utf-8"))
    payload["title"] = title
    return HierarchyDocument.model_validate(payload)


class _FakeDatabase:
    """提供测试用的占位异步数据库对象。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供占位异步数据库会话上下文。"""
        yield cast("AsyncSession", object())


@pytest.mark.parametrize("raw", ["", "   ", "\t\n"])
def test_get_idempotency_key_rejects_empty_and_whitespace(raw: str) -> None:
    """验证空串与纯空白幂等键会被拒绝。

    Args: raw。
    """
    with pytest.raises(ValidationFailed, match="Idempotency-Key"):
        get_idempotency_key(raw)


def test_get_idempotency_key_preserves_none_and_trims_valid_key() -> None:
    """验证缺失幂等键返回空值且合法值去除首尾空白。"""
    assert get_idempotency_key(None) is None
    assert get_idempotency_key("  key-123  ") == "key-123"


async def test_create_warm_cache_rejects_different_document_on_same_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证幂等键重放时不同文档仍触发冲突且空键被拒绝。Args: monkeypatch。"""
    owner = uuid4()
    stored: dict[UUID, Any] = {}
    insert_calls = 0

    async def insert_project(
        _session: AsyncSession, values: dict[str, Any]
    ) -> bool:
        """记录新建项目并返回是否插入成功。Args: _session, values。"""
        nonlocal insert_calls
        insert_calls += 1
        pid = values["id"]
        if pid in stored:
            return False
        stored[pid] = SimpleNamespace(
            id=pid,
            owner_id=values["owner_id"],
            title=values["title"],
            revision=1,
            node_count=values["node_count"],
            document=values["document"],
            creation_hash=values["creation_hash"],
            created_at=datetime(2026, 12, 18, 0, 0, tzinfo=UTC),
        )
        return True

    async def require_project(
        _session: AsyncSession, _owner: UUID, project_id: UUID
    ) -> Any:
        """返回已记录的测试项目对象。Args: _session, _owner, project_id。"""
        return stored[project_id]

    async def append_version(_session: AsyncSession, _project: Any) -> None:
        """占位追加版本记录调用。Args: _session, _project。"""
        return None  # noqa: RET501

    monkeypatch.setattr(crud, "insert_project", insert_project)
    monkeypatch.setattr(projects_module, "require_project", require_project)
    monkeypatch.setattr(crud, "append_version", append_version)

    service = ProjectService(
        cast("Database", _FakeDatabase()),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-test"),
    )

    doc_a = _doc("Project A")
    doc_b = _doc("Project B DIFFERENT")

    first = await service.create(owner, doc_a, "idem-key-1")
    assert first.title == "Project A"
    assert insert_calls == 1

    replay = await service.create(owner, doc_a, "idem-key-1")
    assert replay.id == first.id
    assert insert_calls == 1

    with pytest.raises(
        RevisionConflict, match="同一个幂等键不能用于不同的项目内容"
    ):
        await service.create(owner, doc_b, "idem-key-1")

    with pytest.raises(ValidationFailed, match="Idempotency-Key"):
        await service.create(owner, doc_a, "   ")


@pytest.mark.parametrize(
    "raw_key",
    ["x" * 257, "bad\nkey", "bad\x00key"],
    ids=("too_long", "newline", "nul"),
)
async def test_service_create_rejects_invalid_idempotency_keys(
    raw_key: str,
) -> None:
    """验证直调服务创建接口拒绝超长或含不可打印字符的幂等键。

    Args: raw_key。
    """
    service = ProjectService(
        cast("Database", _FakeDatabase()),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-test"),
    )
    with pytest.raises(ValidationFailed, match="Idempotency-Key"):
        await service.create(uuid4(), _doc("Invalid Key"), raw_key)


async def test_create_miss_computes_digest_and_meter_count_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证首次创建与冷缓存回源均不重复计算图摘要或节点计数。

    Args: monkeypatch。
    """
    owner = uuid4()
    stored: dict[UUID, Any] = {}
    append_calls = 0
    digest_calls = 0
    meter_calls = 0
    original_digest = projects_module._document_digest
    original_meter = projects_module.meter_count

    def counting_digest(document: HierarchyDocument) -> str:
        """统计文档摘要调用次数并委托原函数计算。Args: document。"""
        nonlocal digest_calls
        digest_calls += 1
        return original_digest(document)

    def counting_meter(document: HierarchyDocument) -> int:
        """统计计量节点计数调用次数并委托原函数计算。Args: document。"""
        nonlocal meter_calls
        meter_calls += 1
        return original_meter(document)

    async def insert_project(
        _session: AsyncSession, values: dict[str, Any]
    ) -> bool:
        """记录新建项目并返回是否首次写入。Args: _session, values。"""
        pid = values["id"]
        if pid in stored:
            return False
        stored[pid] = SimpleNamespace(
            id=pid,
            owner_id=values["owner_id"],
            title=values["title"],
            revision=1,
            node_count=values["node_count"],
            document=values["document"],
            creation_hash=values["creation_hash"],
            created_at=datetime(2026, 12, 18, 0, 0, tzinfo=UTC),
        )
        return True

    async def require_project(
        _session: AsyncSession, _owner: UUID, project_id: UUID
    ) -> Any:
        """返回已保存的测试项目记录。Args: _session, _owner, project_id。"""
        return stored[project_id]

    async def append_version(_session: AsyncSession, _project: Any) -> None:
        """记录版本追加调用次数。Args: _session, _project。"""
        nonlocal append_calls
        append_calls += 1

    monkeypatch.setattr(projects_module, "_document_digest", counting_digest)
    monkeypatch.setattr(projects_module, "meter_count", counting_meter)
    monkeypatch.setattr(crud, "insert_project", insert_project)
    monkeypatch.setattr(projects_module, "require_project", require_project)
    monkeypatch.setattr(crud, "append_version", append_version)

    doc_a = _doc("Project A")
    doc_b = _doc("Project B")

    first_service = ProjectService(
        cast("Database", _FakeDatabase()),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-miss"),
    )
    created = await first_service.create(owner, doc_a, "idem-key-miss")
    assert created.node_count == 33
    assert digest_calls == 1
    assert meter_calls == 1
    assert append_calls == 1

    cold_service = ProjectService(
        cast("Database", _FakeDatabase()),
        IdempotencyStore(cache=InMemoryCache(), namespace="hierarchy-cold"),
    )
    digest_calls = 0
    meter_calls = 0
    replayed = await cold_service.create(owner, doc_a, "idem-key-miss")
    assert replayed.id == created.id
    assert digest_calls == 1
    assert meter_calls == 1
    assert append_calls == 1

    cold_conflict_service = ProjectService(
        cast("Database", _FakeDatabase()),
        IdempotencyStore(
            cache=InMemoryCache(), namespace="hierarchy-cold-conflict"
        ),
    )
    with pytest.raises(
        RevisionConflict, match="同一个幂等键不能用于不同的项目内容"
    ):
        await cold_conflict_service.create(owner, doc_b, "idem-key-miss")

    digest_calls = 0
    meter_calls = 0
    unkeyed = await cold_service.create(owner, doc_a, None)
    assert unkeyed.id != created.id
    assert digest_calls == 1
    assert meter_calls == 1
    assert append_calls == 2
