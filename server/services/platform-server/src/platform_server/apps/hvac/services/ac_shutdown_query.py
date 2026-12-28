"""关机事件面的读侧：事件列表、批次摘要与组合覆盖度。"""

import uuid
from datetime import datetime
from typing import Literal, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import FieldError, ValidationFailed
from lib.utils.timeutils import format_rfc3339
from lib.web import CursorPage, CursorParams, decode_cursor, encode_cursor
from platform_server.apps.hvac.crud import (
    EpisodePage,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_exclusion_crud,
    ac_shutdown_shard_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import RoomNotFound
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcShutdownExclusion,
)
from platform_server.apps.hvac.schemas import (
    MAX_FILTER_SERIALS,
    CombinationCoverageOut,
    ShutdownEpisodeOut,
    StartupBatchesOut,
    StartupBatchOut,
)
from platform_server.apps.hvac.services.ac_compliance_service import (
    effective_compliance,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
    read_shutdown_batch_configuration,
    shutdown_fingerprint,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_query import (
    CURSOR_TIME_FIELD,
    SOURCE_RANGE_BUDGET_S,
    EpisodeFilterQuery,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_sources import (
    check_source_ranges,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOMES
from platform_server.apps.hvac.startups import (
    BATCH_RETENTION,
    PREDICTION_SOURCES,
    SHARD_STATUS_DONE,
)


async def list_shutdown_episodes(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    cursor: CursorParams,
    filters: EpisodePage,
) -> CursorPage[ShutdownEpisodeOut]:
    """当前批次里的关机事件，最新在前，游标翻页。

    Args: session, room_id, cursor, filters。
    """
    await _require_room(session, room_id)
    current = await ac_shutdown_batch_crud.find_current(session, room_id)
    if current is None:
        return CursorPage[ShutdownEpisodeOut](
            items=[], next=None, has_more=False
        )
    window = EpisodePage(
        limit=cursor.limit,
        before=_anchor_of(cursor.after),
        outcome=filters.outcome,
        running_set=filters.running_set,
        prediction_source=filters.prediction_source,
        model_version_id=filters.model_version_id,
        started_at_gte=filters.started_at_gte,
        started_at_lt=filters.started_at_lt,
        should_include_excluded=filters.should_include_excluded,
        has_prediction=filters.has_prediction,
    )
    configuration = read_shutdown_batch_configuration(current)
    rows = await ac_shutdown_episode_crud.page_by_batch(
        session, current.id, window=window
    )
    excluded = await ac_shutdown_exclusion_crud.map_by_room(session, room_id)
    return _to_page(
        rows, limit=cursor.limit, excluded=excluded, configuration=configuration
    )


def parse_shutdown_filters(
    outcome: str | None,
    running_set: str | None,
    *,
    extra: EpisodeFilterQuery | None = None,
) -> EpisodePage:
    """把关机事件过滤参数收成条件对象，非法取值直接 422。

    Args: outcome, running_set, extra。
    """
    if outcome is not None and outcome not in SHUTDOWN_OUTCOMES:
        raise _rejected("outcome", "关机结果取值不在目录内")
    source = extra.prediction_source if extra is not None else None
    if source is not None and source not in PREDICTION_SOURCES:
        raise _rejected("prediction_source", "预测来源取值不在目录内")
    since = extra.started_at_gte if extra is not None else None
    until = extra.started_at_lt if extra is not None else None
    if since is not None and until is not None and since >= until:
        raise _rejected("started_at__gte", "起始时间必须早于结束时间")
    return EpisodePage(
        limit=0,
        outcome=outcome,
        running_set=_parse_serials(running_set),
        prediction_source=source,
        model_version_id=extra.model_version_id if extra else None,
        started_at_gte=since,
        started_at_lt=until,
        should_include_excluded=(
            extra.should_include_excluded if extra else True
        ),
        has_prediction=extra.has_prediction if extra else None,
    )


def _parse_serials(raw: str | None) -> tuple[str, ...] | None:
    if raw is None:
        return None
    serials = [item.strip() for item in raw.split(",") if item.strip()]
    if not serials:
        raise _rejected("running_set", "运行组合不能为空")
    if len(serials) > MAX_FILTER_SERIALS:
        raise _rejected("running_set", "运行组合里的空调台数超出上限")
    return tuple(sorted(set(serials)))


def _rejected(field: str, message: str) -> ValidationFailed:
    return ValidationFailed(
        message,
        details=(
            FieldError(field=field, code="invalid_filter", message=message),
        ),
    )


def _anchor_of(after: str | None) -> datetime | None:
    if after is None:
        return None
    payload = decode_cursor(after)
    moment = payload.get(CURSOR_TIME_FIELD)
    if moment is None:
        raise _rejected("after", "游标不可解析，请从上一页响应里原样带回")
    try:
        return datetime.fromisoformat(moment)
    except ValueError as error:
        raise _rejected(
            "after", "游标不可解析，请从上一页响应里原样带回"
        ) from error


def _to_page(
    rows: list[AcShutdownEpisode],
    *,
    limit: int,
    excluded: dict[datetime, AcShutdownExclusion],
    configuration: RoomConfiguration | None = None,
) -> CursorPage[ShutdownEpisodeOut]:
    has_more = len(rows) > limit
    visible = rows[:limit]
    next_cursor = (
        encode_cursor(
            {CURSOR_TIME_FIELD: format_rfc3339(visible[-1].started_at)}
        )
        if has_more and visible
        else None
    )
    return CursorPage[ShutdownEpisodeOut](
        items=[_to_episode(row, excluded, configuration) for row in visible],
        next=next_cursor,
        has_more=has_more,
    )


def _to_episode(
    row: AcShutdownEpisode,
    excluded: dict[datetime, AcShutdownExclusion],
    configuration: RoomConfiguration | None = None,
) -> ShutdownEpisodeOut:
    exclusion = excluded.get(row.started_at)
    return ShutdownEpisodeOut(
        started_at=row.started_at,
        running_set=list(row.running_set),
        lost_at=row.lost_at,
        loss_minutes=row.loss_minutes,
        hold_minutes=row.hold_minutes,
        outcome=row.outcome,
        readings=dict(row.readings),
        temp_slope_5m=row.temp_slope_5m,
        humidity_slope_5m=row.humidity_slope_5m,
        is_excluded=exclusion is not None,
        exclusion_reason=exclusion.reason if exclusion else None,
        compliance=(
            []
            if configuration is None
            else effective_compliance(
                [bound.unit for bound in configuration.units],
                row.started_at,
                configuration.timezone,
            )
        ),
        predicted_loss_minutes=row.predicted_loss_minutes,
        predicted_model_id=row.predicted_model_id,
        predicted_model_version_id=row.predicted_model_version_id,
        prediction_source=(
            cast(Literal["recorded", "backfilled"], row.prediction_source)
            if row.prediction_source is not None
            else None
        ),
    )


async def list_shutdown_batches(
    sessions: Sessions,
    reader: AcSourceReader,
    *,
    room_id: uuid.UUID,
    rules: ShutdownExtractionRules,
    should_include_source_range: bool = True,
) -> StartupBatchesOut:
    """关机批次列表、当前批次、组合覆盖度、数据范围与指纹是否过期。

    Args: sessions, reader, room_id, rules, should_include_source_range。
    """
    async with sessions.session() as read:
        await _require_room(read, room_id)
        rows = await ac_shutdown_batch_crud.list_by_room(
            read, room_id, limit=BATCH_RETENTION
        )
        current = await ac_shutdown_batch_crud.find_current(read, room_id)
        configuration = await load_configuration(
            read, room_id, timezone=reader.timezone, rules=ExtractionRules()
        )
        expected = shutdown_fingerprint(configuration, rules)
        all_ids = list(
            dict.fromkeys(
                [row.id for row in rows]
                + ([current.id] if current is not None else [])
            )
        )
        counts_by_batch = await ac_shutdown_shard_crud.count_by_status_many(
            read, all_ids
        )
        items = [
            _to_batch(row, counts_by_batch.get(row.id, {})) for row in rows
        ]
        by_id = {item.id: item for item in items}
        if current is None:
            active = None
        elif current.id in by_id:
            active = by_id[current.id]
        else:
            active = _to_batch(current, counts_by_batch.get(current.id, {}))
        coverage = await _coverage(read, current)
        is_stale = (
            current is not None and current.params_fingerprint != expected
        )
    extent, checks = (
        await check_source_ranges(
            reader, room_id, configuration, SOURCE_RANGE_BUDGET_S
        )
        if should_include_source_range
        else (None, None)
    )
    return StartupBatchesOut(
        items=items,
        current=active,
        coverage=coverage,
        expected_fingerprint=expected,
        is_stale=is_stale,
        source_range=extent,
        source_checks=checks,
    )


async def _coverage(
    session: AsyncSession, current: AcShutdownBatch | None
) -> list[CombinationCoverageOut]:
    if current is None:
        return []
    rows = await ac_shutdown_episode_crud.coverage(session, current.id)
    return [
        CombinationCoverageOut(running_set=running_set, usable_count=total)
        for running_set, total in rows
    ]


def _to_batch(row: AcShutdownBatch, counts: dict[str, int]) -> StartupBatchOut:
    """将关机批次行与分片状态统计转换为对外摘要模型。Args: row, counts。"""
    return StartupBatchOut(
        id=row.id,
        status=row.status,
        is_current=row.is_current,
        params_fingerprint=row.params_fingerprint,
        logic_version=row.logic_version,
        window_start=row.window_start,
        window_end=row.window_end,
        shard_total=row.shard_total,
        shard_done=counts.get(SHARD_STATUS_DONE, 0),
        episode_count=row.episode_count,
        unmatched_exclusion_count=row.unmatched_exclusion_count,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _require_room(session: AsyncSession, room_id: uuid.UUID) -> None:
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")
