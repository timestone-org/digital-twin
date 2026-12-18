"""索引 worker 的真实事务、失败冷却与短事务搜索。"""

import uuid

import pytest
from conftest import AppContext, SignHeaders
from integration.collect_helpers import create_points, create_source, point_item
from pydantic import SecretStr

from platform_server.ai_client import AiClient
from platform_server.apps.collect.api import point_embeddings as api_module
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.services import (
    point_embedding_state as state_module,
)
from platform_server.apps.collect.services import (
    point_index_worker as worker_module,
)
from platform_server.apps.collect.services import point_search as search_module
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
)
from platform_server.apps.collect.services.point_index_worker import (
    PointIndexWorker,
)
from platform_server.apps.collect.services.point_search import PointSearch

pytestmark = pytest.mark.requires_postgres
SIG_A = "a" * 64
SIG_B = "b" * 64
PROFILE = PointEmbeddingProfile(
    AiClient("http://ai.test", SecretStr("test")),
    SIG_A,
    purpose="platform.embedding",
    provider_name="模型服务A",
    model_name="embed-a",
    dimensions=2,
    is_fallback=False,
)
PROFILE_B = PointEmbeddingProfile(
    AiClient("http://ai.test", SecretStr("test")),
    SIG_B,
    purpose="platform.embedding",
    provider_name="模型服务B",
    model_name="embed-b",
    dimensions=2,
    is_fallback=False,
)


async def profile(_client: object) -> PointEmbeddingProfile:
    return PROFILE


async def profile_b(_client: object) -> PointEmbeddingProfile:
    return PROFILE_B


async def embedded(_profile: object, texts: list[str]) -> list[list[float]]:
    return [[1.0, 0.0] for _ in texts]


async def failed(_profile: object, _texts: list[str]) -> list[list[float]]:
    raise RuntimeError("fake embedding unavailable")


async def test_worker_builds_index_and_search_reads_it(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = await create_source(app_context.client)
    await create_points(
        app_context.client, source["id"], point_item(description="送风测温")
    )
    monkeypatch.setattr(worker_module, "load_profile", profile)
    monkeypatch.setattr(worker_module, "embed_texts", embedded)
    worker = PointIndexWorker(app_context.sessions, None)
    assert await worker.run_once() == 1
    assert await worker.run_once() == 0
    monkeypatch.setattr(search_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "embed_texts", embedded)
    result = await PointSearch(app_context.sessions, None).search(
        "热不热", uuid.UUID(source["id"]), 6
    )
    assert result.mode == "hybrid"
    assert result.pending_count == 0
    assert len(result.items) == 1
    assert result.note is None


async def test_embedding_failure_is_cooled_down_and_search_declares_degradation(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = await create_source(app_context.client)
    await create_points(app_context.client, source["id"])
    monkeypatch.setattr(worker_module, "load_profile", profile)
    monkeypatch.setattr(worker_module, "embed_texts", failed)
    worker = PointIndexWorker(app_context.sessions, None)
    with pytest.raises(RuntimeError, match="unavailable"):
        await worker.run_once()
    assert (
        await point_semantic.pending(app_context.session, PROFILE.signature)
        == []
    )
    monkeypatch.setattr(search_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "embed_texts", failed)
    result = await PointSearch(app_context.sessions, None).search(
        "出口", uuid.UUID(source["id"]), 6
    )
    assert result.mode == "keyword"
    assert result.note is not None
    assert "暂不可用" in result.note
    assert len(result.items) == 1


async def test_unindexed_points_are_reported_even_when_semantic_query_succeeds(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = await create_source(app_context.client)
    await create_points(app_context.client, source["id"])
    monkeypatch.setattr(search_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "embed_texts", embedded)
    result = await PointSearch(app_context.sessions, None).search(
        "出口", uuid.UUID(source["id"]), 6
    )
    assert result.mode == "hybrid"
    assert result.pending_count == 1
    assert result.note is not None
    assert "等待语义索引" in result.note


async def test_missing_profile_does_not_block_worker(
    app_context: AppContext,
) -> None:
    assert await PointIndexWorker(app_context.sessions, None).run_once() == 0


async def test_model_switch_pauses_worker_until_manual_rebuild(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = await create_source(app_context.client)
    await create_points(
        app_context.client, source["id"], point_item(description="循环水箱液位")
    )
    monkeypatch.setattr(worker_module, "load_profile", profile)
    monkeypatch.setattr(worker_module, "embed_texts", embedded)
    monkeypatch.setattr(state_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "load_profile", profile)
    monkeypatch.setattr(search_module, "embed_texts", embedded)
    fake_ai = PROFILE.client
    worker = PointIndexWorker(app_context.sessions, fake_ai)
    assert await worker.run_once() == 1

    ready = await state_module.read_status(app_context.sessions, fake_ai)
    assert ready.status == "ready"
    assert ready.is_rebuild_required is False
    assert ready.indexed_points == 1
    assert ready.active is not None
    assert ready.active.model_name == "embed-a"

    # 切换模型后，worker 暂停自动重算，状态标记待重建，检索降级为关键词
    monkeypatch.setattr(worker_module, "load_profile", profile_b)
    monkeypatch.setattr(state_module, "load_profile", profile_b)
    monkeypatch.setattr(search_module, "load_profile", profile_b)
    assert await worker.run_once() == 0

    switched = await state_module.read_status(app_context.sessions, fake_ai)
    assert switched.status == "needs_rebuild"
    assert switched.is_rebuild_required is True
    assert switched.indexed_points == 0
    assert switched.pending_points == 1
    assert switched.active_indexed_points == 1
    assert switched.configured is not None
    assert switched.configured.model_name == "embed-b"
    assert switched.active is not None
    assert switched.active.model_name == "embed-a"

    degraded = await PointSearch(app_context.sessions, fake_ai).search(
        "循环水箱", uuid.UUID(source["id"]), 6
    )
    assert degraded.mode == "keyword"
    assert degraded.note is not None
    assert "重新生成向量" in degraded.note

    # 手动点击重新生成向量后，worker 立即开始按新模型重建
    rebuilt = await state_module.trigger_rebuild(
        app_context.sessions, fake_ai, actor="admin-1"
    )
    assert rebuilt.status == "rebuilding"
    assert rebuilt.is_rebuild_required is False
    assert rebuilt.rebuild_epoch == 1
    assert rebuilt.pending_points == 1

    assert await worker.run_once() == 1
    after = await state_module.read_status(app_context.sessions, fake_ai)
    assert after.status == "ready"
    assert after.indexed_points == 1
    assert after.active is not None
    assert after.active.model_name == "embed-b"

    hybrid = await PointSearch(app_context.sessions, fake_ai).search(
        "热不热", uuid.UUID(source["id"]), 6
    )
    assert hybrid.mode == "hybrid"
    assert hybrid.pending_count == 0
    assert len(hybrid.items) == 1

    # 同模型再次强制重新生成向量：递增代次，点位重新进入待处理并可重算
    forced = await state_module.trigger_rebuild(
        app_context.sessions, fake_ai, actor="admin-1"
    )
    assert forced.rebuild_epoch == 2
    assert forced.status == "rebuilding"
    assert forced.indexed_points == 0
    assert forced.pending_points == 1
    assert await worker.run_once() == 1


async def test_retry_failed_mode_clears_cooldown_immediately(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = await create_source(app_context.client)
    await create_points(app_context.client, source["id"])
    fake_ai = PROFILE.client
    monkeypatch.setattr(worker_module, "load_profile", profile)
    monkeypatch.setattr(worker_module, "embed_texts", failed)
    monkeypatch.setattr(state_module, "load_profile", profile)
    worker = PointIndexWorker(app_context.sessions, fake_ai)
    with pytest.raises(RuntimeError, match="unavailable"):
        await worker.run_once()
    status = await state_module.read_status(app_context.sessions, fake_ai)
    assert status.status == "rebuilding"
    assert status.failed_points == 1

    monkeypatch.setattr(worker_module, "embed_texts", embedded)
    # 冷却期内 worker 不会重复取失败点位
    assert await worker.run_once() == 0
    await state_module.trigger_rebuild(
        app_context.sessions, fake_ai, actor="admin-1", mode="retry_failed"
    )
    assert await worker.run_once() == 1
    done = await state_module.read_status(app_context.sessions, fake_ai)
    assert done.status == "ready"
    assert done.failed_points == 0


async def test_point_embedding_api_enforces_llm_permissions_and_idempotency(
    app_context: AppContext,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = await create_source(app_context.client)
    await create_points(app_context.client, source["id"])
    monkeypatch.setattr(
        api_module, "point_sessions", lambda _c: app_context.sessions
    )
    monkeypatch.setattr(api_module, "point_ai", lambda _c: PROFILE.client)
    monkeypatch.setattr(state_module, "load_profile", profile)
    url = "/api/v1/platform/llm-point-embeddings"

    denied_get = await app_context.client.get(
        url, headers=sign(codes=["collect:view"])
    )
    assert denied_get.status_code == 403

    view_get = await app_context.client.get(
        url, headers=sign(codes=["llm:view"])
    )
    assert view_get.status_code == 200
    assert view_get.json()["data"]["total_points"] == 1

    denied_post = await app_context.client.post(
        f"{url}:rebuild", headers=sign(codes=["llm:view"])
    )
    assert denied_post.status_code == 403

    headers = {**sign(codes=["llm:manage"]), "Idempotency-Key": "rebuild-k1"}
    first = await app_context.client.post(f"{url}:rebuild", headers=headers)
    assert first.status_code == 202
    assert first.json()["data"]["rebuild_epoch"] == 1

    replayed = await app_context.client.post(f"{url}:rebuild", headers=headers)
    assert replayed.status_code == 202
    assert replayed.json()["data"]["rebuild_epoch"] == 1

    # 未配置嵌入模型时返回 409
    async def none_profile(_client: object) -> None:
        return None

    monkeypatch.setattr(state_module, "load_profile", none_profile)
    unconfigured = await app_context.client.post(
        f"{url}:rebuild",
        headers={**sign(codes=["llm:manage"]), "Idempotency-Key": "rebuild-k2"},
    )
    assert unconfigured.status_code == 409
