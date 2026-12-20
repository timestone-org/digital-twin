"""验证点位语义索引任务构建、失败冷却、模型切换重建与接口权限契约。"""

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
SIG_A = "a" * 64  # 模型 A 的标识签名
SIG_B = "b" * 64  # 模型 B 的标识签名
PROFILE = PointEmbeddingProfile(  # 测试嵌入配置 A
    AiClient("http://ai.test", SecretStr("test")),
    SIG_A,
    purpose="platform.embedding",
    provider_name="模型服务A",
    model_name="embed-a",
    dimensions=2,
    is_fallback=False,
)
PROFILE_B = PointEmbeddingProfile(  # 测试嵌入配置 B
    AiClient("http://ai.test", SecretStr("test")),
    SIG_B,
    purpose="platform.embedding",
    provider_name="模型服务B",
    model_name="embed-b",
    dimensions=2,
    is_fallback=False,
)


async def profile(_client: object) -> PointEmbeddingProfile:
    """返回测试嵌入配置 A。Args: _client。"""
    return PROFILE


async def profile_b(_client: object) -> PointEmbeddingProfile:
    """返回测试嵌入配置 B。Args: _client。"""
    return PROFILE_B


async def embedded(_profile: object, texts: list[str]) -> list[list[float]]:
    """返回固定长度的测试向量列表。Args: _profile, texts。"""
    return [[1.0, 0.0] for _ in texts]


async def failed(_profile: object, _texts: list[str]) -> list[list[float]]:
    """模拟向量生成不可用错误。Args: _profile, _texts。"""
    raise RuntimeError("fake embedding unavailable")


async def test_worker_builds_index_and_search_reads_it(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证索引任务构建后可供混合检索读取。Args: app_context, monkeypatch。"""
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
    """验证向量化失败后进入冷却并使检索降级为关键词模式。

    Args: app_context, monkeypatch。
    """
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
    """验证语义检索成功时仍会报告待索引点位数量。

    Args: app_context, monkeypatch。
    """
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
    """验证缺少嵌入配置时索引任务不会阻塞。Args: app_context。"""
    assert await PointIndexWorker(app_context.sessions, None).run_once() == 0


async def test_model_switch_pauses_worker_until_manual_rebuild(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证切换嵌入模型后暂停自动更新直至手动触发重建。

    Args: app_context, monkeypatch。
    """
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
    """验证失败重试模式会立即解除冷却并重新处理点位。

    Args: app_context, monkeypatch。
    """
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
    """验证点位向量接口的权限控制、幂等性与未配置模型冲突。

    Args: app_context, sign, monkeypatch。
    """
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

    async def none_profile(_client: object) -> None:
        """模拟未配置嵌入模型的返回值。Args: _client。"""
        return None  # noqa: RET501  # 空桩函数返回 None

    monkeypatch.setattr(state_module, "load_profile", none_profile)
    unconfigured = await app_context.client.post(
        f"{url}:rebuild",
        headers={**sign(codes=["llm:manage"]), "Idempotency-Key": "rebuild-k2"},
    )
    assert unconfigured.status_code == 409
