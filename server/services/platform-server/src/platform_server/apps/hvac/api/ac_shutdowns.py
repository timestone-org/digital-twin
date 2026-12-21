"""关机事件面：事件列表、批次、人工排除与历史预测对比/补全。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response, status
from pydantic import AwareDatetime
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, CursorPage, CursorParams, cursor_params, ok
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.crud import EpisodePage
from platform_server.apps.hvac.deps import (
    Dispatcher,
    WriteGate,
    get_ac_source_reader,
    get_caller,
    get_dispatcher,
    get_hvac_timezone,
    get_manage_gate,
    get_session,
    get_sessions,
    require,
)
from platform_server.apps.hvac.schemas import (
    ShutdownEpisodeOut,
    ShutdownPredictionSummaryOut,
    StartupBatchesOut,
    StartupExclusionIn,
    StartupExclusionOut,
    StartupPredictionBackfillIn,
    StartupPredictionBackfillOut,
    StartupPredictionBackfillsOut,
    StartupRebuildIn,
    StartupRebuildOut,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_backfill,
    ac_shutdown_prediction_query,
    ac_shutdown_query,
    ac_shutdown_service,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_query import (
    ComparisonFilters,
)
from platform_server.apps.hvac.services.ac_startup_query import (
    EpisodeFilterQuery,
)
from platform_server.apps.hvac.services.ac_startup_service import (
    ResolvedWindow,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["ac-shutdowns"])


def _prediction_filter_parts(
    prediction_source: Annotated[str | None, Query()] = None,
    model_version_id: Annotated[uuid.UUID | None, Query()] = None,
    started_at_gte: Annotated[
        AwareDatetime | None, Query(alias="started_at__gte")
    ] = None,
    started_at_lt: Annotated[
        AwareDatetime | None, Query(alias="started_at__lt")
    ] = None,
) -> EpisodeFilterQuery:
    return EpisodeFilterQuery(
        prediction_source=prediction_source,
        model_version_id=model_version_id,
        started_at_gte=started_at_gte,
        started_at_lt=started_at_lt,
    )


def shutdown_episode_filters(
    pred: Annotated[EpisodeFilterQuery, Depends(_prediction_filter_parts)],
    outcome: Annotated[str | None, Query()] = None,
    running_set: Annotated[str | None, Query()] = None,
    should_include_excluded: Annotated[
        bool, Query(alias="include_excluded")
    ] = True,
    has_prediction: Annotated[bool | None, Query()] = None,
) -> EpisodePage:
    """收拢关机事件列表的全部过滤参数。"""
    extra = EpisodeFilterQuery(
        prediction_source=pred.prediction_source,
        model_version_id=pred.model_version_id,
        started_at_gte=pred.started_at_gte,
        started_at_lt=pred.started_at_lt,
        should_include_excluded=should_include_excluded,
        has_prediction=has_prediction,
    )
    return ac_shutdown_query.parse_shutdown_filters(
        outcome, running_set, extra=extra
    )


def shutdown_comparison_filters(
    pred: Annotated[EpisodeFilterQuery, Depends(_prediction_filter_parts)],
    running_set: Annotated[str | None, Query()] = None,
) -> ComparisonFilters:
    """收拢关机历史预测对比摘要的过滤参数。"""
    parsed = ac_shutdown_query.parse_shutdown_filters(
        None, running_set, extra=pred
    )
    return ComparisonFilters(
        running_set=parsed.running_set,
        prediction_source=parsed.prediction_source,
        model_version_id=parsed.model_version_id,
        started_at_gte=parsed.started_at_gte,
        started_at_lt=parsed.started_at_lt,
    )


SessionDep = Annotated[AsyncSession, Depends(get_session)]
SessionsDep = Annotated[Sessions, Depends(get_sessions)]
ReaderDep = Annotated[AcSourceReader, Depends(get_ac_source_reader)]
TimezoneDep = Annotated[str, Depends(get_hvac_timezone)]
CursorDep = Annotated[CursorParams, Depends(cursor_params)]
FiltersDep = Annotated[EpisodePage, Depends(shutdown_episode_filters)]
CompareFiltersDep = Annotated[
    ComparisonFilters, Depends(shutdown_comparison_filters)
]
DispatchDep = Annotated[Dispatcher, Depends(get_dispatcher)]
GateDep = Annotated[WriteGate, Depends(get_manage_gate)]
CallerDep = Annotated[CallerContext, Depends(get_caller)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]
StartedAtDep = Annotated[AwareDatetime, Path()]


@router.get(
    "/rooms/{room_id}/shutdown-episodes",
    response_model=ApiResponse[CursorPage[ShutdownEpisodeOut]],
    summary="关机事件列表",
)
async def list_shutdown_episodes(
    room_id: uuid.UUID,
    session: SessionDep,
    cursor: CursorDep,
    filters: FiltersDep,
    _viewer: ViewDep,
) -> ApiResponse[CursorPage[ShutdownEpisodeOut]]:
    """当前批次里的关机事件，最新在前，游标翻页。"""
    page = await ac_shutdown_query.list_shutdown_episodes(
        session, room_id=room_id, cursor=cursor, filters=filters
    )
    return ok(page)


@router.get(
    "/rooms/{room_id}/shutdown-batches",
    response_model=ApiResponse[StartupBatchesOut],
    summary="关机抽取批次与组合覆盖度",
)
async def list_shutdown_batches(
    room_id: uuid.UUID,
    sessions: SessionsDep,
    reader: ReaderDep,
    _viewer: ViewDep,
    include_source_range: Annotated[bool, Query()] = True,
) -> ApiResponse[StartupBatchesOut]:
    """关机批次列表、当前批次、组合覆盖度、数据范围与指纹是否过期。"""
    summary = await ac_shutdown_query.list_shutdown_batches(
        sessions,
        reader,
        room_id=room_id,
        rules=ShutdownExtractionRules(),
        should_include_source_range=include_source_range,
    )
    return ok(summary)


@router.post(
    "/rooms/{room_id}/shutdown-batches:rebuild",
    response_model=ApiResponse[StartupRebuildOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="重算关机事件（入队）",
)
async def rebuild_shutdown_batches(
    room_id: uuid.UUID,
    payload: StartupRebuildIn,
    session: SessionDep,
    *,
    reader: ReaderDep,
    dispatcher: DispatchDep,
    gate: GateDep,
) -> ApiResponse[StartupRebuildOut]:
    """建立新关机批次并排入月分片队列，立即返回批次 ID。"""
    out = await gate.run_once(
        endpoint=f"hvac_shutdown_rebuild.{room_id}",
        model=StartupRebuildOut,
        action=lambda: _rebuild(session, reader, dispatcher, room_id, payload),
    )
    return ok(out, message="关机抽取已排队")


async def _rebuild(
    session: AsyncSession,
    reader: AcSourceReader,
    dispatcher: Dispatcher,
    room_id: uuid.UUID,
    payload: StartupRebuildIn,
) -> StartupRebuildOut:
    resolved = await ac_shutdown_service.resolve_shutdown_window(
        dispatcher.database, reader, room_id=room_id, asked=payload
    )
    plan = await ac_shutdown_service.request_shutdown_rebuild(
        session,
        room_id=room_id,
        window=resolved,
        rules=ShutdownExtractionRules(),
        timezone=reader.timezone,
    )
    dispatcher.after_commit_shutdown(plan.dispatch())
    return _to_rebuild_out(plan, resolved)


def _to_rebuild_out(
    plan: ac_shutdown_service.ShutdownRebuildPlan, resolved: ResolvedWindow
) -> StartupRebuildOut:
    return StartupRebuildOut(
        batch_id=plan.batch.id,
        status=plan.batch.status,
        shard_total=plan.batch.shard_total,
        window_start=resolved.window.start,
        window_end=resolved.window.end,
        is_clamped=resolved.is_clamped,
    )


@router.put(
    "/rooms/{room_id}/shutdown-exclusions/{started_at}",
    response_model=ApiResponse[StartupExclusionOut],
    summary="人工排除一次关机",
)
async def put_shutdown_exclusion(
    room_id: uuid.UUID,
    started_at: StartedAtDep,
    payload: StartupExclusionIn,
    session: SessionDep,
    caller: CallerDep,
    _manager: ManageDep,
) -> ApiResponse[StartupExclusionOut]:
    """按自然键排除关机事件，重复调用覆盖。"""
    exclusion = await ac_shutdown_service.put_shutdown_exclusion(
        session,
        room_id=room_id,
        started_at=started_at,
        payload=payload,
        excluded_by=caller.username,
    )
    return ok(StartupExclusionOut.model_validate(exclusion), message="已排除")


@router.delete(
    "/rooms/{room_id}/shutdown-exclusions/{started_at}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="取消关机人工排除",
)
async def delete_shutdown_exclusion(
    room_id: uuid.UUID,
    started_at: StartedAtDep,
    session: SessionDep,
    _manager: ManageDep,
) -> Response:
    """幂等取消一条关机人工排除。"""
    await ac_shutdown_service.delete_shutdown_exclusion(
        session, room_id=room_id, started_at=started_at
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/rooms/{room_id}/shutdown-prediction-summary",
    response_model=ApiResponse[ShutdownPredictionSummaryOut],
    summary="历史/线上关机预测对比摘要",
)
async def get_shutdown_prediction_summary(
    room_id: uuid.UUID,
    session: SessionDep,
    filters: CompareFiltersDep,
    _viewer: ViewDep,
) -> ApiResponse[ShutdownPredictionSummaryOut]:
    """汇总房间可用关机事件的失标预测误差、模型版本与图表点位。"""
    summary = (
        await ac_shutdown_prediction_query.get_shutdown_prediction_summary(
            session, room_id=room_id, filters=filters
        )
    )
    return ok(summary)


@router.get(
    "/rooms/{room_id}/shutdown-prediction-backfills",
    response_model=ApiResponse[StartupPredictionBackfillsOut],
    summary="历史关机预测补全任务列表",
)
async def list_shutdown_prediction_backfills(
    room_id: uuid.UUID,
    session: SessionDep,
    _viewer: ViewDep,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> ApiResponse[StartupPredictionBackfillsOut]:
    """返回房间最近的历史关机预测补全任务记录。"""
    items = await ac_shutdown_prediction_query.list_shutdown_backfills(
        session, room_id, limit=limit
    )
    return ok(StartupPredictionBackfillsOut(items=items))


@router.post(
    "/rooms/{room_id}/shutdown-predictions:backfill",
    response_model=ApiResponse[StartupPredictionBackfillOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="补全房间历史关机预测（入队）",
)
async def backfill_shutdown_predictions(
    room_id: uuid.UUID,
    payload: StartupPredictionBackfillIn,
    session: SessionDep,
    timezone: TimezoneDep,
    gate: GateDep,
) -> ApiResponse[StartupPredictionBackfillOut]:
    """使用房间当前生效关机模型异步补全历史关机事件预测值。"""
    out = await gate.run_once(
        endpoint=f"hvac_shutdown_prediction_backfill.{room_id}",
        model=StartupPredictionBackfillOut,
        action=lambda: _enqueue_backfill(
            session, room_id, payload, timezone, gate
        ),
    )
    return ok(out, message="历史关机预测补全已排队")


async def _enqueue_backfill(
    session: AsyncSession,
    room_id: uuid.UUID,
    payload: StartupPredictionBackfillIn,
    timezone: str,
    gate: WriteGate,
) -> StartupPredictionBackfillOut:
    job = await ac_shutdown_prediction_backfill.enqueue_shutdown_backfill(
        session,
        room_id=room_id,
        should_recompute_backfilled=payload.should_recompute_backfilled,
        requested_by=gate.caller.username,
        timezone=timezone,
    )
    return ac_shutdown_prediction_query.to_shutdown_backfill_out(job)
