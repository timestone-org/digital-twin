"""空调开关机每日增量抽取、锁序防漂移与整窗替换落库的共享编排基元。"""

import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import PredictionKey
from platform_server.apps.hvac.models import AcShutdownBatch, AcStartupBatch
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.sessions import Sessions

DAILY_RUN_APPENDED = "appended"  # 日增量结果：已追加
DAILY_RUN_SKIPPED = "skipped"  # 日增量结果：已跳过

type DailyBatch = AcStartupBatch | AcShutdownBatch


@dataclass(frozen=True)
class DailyRun:
    """一次日增量的执行结果。"""

    outcome: str
    appended: int = 0
    replaced: int = 0
    reason: str | None = None


class DailyWindowLike(Protocol):
    """带写入归属区间起止时刻的日增量时间窗协议。"""

    @property
    def write_start(self) -> datetime:
        """返回写入归属窗口左端点。"""
        ...

    @property
    def write_end(self) -> datetime:
        """返回写入归属窗口右端点。"""
        ...


class FindCurrentBatchFn[BatchT: DailyBatch](Protocol):
    """查询房间当前生效批次（支持按需加行锁）的回调协议。"""

    async def __call__(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> BatchT | None:
        """查询当前生效批次。Args: session, room_id, should_lock。"""
        ...


class LoadConfigFn(Protocol):
    """加载房间当前有效配置（支持按需锁机组行）的回调协议。"""

    async def __call__(
        self, session: AsyncSession, *, should_lock_units: bool = False
    ) -> RoomConfiguration:
        """加载房间配置。Args: session, should_lock_units。"""
        ...


class ReplaceWindowFn[RowT](Protocol):
    """整窗替换批次事件行的回调协议。"""

    async def __call__(
        self,
        session: AsyncSession,
        *,
        batch_id: uuid.UUID,
        window: TimeWindow,
        episodes: Sequence[RowT],
    ) -> int:
        """按窗口替换事件行并返回替换条数。

        Args: session, batch_id, window, episodes。
        """
        ...


@dataclass(frozen=True)
class DailyAppendSpec[
    BatchT: DailyBatch,
    ContextT,
    WindowT: DailyWindowLike,
    EpisodeT,
    ResolvedT,
    RowT,
]:
    """参数化日增量抽取、预测解析与加锁落库的依赖钩子。"""

    find_current: FindCurrentBatchFn[BatchT]
    load_config: LoadConfigFn
    with_configuration: Callable[[ContextT, RoomConfiguration], ContextT]
    fingerprint_mismatch: Callable[[BatchT, ContextT], str | None]
    to_batch_context: Callable[[BatchT, ContextT], ContextT]
    build_window: Callable[[TimeWindow, ContextT, ContextT], WindowT]
    extract_window: Callable[[ContextT, WindowT], Awaitable[list[EpisodeT]]]
    resolve_predictions: Callable[
        [Sessions, ContextT, uuid.UUID, list[EpisodeT]],
        Awaitable[dict[PredictionKey, ResolvedT]],
    ]
    expected_fingerprint: Callable[[RoomConfiguration, ContextT], str]
    episode_key: Callable[[EpisodeT], PredictionKey]
    to_episode_row: Callable[[BatchT, EpisodeT, ResolvedT | None], RowT]
    replace_window: ReplaceWindowFn[RowT]
    persist_predictions: Callable[
        [AsyncSession, uuid.UUID, dict[PredictionKey, ResolvedT]],
        Awaitable[None],
    ]
    count_episodes: Callable[[AsyncSession, uuid.UUID], Awaitable[int]]
    no_batch_reason: str
    no_snapshot_reason: str
    drift_reason: str


async def append_daily_window[
    BatchT: DailyBatch,
    ContextT,
    WindowT: DailyWindowLike,
    EpisodeT,
    ResolvedT,
    RowT,
](
    sessions: Sessions,
    context: ContextT,
    *,
    room_id: uuid.UUID,
    bounds: TimeWindow,
    spec: DailyAppendSpec[BatchT, ContextT, WindowT, EpisodeT, ResolvedT, RowT],
) -> DailyRun:
    """执行单房间单业务日增量：只读快照、外库抽取、预测解析与加锁整窗替换。

    Args: sessions, context, room_id, bounds, spec。
    """
    async with sessions.session() as read:
        prepared = await _prepare_daily_snapshot(read, context, room_id, spec)
    if isinstance(prepared, DailyRun):
        return prepared
    batch_id, frozen = prepared
    window = spec.build_window(bounds, context, frozen)
    episodes = await spec.extract_window(frozen, window)
    predictions = await spec.resolve_predictions(
        sessions, frozen, room_id, episodes
    )
    async with sessions.session() as write:
        current = await spec.load_config(write, should_lock_units=True)
        batch = await spec.find_current(write, room_id, should_lock=True)
        if (
            batch is None
            or batch.id != batch_id
            or spec.expected_fingerprint(current, frozen)
            != batch.params_fingerprint
        ):
            return DailyRun(outcome=DAILY_RUN_SKIPPED, reason=spec.drift_reason)
        return await _write_daily_window(
            write,
            batch,
            TimeWindow(start=window.write_start, end=window.write_end),
            episodes,
            predictions,
            spec,
        )


async def _prepare_daily_snapshot[
    BatchT: DailyBatch,
    ContextT,
    WindowT: DailyWindowLike,
    EpisodeT,
    ResolvedT,
    RowT,
](
    session: AsyncSession,
    context: ContextT,
    room_id: uuid.UUID,
    spec: DailyAppendSpec[BatchT, ContextT, WindowT, EpisodeT, ResolvedT, RowT],
) -> tuple[uuid.UUID, ContextT] | DailyRun:
    """准备日增量所需的当前批次标识与冻结抽取上下文。

    Args: session, context, room_id, spec。
    """
    batch = await spec.find_current(session, room_id)
    if batch is None:
        return DailyRun(outcome=DAILY_RUN_SKIPPED, reason=spec.no_batch_reason)
    configuration = await spec.load_config(session)
    with_config = spec.with_configuration(context, configuration)
    if batch.configuration_snapshot is None:
        return DailyRun(
            outcome=DAILY_RUN_SKIPPED, reason=spec.no_snapshot_reason
        )
    mismatch = spec.fingerprint_mismatch(batch, with_config)
    if mismatch is not None:
        return DailyRun(outcome=DAILY_RUN_SKIPPED, reason=mismatch)
    return batch.id, spec.to_batch_context(batch, with_config)


async def _write_daily_window[
    BatchT: DailyBatch,
    ContextT,
    WindowT: DailyWindowLike,
    EpisodeT,
    ResolvedT,
    RowT,
](
    session: AsyncSession,
    batch: BatchT,
    window: TimeWindow,
    episodes: list[EpisodeT],
    predictions: dict[PredictionKey, ResolvedT],
    spec: DailyAppendSpec[BatchT, ContextT, WindowT, EpisodeT, ResolvedT, RowT],
) -> DailyRun:
    """按窗口替换事件行、落库新预测并推进批次窗口右端与总数。

    Args: session, batch, window, episodes, predictions, spec。
    """
    replaced = await spec.replace_window(
        session,
        batch_id=batch.id,
        window=window,
        episodes=[
            spec.to_episode_row(
                batch, episode, predictions.get(spec.episode_key(episode))
            )
            for episode in episodes
        ],
    )
    await spec.persist_predictions(session, batch.room_id, predictions)
    batch.window_end = max(batch.window_end, window.end)
    batch.episode_count = await spec.count_episodes(session, batch.id)
    await session.flush()
    return DailyRun(
        outcome=DAILY_RUN_APPENDED,
        appended=len(episodes),
        replaced=replaced,
    )
