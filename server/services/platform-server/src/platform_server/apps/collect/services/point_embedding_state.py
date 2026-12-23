"""管理点位智能搜索嵌入模型状态与向量重建编排。"""

from collections.abc import Awaitable, Callable
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient
from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.errors import PointEmbeddingNotConfigured
from platform_server.apps.collect.models import CollectPointEmbeddingState
from platform_server.apps.collect.schemas.point_search import (
    PointEmbeddingIndexState,
    PointEmbeddingModelOut,
    PointEmbeddingRebuildMode,
    PointEmbeddingStatusOut,
)
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
    PointSessions,
    load_profile,
)

_logger = get_logger("platform.collect.embedding_state")
WAKE_CHANNEL = "platform:collect:point-index:wake"  # 索引工作进程唤醒频道
WakeCallback = Callable[[], Awaitable[None]]


@dataclass(frozen=True)
class RuntimeEmbeddingState:
    """运行期解析后的嵌入空间状态与待重建判定。"""

    active_signature: str | None
    storage_signature: str | None
    rebuild_epoch: int
    is_rebuild_required: bool
    active_model: PointEmbeddingModelOut | None
    rebuild_requested_at: datetime | None


def _model_from_profile(
    profile: PointEmbeddingProfile | None,
) -> PointEmbeddingModelOut | None:
    """将嵌入空间配置转换为对外模型信息。Args: profile。"""
    if profile is None:
        return None
    return PointEmbeddingModelOut(
        purpose=profile.purpose,
        provider_name=profile.provider_name,
        model_name=profile.model_name,
        dimensions=profile.dimensions,
        is_fallback=profile.is_fallback,
    )


def _model_from_state(
    state: CollectPointEmbeddingState,
    fallback: PointEmbeddingProfile | None,
) -> PointEmbeddingModelOut | None:
    """根据状态记录与回退配置提取对外模型信息。Args: state, fallback。"""
    if (
        state.active_provider_name is not None
        or state.active_model_name is not None
        or state.active_dimensions is not None
    ):
        return PointEmbeddingModelOut(
            purpose=state.active_purpose,
            provider_name=state.active_provider_name,
            model_name=state.active_model_name,
            dimensions=state.active_dimensions,
            is_fallback=False,
        )
    if fallback is not None and state.active_signature == fallback.signature:
        return _model_from_profile(fallback)
    return None


def _sync_state_metadata(
    state: CollectPointEmbeddingState, profile: PointEmbeddingProfile
) -> None:
    """补全状态记录中缺失的模型元数据字段。Args: state, profile。"""
    if state.active_provider_name is None:
        state.active_provider_name = profile.provider_name
    if state.active_model_name is None:
        state.active_model_name = profile.model_name
    if state.active_dimensions is None:
        state.active_dimensions = profile.dimensions
    if state.active_purpose is None:
        state.active_purpose = profile.purpose


async def _open_sessions(
    stack: AsyncExitStack,
    database: PointSessions,
    vector_database: PointSessions | None,
) -> tuple[AsyncSession, AsyncSession]:
    """按是否分库打开关系库与向量库会话。

    Args: stack, database, vector_database。
    """
    session = await stack.enter_async_context(database.session())
    if vector_database is None or vector_database is database:
        return session, session
    vector_session = await stack.enter_async_context(vector_database.session())
    return session, vector_session


async def resolve_runtime_state(
    session: AsyncSession,
    configured: PointEmbeddingProfile | None,
    *,
    should_bootstrap: bool = False,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> RuntimeEmbeddingState:
    """比对当前配置与持久化状态以确定运行状态。

    Args: session, configured, should_bootstrap, vector_session, vector_client。
    """
    state = await point_semantic.read_state(session)
    if state is not None and state.active_signature is not None:
        is_matched = (
            configured is not None
            and state.active_signature == configured.signature
        )
        if should_bootstrap and is_matched and configured is not None:
            _sync_state_metadata(state, configured)
        stored = point_semantic.storage_signature(
            state.active_signature, state.rebuild_epoch
        )
        return RuntimeEmbeddingState(
            active_signature=state.active_signature,
            storage_signature=stored,
            rebuild_epoch=state.rebuild_epoch,
            is_rebuild_required=configured is not None and not is_matched,
            active_model=_model_from_state(state, configured),
            rebuild_requested_at=state.rebuild_requested_at,
        )
    return await _bootstrap_runtime_state(
        session,
        configured,
        should_bootstrap=should_bootstrap,
        vector_session=vector_session,
        vector_client=vector_client,
    )


async def _bootstrap_runtime_state(
    session: AsyncSession,
    configured: PointEmbeddingProfile | None,
    *,
    should_bootstrap: bool,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> RuntimeEmbeddingState:
    """初始化尚无活动记录时的运行期嵌入状态。

    Args: session, configured, should_bootstrap, vector_session, vector_client。
    """
    if vector_client is not None:
        dominant = await point_semantic.dominant_vector_signature(
            session, vector_client=vector_client
        )
    else:
        dominant = await point_semantic.dominant_vector_signature(
            session, vector_session=vector_session
        )
    if configured is None:
        return RuntimeEmbeddingState(
            active_signature=dominant,
            storage_signature=dominant,
            rebuild_epoch=0,
            is_rebuild_required=False,
            active_model=None,
            rebuild_requested_at=None,
        )
    if dominant is None or dominant == configured.signature:
        if should_bootstrap:
            row = await point_semantic.lock_or_create_state(session)
            if row.active_signature is None:
                row.active_signature = configured.signature
                _sync_state_metadata(row, configured)
        return RuntimeEmbeddingState(
            active_signature=configured.signature,
            storage_signature=configured.signature,
            rebuild_epoch=0,
            is_rebuild_required=False,
            active_model=_model_from_profile(configured),
            rebuild_requested_at=None,
        )
    if should_bootstrap:
        row = await point_semantic.lock_or_create_state(session)
        if row.active_signature is None:
            row.active_signature = dominant
    return RuntimeEmbeddingState(
        active_signature=dominant,
        storage_signature=dominant,
        rebuild_epoch=0,
        is_rebuild_required=True,
        active_model=None,
        rebuild_requested_at=None,
    )


def _describe_status(
    configured: PointEmbeddingProfile | None,
    runtime: RuntimeEmbeddingState,
    stats: point_semantic.PointIndexStats,
    *,
    is_unavailable: bool,
    unavailable_note: str | None,
) -> tuple[PointEmbeddingIndexState, str | None]:
    """生成点位嵌入索引的状态标识与说明文本。

    Args: configured, runtime, stats, is_unavailable, unavailable_note。
    """
    if is_unavailable:
        return "unavailable", unavailable_note
    if configured is None:
        return (
            "unconfigured",
            "尚未分配智能搜索嵌入模型，当前仅使用关键词检索",
        )
    if runtime.is_rebuild_required:
        return (
            "needs_rebuild",
            "智能搜索嵌入模型已更改，请点击「重新生成向量」后启用新模型语义检索",
        )
    if stats.pending_points > 0:
        suffix = (
            f"（其中 {stats.failed_points} 个失败待重试）"
            if stats.failed_points
            else ""
        )
        return (
            "rebuilding",
            f"正在生成点位向量，还有 {stats.pending_points} 个"
            f"点位待处理{suffix}",
        )
    return "ready", None


def _build_status_out(
    configured: PointEmbeddingProfile | None,
    runtime: RuntimeEmbeddingState,
    stats: point_semantic.PointIndexStats,
    *,
    is_unavailable: bool = False,
    unavailable_note: str | None = None,
) -> PointEmbeddingStatusOut:
    """组装对外返回的点位嵌入状态对象。

    Args: configured, runtime, stats, is_unavailable, unavailable_note。
    """
    status, note = _describe_status(
        configured,
        runtime,
        stats,
        is_unavailable=is_unavailable,
        unavailable_note=unavailable_note,
    )
    return PointEmbeddingStatusOut(
        status=status,
        is_rebuild_required=runtime.is_rebuild_required,
        total_points=stats.total_points,
        indexed_points=stats.indexed_points,
        pending_points=stats.pending_points,
        failed_points=stats.failed_points,
        active_indexed_points=stats.active_indexed_points,
        configured=_model_from_profile(configured),
        active=runtime.active_model,
        rebuild_epoch=runtime.rebuild_epoch,
        rebuild_requested_at=runtime.rebuild_requested_at,
        last_indexed_at=stats.last_indexed_at,
        note=note,
    )


async def read_status(
    database: PointSessions,
    ai: AiClient | None,
    *,
    vector_database: PointSessions | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> PointEmbeddingStatusOut:
    """查询点位智能搜索嵌入配置与索引进度。

    Args: database, ai, vector_database, vector_client。
    """
    configured: PointEmbeddingProfile | None = None
    is_unavailable = ai is None
    unavailable_note = "当前部署未启用 AI 服务" if ai is None else None
    if ai is not None:
        try:
            configured = await load_profile(ai)
        except Exception as error:
            _logger.warning(
                "point_embedding_status_ai_unavailable",
                "读取点位嵌入空间失败",
                error_type=type(error).__name__,
            )
            is_unavailable = True
            unavailable_note = "AI 服务暂不可用，请稍后重试"
    async with AsyncExitStack() as stack:
        session, vector_session = await _open_sessions(
            stack,
            database,
            None if vector_client is not None else vector_database,
        )
        if vector_client is not None:
            runtime = await resolve_runtime_state(
                session,
                configured,
                should_bootstrap=False,
                vector_client=vector_client,
            )
        else:
            runtime = await resolve_runtime_state(
                session,
                configured,
                should_bootstrap=False,
                vector_session=vector_session,
            )
        target_signature = (
            None
            if configured is None
            else (
                configured.signature
                if runtime.is_rebuild_required
                else runtime.storage_signature
            )
        )
        if vector_client is not None:
            stats = await point_semantic.index_stats(
                session,
                target_signature=target_signature,
                active_signature=runtime.storage_signature,
                vector_client=vector_client,
            )
        else:
            stats = await point_semantic.index_stats(
                session,
                target_signature=target_signature,
                active_signature=runtime.storage_signature,
                vector_session=vector_session,
            )
    return _build_status_out(
        configured,
        runtime,
        stats,
        is_unavailable=is_unavailable,
        unavailable_note=unavailable_note,
    )


async def _apply_rebuild(
    session: AsyncSession,
    configured: PointEmbeddingProfile,
    *,
    actor: str,
    mode: PointEmbeddingRebuildMode,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> PointEmbeddingStatusOut:
    """应用全量重建或失败重试请求并统计进度。

    Args: session, configured, actor, mode, vector_session, vector_client。
    """
    state = await point_semantic.lock_or_create_state(session)
    if (
        mode == "retry_failed"
        and state.active_signature == configured.signature
    ):
        target_signature = point_semantic.storage_signature(
            configured.signature, state.rebuild_epoch
        )
        if vector_client is not None:
            retried = await point_semantic.reset_failed_cooldown(
                session, target_signature, vector_client=vector_client
            )
        else:
            retried = await point_semantic.reset_failed_cooldown(
                session, target_signature, vector_session=vector_session
            )
        _logger.info(
            "point_embedding_retry_requested",
            "已触发失败点位向量重试",
            actor=actor,
            retried=retried,
            rebuild_epoch=state.rebuild_epoch,
        )
    else:
        state.active_signature = configured.signature
        state.active_provider_name = configured.provider_name
        state.active_model_name = configured.model_name
        state.active_dimensions = configured.dimensions
        state.active_purpose = configured.purpose
        state.rebuild_epoch = (state.rebuild_epoch or 0) + 1
        state.rebuild_requested_at = utcnow()
        state.rebuild_requested_by = actor
        await session.flush()
        target_signature = point_semantic.storage_signature(
            configured.signature, state.rebuild_epoch
        )
        _logger.info(
            "point_embedding_rebuild_requested",
            "已触发点位向量重新生成",
            actor=actor,
            rebuild_epoch=state.rebuild_epoch,
            purpose=configured.purpose,
            model=configured.model_name,
        )
    if vector_client is not None:
        stats = await point_semantic.index_stats(
            session,
            target_signature=target_signature,
            active_signature=target_signature,
            vector_client=vector_client,
        )
    else:
        stats = await point_semantic.index_stats(
            session,
            target_signature=target_signature,
            active_signature=target_signature,
            vector_session=vector_session,
        )
    runtime = RuntimeEmbeddingState(
        active_signature=state.active_signature,
        storage_signature=target_signature,
        rebuild_epoch=state.rebuild_epoch,
        is_rebuild_required=False,
        active_model=_model_from_state(state, configured),
        rebuild_requested_at=state.rebuild_requested_at,
    )
    return _build_status_out(configured, runtime, stats)


async def trigger_rebuild(
    database: PointSessions,
    ai: AiClient | None,
    *,
    actor: str,
    mode: PointEmbeddingRebuildMode = "full",
    wake: WakeCallback | None = None,
    vector_database: PointSessions | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> PointEmbeddingStatusOut:
    """确认当前嵌入模型并触发向量重建或重试。

    Args: database, ai, actor, mode, wake, vector_database, vector_client。
    """
    if ai is None:
        raise DependencyUnavailable("当前部署未启用 AI 服务")
    try:
        configured = await load_profile(ai)
    except Exception as error:
        raise DependencyUnavailable(
            "AI 服务暂不可用，无法读取嵌入模型配置"
        ) from error
    if configured is None:
        raise PointEmbeddingNotConfigured(
            "尚未配置智能搜索嵌入模型，请先在用途分配中选择嵌入模型"
        )
    async with AsyncExitStack() as stack:
        session, vector_session = await _open_sessions(
            stack,
            database,
            None if vector_client is not None else vector_database,
        )
        output = await _apply_rebuild(
            session,
            configured,
            actor=actor,
            mode=mode,
            vector_session=vector_session,
            vector_client=vector_client,
        )
    if wake is not None:
        try:
            await wake()
        except Exception as error:
            _logger.warning(
                "point_embedding_wake_failed",
                "通知点位索引工作进程失败，将由周期对账自动接续",
                error_type=type(error).__name__,
            )
    return output
