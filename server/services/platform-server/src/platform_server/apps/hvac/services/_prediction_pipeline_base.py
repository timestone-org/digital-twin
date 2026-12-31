"""提供开关机模型生效时间线与事件预测记录共用的纯逻辑及参数化编排基元。"""

import uuid
from bisect import bisect_right
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import PredictionKey, workflow_binding
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcShutdownEpisode,
    AcStartupEpisode,
    AcWorkflowBinding,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.prediction_modes import PredictionMode
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    ModelHistoryRow,
    TimelineSnapshot,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownEpisode,
)
from platform_server.apps.hvac.services.ac_startup_rules import Episode
from platform_server.apps.hvac.services.ac_workflow import WorkflowTargets
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

type HistoryRecordRow = RoomStartupModelHistory | RoomShutdownModelHistory
type EpisodeKeyLike = (
    Episode | AcStartupEpisode | ShutdownEpisode | AcShutdownEpisode
)


class BuildHistoryRowFn[HistoryT: HistoryRecordRow](Protocol):
    """构造房间模型时间线持久化实体行的回调协议。"""

    def __call__(
        self,
        *,
        room_id: uuid.UUID,
        effective_at: datetime,
        model_id: uuid.UUID | None,
        bindings_json: list[dict[str, object]],
        updated_by: str,
    ) -> HistoryT:
        """构造时间线行。

        Args: room_id, effective_at, model_id, bindings_json, updated_by。
        """
        ...


class SeedSyncFn(Protocol):
    """启动补基线时同步单房间时间线的回调协议。"""

    async def __call__(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        actor: str,
        timezone: str,
        effective_at: datetime,
    ) -> object:
        """同步单房间时间线。

        Args: session, room_id, actor, timezone, effective_at。
        """
        ...


@dataclass(frozen=True)
class HistoryWriteRequest:
    """追加房间生效模型时间线记录所需的写入参数。"""

    model_id: uuid.UUID | None
    snapshot: list[dict[str, object]]
    actor: str
    effective_at: datetime | None = None


@dataclass(frozen=True)
class ActiveModelSpec[ActiveT]:
    """解析房间当前唯一生效预测配置所需的策略与构造钩子。"""

    ordered_models: Callable[
        [AsyncSession, uuid.UUID], Awaitable[list[AcModel]]
    ]
    load_targets_fn: Callable[
        [AsyncSession, uuid.UUID, str], Awaitable[WorkflowTargets | None]
    ]
    kind: str
    build_active: Callable[
        [uuid.UUID, WorkflowTargets, list[dict[str, object]]], ActiveT
    ]


@dataclass(frozen=True)
class BindingStateSpec:
    """不校验配置指纹时按绑定行解析房间生效模型快照的策略。"""

    ordered_models: Callable[
        [AsyncSession, uuid.UUID], Awaitable[list[AcModel]]
    ]
    load_versions: Callable[
        [AsyncSession, Collection[uuid.UUID]],
        Awaitable[dict[uuid.UUID, FrozenRegression]],
    ]
    kind: str
    should_filter_serving: Callable[[AcModel], bool]


@dataclass(frozen=True)
class ScoreTarget[EpisodeT: EpisodeKeyLike]:
    """待推理事件与匹配到的冻结工作流版本信息。"""

    key: PredictionKey
    episode: EpisodeT
    model_id: uuid.UUID | None
    version: FrozenRegression
    source: str


@dataclass(frozen=True)
class TimelinePlanSpec[StoredT, HistoryT: ModelHistoryRow, ResolvedT]:
    """按持久留存表与房间模型时间线规划待推理目标的依赖钩子。"""

    map_saved: Callable[
        [AsyncSession, uuid.UUID, Sequence[datetime]],
        Awaitable[dict[PredictionKey, StoredT]],
    ]
    list_history: Callable[
        [AsyncSession, uuid.UUID], Awaitable[Sequence[HistoryT]]
    ]
    parse_row: Callable[[HistoryT], TimelineSnapshot]
    from_stored: Callable[[StoredT], ResolvedT]
    load_versions: Callable[
        [AsyncSession, Collection[uuid.UUID]],
        Awaitable[dict[uuid.UUID, FrozenRegression]],
    ]


def versions_for_kind(
    targets: WorkflowTargets, kind: str
) -> dict[tuple[str, ...], uuid.UUID]:
    """从工作流目标集合中按用途过滤提取作用域到版本 ID 的映射。

    Args: targets, kind。
    """
    return {
        scope: version.id
        for (target_kind, scope), version in targets.targets.items()
        if target_kind == kind
    }


def mapping_from_binding_rows(
    rows: Sequence[workflow_binding.WorkflowBindingRow],
    versions: Mapping[uuid.UUID, FrozenRegression],
    serving: set[tuple[str, ...]] | None,
) -> dict[tuple[str, ...], uuid.UUID]:
    """将工作流绑定行映射为作用域版本字典，按需校验精确组合是否在服务组合内。

    Args: rows, versions, serving。
    """
    found: dict[tuple[str, ...], uuid.UUID] = {}
    for row in rows:
        if row.model_version_id not in versions:
            continue
        if isinstance(row, AcWorkflowBinding):
            scope: tuple[str, ...] = (row.serial,) if row.serial else ()
        else:
            scope = tuple(sorted(row.running_set))
            if serving is not None and scope not in serving:
                continue
        found[scope] = row.model_version_id
    return found


def sort_room_models(
    models: Sequence[AcModel], published: set[uuid.UUID]
) -> list[AcModel]:
    """按自动发布启用态、更新时间、训练时间与标识降序排列候选模型。

    Args: models, published。
    """
    return sorted(
        models,
        key=lambda model: (
            model.id in published,
            model.updated_at,
            model.trained_at is not None,
            model.trained_at or model.created_at,
            str(model.id),
        ),
        reverse=True,
    )


async def enabled_publications(
    session: AsyncSession, model_ids: Sequence[uuid.UUID]
) -> set[uuid.UUID]:
    """查询指定模型集合中已启用自动发布的模型标识集合。

    Args: session, model_ids。
    """
    if not model_ids:
        return set()
    rows = await session.scalars(
        select(AcModelPublication.model_id).where(
            AcModelPublication.model_id.in_(model_ids),
            AcModelPublication.is_enabled.is_(True),
        )
    )
    return set(rows.all())


async def room_models_and_publications(
    session: AsyncSession, room_id: uuid.UUID
) -> tuple[list[AcModel], set[uuid.UUID]]:
    """一次查询房间全部预测配置及其启用自动发布的模型集合。

    Args: session, room_id。
    """
    models = list(
        (
            await session.scalars(
                select(AcModel).where(AcModel.room_id == room_id)
            )
        ).all()
    )
    if not models:
        return [], set()
    published = await enabled_publications(
        session, [model.id for model in models]
    )
    return models, published


async def ordered_room_models(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    includes_mode: Callable[[PredictionMode | None], bool],
) -> list[AcModel]:
    """按发布态与最近更新时间降序返回房间指定模式的候选模型。

    Args: session, room_id, includes_mode。
    """
    models = list(
        (
            await session.scalars(
                select(AcModel).where(AcModel.room_id == room_id)
            )
        ).all()
    )
    filtered = [
        model for model in models if includes_mode(model.prediction_mode)
    ]
    if not filtered:
        return []
    published = await enabled_publications(
        session, [model.id for model in filtered]
    )
    return sort_room_models(filtered, published)


async def rooms_with_mode(
    session: AsyncSession,
    *,
    includes_mode: Callable[[PredictionMode | None], bool],
) -> set[uuid.UUID]:
    """查询所有包含符合指定预测模式配置的房间标识集合。

    Args: session, includes_mode。
    """
    rows = await session.execute(
        select(AcModel.room_id, AcModel.prediction_mode)
    )
    return {room_id for room_id, mode in rows.all() if includes_mode(mode)}


async def resolve_active_room_model[ActiveT](
    session: AsyncSession,
    room_id: uuid.UUID,
    timezone: str,
    spec: ActiveModelSpec[ActiveT],
) -> ActiveT | None:
    """按房间优先级选出首个具备目标用途冻结版本的生效预测配置。

    Args: session, room_id, timezone, spec。
    """
    candidates = await spec.ordered_models(session, room_id)
    for model in candidates:
        targets = await spec.load_targets_fn(session, model.id, timezone)
        if targets is None:
            continue
        mapping = versions_for_kind(targets, spec.kind)
        if mapping:
            return spec.build_active(
                model.id, targets, snapshot_bindings(mapping)
            )
    return None


async def record_room_model_history[HistoryT: HistoryRecordRow](
    session: AsyncSession,
    room_id: uuid.UUID,
    request: HistoryWriteRequest,
    *,
    latest_fn: Callable[[AsyncSession, uuid.UUID], Awaitable[HistoryT | None]],
    build_row: BuildHistoryRowFn[HistoryT],
) -> HistoryT | None:
    """生效模型或绑定快照发生变化时在同一事务内追加一条时间线记录。

    Args: session, room_id, request, latest_fn, build_row。
    """
    latest = await latest_fn(session, room_id)
    if latest is None and request.model_id is None:
        return None
    if (
        latest is not None
        and latest.model_id == request.model_id
        and latest.bindings_json == request.snapshot
    ):
        return None
    row = build_row(
        room_id=room_id,
        effective_at=request.effective_at or utcnow(),
        model_id=request.model_id,
        bindings_json=request.snapshot,
        updated_by=request.actor,
    )
    session.add(row)
    await session.flush()
    return row


async def current_state_from_binding_rows(
    session: AsyncSession,
    room_id: uuid.UUID,
    spec: BindingStateSpec,
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    """不校验外库配置指纹时按未归档有效绑定选出房间当前生效模型快照。

    Args: session, room_id, spec。
    """
    candidates = await spec.ordered_models(session, room_id)
    for model in candidates:
        rows = await workflow_binding.list_for_model(session, model.id)
        matching = [row for row in rows if row.kind == spec.kind]
        if not matching:
            continue
        versions = await spec.load_versions(
            session, {row.model_version_id for row in matching}
        )
        serving = (
            {tuple(sorted(group)) for group in model.serving_sets}
            if spec.should_filter_serving(model)
            else None
        )
        mapping = mapping_from_binding_rows(matching, versions, serving)
        if mapping:
            return model.id, snapshot_bindings(mapping)
    return None, []


async def seed_missing_room_model_histories(
    sessions: Sessions,
    timezone: str,
    *,
    rooms_with_history_fn: Callable[[AsyncSession], Awaitable[set[uuid.UUID]]],
    target_rooms_fn: Callable[[AsyncSession], Awaitable[set[uuid.UUID]]],
    sync_fn: SeedSyncFn,
) -> int:
    """为尚无时间线记录的存量配置房间幂等补记上线基线。

    Args: sessions, timezone, rooms_with_history_fn, target_rooms_fn, sync_fn。
    """
    async with sessions.session() as session:
        existing = await rooms_with_history_fn(session)
        room_ids = await target_rooms_fn(session)
        seeded = 0
        now = utcnow()
        for room_id in sorted(room_ids - existing):
            created = await sync_fn(
                session,
                room_id,
                actor="system:bootstrap",
                timezone=timezone,
                effective_at=now,
            )
            if created is not None:
                seeded += 1
        return seeded


def normalize_episode_key(episode: EpisodeKeyLike) -> PredictionKey:
    """规范化事件自然键 `(started_at, sorted running_set)`。Args: episode。"""
    return (episode.started_at, tuple(sorted(episode.running_set)))


def active_snapshot_at(
    history: Sequence[TimelineSnapshot],
    stamps: Sequence[datetime],
    at: datetime,
) -> TimelineSnapshot | None:
    """在按时间升序排列的快照列表中二分查找指定时刻的生效快照。

    Args: history, stamps, at。
    """
    index = bisect_right(stamps, at) - 1
    if index < 0:
        return None
    return history[index]


async def persist_new_prediction_rows[ResolvedT, RowT](
    session: AsyncSession,
    room_id: uuid.UUID,
    predictions: Mapping[PredictionKey, ResolvedT],
    *,
    is_new: Callable[[ResolvedT], bool],
    to_row: Callable[[uuid.UUID, PredictionKey, ResolvedT], RowT],
    upsert_many: Callable[[AsyncSession, Sequence[RowT]], Awaitable[None]],
) -> None:
    """筛选本轮新算出的预测结果并批量写入自然键留存表。

    Args: session, room_id, predictions, is_new, to_row, upsert_many。
    """
    rows = [
        to_row(room_id, key, item)
        for key, item in predictions.items()
        if is_new(item)
    ]
    if rows:
        await upsert_many(session, rows)


def build_active_score_targets[EpisodeT: EpisodeKeyLike](
    active_model_id: uuid.UUID,
    workflow_targets: WorkflowTargets,
    episodes: Sequence[EpisodeT],
    *,
    kind: str,
) -> list[ScoreTarget[EpisodeT]]:
    """按当前生效模型版本为批量回填事件构建待推理目标列表。

    Args: active_model_id, workflow_targets, episodes, kind。
    """
    versions = {
        scope: version
        for (target_kind, scope), version in workflow_targets.targets.items()
        if target_kind == kind
    }
    targets: list[ScoreTarget[EpisodeT]] = []
    for episode in episodes:
        key = normalize_episode_key(episode)
        version = versions.get(key[1]) or versions.get(())
        if version is None:
            continue
        targets.append(
            ScoreTarget(
                key=key,
                episode=episode,
                model_id=active_model_id,
                version=version,
                source=PREDICTION_SOURCE_BACKFILLED,
            )
        )
    return targets


def match_saved_and_timeline[
    EpisodeT: EpisodeKeyLike,
    StoredT,
    ResolvedT,
](
    episodes: Sequence[EpisodeT],
    saved: Mapping[PredictionKey, StoredT],
    history: Sequence[TimelineSnapshot],
    *,
    from_stored: Callable[[StoredT], ResolvedT],
) -> tuple[
    dict[PredictionKey, ResolvedT],
    list[tuple[PredictionKey, EpisodeT, uuid.UUID | None, uuid.UUID]],
]:
    """拆分可复用留存预测与需按历史时间线新算预测的事件。

    Args: episodes, saved, history, from_stored。
    """
    resolved: dict[PredictionKey, ResolvedT] = {}
    needed: list[
        tuple[PredictionKey, EpisodeT, uuid.UUID | None, uuid.UUID]
    ] = []
    stamps = [entry.effective_at for entry in history]
    for episode in episodes:
        key = normalize_episode_key(episode)
        stored = saved.get(key)
        if stored is not None:
            resolved[key] = from_stored(stored)
            continue
        matched = active_snapshot_at(history, stamps, episode.started_at)
        if matched is None:
            continue
        version_id = matched.version_for(key[1])
        if version_id is not None:
            needed.append((key, episode, matched.model_id, version_id))
    return resolved, needed


async def plan_from_timeline[
    EpisodeT: EpisodeKeyLike,
    StoredT,
    HistoryT: ModelHistoryRow,
    ResolvedT,
](
    sessions: Sessions,
    room_id: uuid.UUID,
    episodes: Sequence[EpisodeT],
    spec: TimelinePlanSpec[StoredT, HistoryT, ResolvedT],
) -> tuple[dict[PredictionKey, ResolvedT], list[ScoreTarget[EpisodeT]]]:
    """在短只读事务内读取留存预测、模型时间线与所需冻结回归版本。

    Args: sessions, room_id, episodes, spec。
    """
    moments = [episode.started_at for episode in episodes]
    async with sessions.session() as session:
        saved = await spec.map_saved(session, room_id, moments)
        history = [
            spec.parse_row(row)
            for row in await spec.list_history(session, room_id)
        ]
        resolved, needed = match_saved_and_timeline(
            episodes, saved, history, from_stored=spec.from_stored
        )
        version_ids = {version_id for _, _, _, version_id in needed}
        versions = (
            await spec.load_versions(session, version_ids)
            if version_ids
            else {}
        )
    targets = [
        ScoreTarget(
            key=key,
            episode=episode,
            model_id=model_id,
            version=versions[version_id],
            source=PREDICTION_SOURCE_RECORDED,
        )
        for key, episode, model_id, version_id in needed
        if version_id in versions
    ]
    return resolved, targets


async def resolve_extraction_predictions[EpisodeT: EpisodeKeyLike, ResolvedT](
    *,
    room_id: uuid.UUID,
    episodes: Sequence[EpisodeT],
    plan: Callable[
        [Sequence[EpisodeT]],
        Awaitable[
            tuple[dict[PredictionKey, ResolvedT], list[ScoreTarget[EpisodeT]]]
        ],
    ],
    score: (
        Callable[
            [Sequence[ScoreTarget[EpisodeT]]],
            Awaitable[dict[PredictionKey, ResolvedT]],
        ]
        | None
    ),
    on_scoring_failed: Callable[[uuid.UUID, int, Exception], None],
) -> dict[PredictionKey, ResolvedT]:
    """抽取/日增量写入前解析预测值：优先继承留存表，推理异常仅降级不阻塞落库。

    Args: room_id, episodes, plan, score, on_scoring_failed。
    """
    if not episodes:
        return {}
    existing, pending = await plan(episodes)
    if not pending or score is None:
        return existing
    try:
        scored = await score(pending)
    except Exception as error:
        on_scoring_failed(room_id, len(pending), error)
        return existing
    return {**existing, **scored}
