"""开机事件查询服务，提供事件列表、批次摘要与组合覆盖度查询。

写侧与生命周期见 `ac_startup_service.py`，口径见 docs/AC_STARTUP_DESIGN.md §7。
"""

import uuid
from dataclasses import replace
from datetime import datetime
from typing import Literal, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import CursorPage, CursorParams
from platform_server.apps.hvac.crud import (
    EpisodePage,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
    ac_startup_shard_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import RoomNotFound
from platform_server.apps.hvac.models import (
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupExclusion,
)
from platform_server.apps.hvac.schemas import (
    CombinationCoverageOut,
    StartupBatchesOut,
    StartupBatchOut,
    StartupEpisodeOut,
)
from platform_server.apps.hvac.services._episode_common import (
    CURSOR_TIME_FIELD,
    EpisodeFilterQuery,
    anchor_of,
    encode_next_cursor,
    parse_episode_filters,
)
from platform_server.apps.hvac.services.ac_compliance_service import (
    effective_compliance,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    legacy_startup_assessment,
    load_configuration,
    read_batch_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_sources import (
    check_source_ranges,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startup_assessment import ColdStartAssessment
from platform_server.apps.hvac.startups import (
    BATCH_RETENTION,
    OUTCOME_UNASSESSED,
    OUTCOME_USABLE,
    OUTCOMES,
    SHARD_STATUS_DONE,
)

SOURCE_RANGE_BUDGET_S = 3.0  # 查询外部数据范围超时预算（秒）

_anchor_of = anchor_of

__all__ = [
    "CURSOR_TIME_FIELD",
    "SOURCE_RANGE_BUDGET_S",
    "EpisodeFilterQuery",
    "list_batches",
    "list_episodes",
    "parse_filters",
]


async def list_episodes(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    cursor: CursorParams,
    filters: EpisodePage,
) -> CursorPage[StartupEpisodeOut]:
    """分页查询房间当前批次的开机事件。

    Args: session, room_id, cursor, filters。
    """
    await _require_room(session, room_id)
    current = await ac_startup_batch_crud.find_current(session, room_id)
    if current is None:
        return CursorPage[StartupEpisodeOut](
            items=[], next=None, has_more=False
        )
    window = replace(
        filters, limit=cursor.limit, before=_anchor_of(cursor.after)
    )
    configuration = read_batch_configuration(current)
    assessment = legacy_startup_assessment(current, configuration)
    rows = await ac_startup_episode_crud.page_by_batch(
        session, current.id, window=window, assessment=assessment
    )
    excluded = await ac_startup_exclusion_crud.map_by_room(session, room_id)
    return _to_page(
        rows,
        limit=cursor.limit,
        excluded=excluded,
        configuration=configuration,
        assessment=assessment,
    )


def parse_filters(
    outcome: str | None,
    running_set: str | None,
    *,
    extra: EpisodeFilterQuery | None = None,
) -> EpisodePage:
    """解析并校验开机事件筛选参数。

    Args: outcome, running_set, extra。
    """
    return parse_episode_filters(
        outcome,
        running_set,
        valid_outcomes=OUTCOMES,
        invalid_outcome_message="结果取值不在目录内",
        extra=extra,
    )


def _to_page(
    rows: list[AcStartupEpisode],
    *,
    limit: int,
    excluded: dict[datetime, AcStartupExclusion],
    configuration: RoomConfiguration | None = None,
    assessment: ColdStartAssessment | None = None,
) -> CursorPage[StartupEpisodeOut]:
    """将事件行列表封装为游标分页结果。

    Args: rows, limit, excluded, configuration, assessment。
    """
    has_more = len(rows) > limit
    visible = rows[:limit]
    return CursorPage[StartupEpisodeOut](
        items=[
            _to_episode(row, excluded, configuration, assessment)
            for row in visible
        ],
        next=encode_next_cursor(
            visible[-1].started_at if visible else None, has_more=has_more
        ),
        has_more=has_more,
    )


def _to_episode(
    row: AcStartupEpisode,
    excluded: dict[datetime, AcStartupExclusion],
    configuration: RoomConfiguration | None = None,
    assessment: ColdStartAssessment | None = None,
) -> StartupEpisodeOut:
    """将事件行转换为对外响应模型。

    Args: row, excluded, configuration, assessment。
    """
    exclusion = excluded.get(row.started_at)
    is_unassessed = (
        row.outcome == OUTCOME_USABLE
        and assessment is not None
        and not assessment.allows(row.started_at)
    )
    return StartupEpisodeOut(
        started_at=row.started_at,
        running_set=list(row.running_set),
        complied_at=None if is_unassessed else row.complied_at,
        duration_minutes=None if is_unassessed else row.duration_minutes,
        outcome=OUTCOME_UNASSESSED if is_unassessed else row.outcome,
        readings=dict(row.readings),
        idle_minutes=row.idle_minutes,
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
        predicted_duration_minutes=row.predicted_duration_minutes,
        predicted_model_id=row.predicted_model_id,
        predicted_model_version_id=row.predicted_model_version_id,
        prediction_source=(
            cast(Literal["recorded", "backfilled"], row.prediction_source)
            if row.prediction_source is not None
            else None
        ),
    )


async def list_batches(
    sessions: Sessions,
    reader: AcSourceReader,
    *,
    room_id: uuid.UUID,
    rules: ExtractionRules,
    should_include_source_range: bool = True,
) -> StartupBatchesOut:
    """查询房间批次列表、当前批次及组合覆盖度。

    Args: sessions, reader, room_id, rules, should_include_source_range。
    """
    async with sessions.session() as read:
        await _require_room(read, room_id)
        rows = await ac_startup_batch_crud.list_by_room(
            read, room_id, limit=BATCH_RETENTION
        )
        current = await ac_startup_batch_crud.find_current(read, room_id)
        configuration = await load_configuration(
            read, room_id, timezone=reader.timezone, rules=rules
        )
        expected = configuration.fingerprint()
        all_ids = list(
            dict.fromkeys(
                [row.id for row in rows]
                + ([current.id] if current is not None else [])
            )
        )
        counts_by_batch = await ac_startup_shard_crud.count_by_status_many(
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
    session: AsyncSession, current: AcStartupBatch | None
) -> list[CombinationCoverageOut]:
    """统计当前批次中各运行组合的可用样本数。Args: session, current。"""
    if current is None:
        return []
    assessment = legacy_startup_assessment(
        current, read_batch_configuration(current)
    )
    rows = await ac_startup_episode_crud.coverage(
        session, current.id, assessment=assessment
    )
    return [
        CombinationCoverageOut(running_set=running_set, usable_count=total)
        for running_set, total in rows
    ]


def _to_batch(row: AcStartupBatch, counts: dict[str, int]) -> StartupBatchOut:
    """将批次行与分片状态统计转换为对外摘要模型。Args: row, counts。"""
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
    """校验房间存在，不存在时抛出未找到异常。Args: session, room_id。"""
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")
