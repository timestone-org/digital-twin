"""提供开机事件查询、批次重算与人工排除管理接口。"""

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
    StartupBatchesOut,
    StartupEpisodeOut,
    StartupExclusionIn,
    StartupExclusionOut,
    StartupPredictionBackfillIn,
    StartupPredictionBackfillOut,
    StartupPredictionBackfillsOut,
    StartupPredictionSummaryOut,
    StartupRebuildIn,
    StartupRebuildOut,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_backfill,
    ac_startup_prediction_query,
    ac_startup_query,
    ac_startup_service,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_query import (
    ComparisonFilters,
)
from platform_server.apps.hvac.services.ac_startup_query import (
    EpisodeFilterQuery,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["ac-startups"])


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


def episode_filters(
    pred: Annotated[EpisodeFilterQuery, Depends(_prediction_filter_parts)],
    outcome: Annotated[str | None, Query()] = None,
    running_set: Annotated[str | None, Query()] = None,
    should_include_excluded: Annotated[
        bool, Query(alias="include_excluded")
    ] = True,
    has_prediction: Annotated[bool | None, Query()] = None,
) -> EpisodePage:
    """将全部事件过滤查询参数封装为筛选条件。

    Args: pred, outcome, running_set, should_include_excluded, has_prediction。
    """
    extra = EpisodeFilterQuery(
        prediction_source=pred.prediction_source,
        model_version_id=pred.model_version_id,
        started_at_gte=pred.started_at_gte,
        started_at_lt=pred.started_at_lt,
        should_include_excluded=should_include_excluded,
        has_prediction=has_prediction,
    )
    return ac_startup_query.parse_filters(outcome, running_set, extra=extra)


def comparison_filters(
    pred: Annotated[EpisodeFilterQuery, Depends(_prediction_filter_parts)],
    running_set: Annotated[str | None, Query()] = None,
) -> ComparisonFilters:
    """把对比摘要的过滤参数收成条件对象。Args: pred, running_set。"""
    parsed = ac_startup_query.parse_filters(None, running_set, extra=pred)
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
FiltersDep = Annotated[EpisodePage, Depends(episode_filters)]
CompareFiltersDep = Annotated[ComparisonFilters, Depends(comparison_filters)]
DispatchDep = Annotated[Dispatcher, Depends(get_dispatcher)]
GateDep = Annotated[WriteGate, Depends(get_manage_gate)]
CallerDep = Annotated[CallerContext, Depends(get_caller)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]
# 路径时刻使用 UTC Z 后缀，避免 + 号在 URL 中被解析为空格
StartedAtDep = Annotated[AwareDatetime, Path()]


@router.get(
    "/rooms/{room_id}/startup-episodes",
    response_model=ApiResponse[CursorPage[StartupEpisodeOut]],
    summary="开机事件列表",
)
async def list_startup_episodes(
    room_id: uuid.UUID,
    session: SessionDep,
    cursor: CursorDep,
    filters: FiltersDep,
    _viewer: ViewDep,
) -> ApiResponse[CursorPage[StartupEpisodeOut]]:
    """游标分页查询房间当前批次的开机事件。

    Args: room_id, session, cursor, filters, _viewer。
    """
    page = await ac_startup_query.list_episodes(
        session, room_id=room_id, cursor=cursor, filters=filters
    )
    return ok(page)


@router.get(
    "/rooms/{room_id}/startup-batches",
    response_model=ApiResponse[StartupBatchesOut],
    summary="抽取批次与组合覆盖度",
)
async def list_startup_batches(
    room_id: uuid.UUID,
    sessions: SessionsDep,
    reader: ReaderDep,
    _viewer: ViewDep,
    include_source_range: Annotated[bool, Query()] = True,
) -> ApiResponse[StartupBatchesOut]:
    """查询房间的开机事件抽取批次与组合覆盖度。

    Args: room_id, sessions, reader, _viewer, include_source_range。
    """
    summary = await ac_startup_query.list_batches(
        sessions,
        reader,
        room_id=room_id,
        rules=ExtractionRules(),
        should_include_source_range=include_source_range,
    )
    return ok(summary)


@router.post(
    "/rooms/{room_id}/startup-batches:rebuild",
    response_model=ApiResponse[StartupRebuildOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="重算开机事件（入队）",
)
async def rebuild_startup_batches(
    room_id: uuid.UUID,
    payload: StartupRebuildIn,
    session: SessionDep,
    *,
    reader: ReaderDep,
    dispatcher: DispatchDep,
    gate: GateDep,
) -> ApiResponse[StartupRebuildOut]:
    """幂等排队创建新的开机事件抽取批次。

    Args: room_id, payload, session, reader, dispatcher, gate。
    """
    out = await gate.run_once(
        endpoint=f"hvac_startup_rebuild.{room_id}",
        model=StartupRebuildOut,
        action=lambda: _rebuild(session, reader, dispatcher, room_id, payload),
    )
    return ok(out, message="重算已排队")


async def _rebuild(
    session: AsyncSession,
    reader: AcSourceReader,
    dispatcher: Dispatcher,
    room_id: uuid.UUID,
    payload: StartupRebuildIn,
) -> StartupRebuildOut:
    """确定重算时间范围、创建批次并安排任务投递。

    Args: session, reader, dispatcher, room_id, payload。
    """
    resolved = await ac_startup_service.resolve_window(
        dispatcher.database, reader, room_id=room_id, asked=payload
    )
    plan = await _queue(
        session, room_id=room_id, resolved=resolved, timezone=reader.timezone
    )
    dispatcher.after_commit(plan.dispatch())
    return _to_rebuild_out(plan, resolved)


async def _queue(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    resolved: ac_startup_service.ResolvedWindow,
    timezone: str,
) -> ac_startup_service.RebuildPlan:
    """按指定时间范围创建批次与分片记录。

    Args: session, room_id, resolved, timezone。
    """
    return await ac_startup_service.request_rebuild(
        session,
        room_id=room_id,
        window=resolved,
        rules=ExtractionRules(),
        timezone=timezone,
    )


def _to_rebuild_out(
    plan: ac_startup_service.RebuildPlan,
    resolved: ac_startup_service.ResolvedWindow,
) -> StartupRebuildOut:
    """将重算入队结果转换为对外响应模型。

    Args: plan, resolved。
    """
    return StartupRebuildOut(
        batch_id=plan.batch.id,
        status=plan.batch.status,
        shard_total=plan.batch.shard_total,
        window_start=resolved.window.start,
        window_end=resolved.window.end,
        is_clamped=resolved.is_clamped,
    )


@router.put(
    "/rooms/{room_id}/startup-exclusions/{started_at}",
    response_model=ApiResponse[StartupExclusionOut],
    summary="人工排除一次开机",
)
async def put_startup_exclusion(
    room_id: uuid.UUID,
    started_at: StartedAtDep,
    payload: StartupExclusionIn,
    session: SessionDep,
    caller: CallerDep,
    _manager: ManageDep,
) -> ApiResponse[StartupExclusionOut]:
    """按开机时刻登记或覆盖人工排除记录。

    Args: room_id, started_at, payload, session, caller, _manager。
    """
    exclusion = await ac_startup_service.put_exclusion(
        session,
        room_id=room_id,
        started_at=started_at,
        payload=payload,
        excluded_by=caller.username,
    )
    return ok(StartupExclusionOut.model_validate(exclusion), message="已排除")


@router.delete(
    "/rooms/{room_id}/startup-exclusions/{started_at}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="取消人工排除",
)
async def delete_startup_exclusion(
    room_id: uuid.UUID,
    started_at: StartedAtDep,
    session: SessionDep,
    _manager: ManageDep,
) -> Response:
    """幂等取消指定开机时刻的人工排除记录。

    Args: room_id, started_at, session, _manager。
    """
    await ac_startup_service.delete_exclusion(
        session, room_id=room_id, started_at=started_at
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/rooms/{room_id}/startup-prediction-summary",
    response_model=ApiResponse[StartupPredictionSummaryOut],
    summary="历史/线上开机预测对比摘要",
)
async def get_startup_prediction_summary(
    room_id: uuid.UUID,
    session: SessionDep,
    filters: CompareFiltersDep,
    _viewer: ViewDep,
) -> ApiResponse[StartupPredictionSummaryOut]:
    """汇总房间可用开机事件的预测误差、模型版本与图表点位。

    Args: room_id, session, filters, _viewer。
    """
    summary = await ac_startup_prediction_query.get_prediction_summary(
        session, room_id=room_id, filters=filters
    )
    return ok(summary)


@router.get(
    "/rooms/{room_id}/startup-prediction-backfills",
    response_model=ApiResponse[StartupPredictionBackfillsOut],
    summary="历史预测补全任务列表",
)
async def list_startup_prediction_backfills(
    room_id: uuid.UUID,
    session: SessionDep,
    _viewer: ViewDep,
) -> ApiResponse[StartupPredictionBackfillsOut]:
    """返回该房间最近的历史预测补全任务记录。

    Args: room_id, session, _viewer。
    """
    items = await ac_startup_prediction_query.list_backfills(session, room_id)
    return ok(StartupPredictionBackfillsOut(items=items))


@router.post(
    "/rooms/{room_id}/startup-predictions:backfill",
    response_model=ApiResponse[StartupPredictionBackfillOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="补全房间历史开机预测（入队）",
)
async def backfill_startup_predictions(
    room_id: uuid.UUID,
    payload: StartupPredictionBackfillIn,
    session: SessionDep,
    timezone: TimezoneDep,
    gate: GateDep,
) -> ApiResponse[StartupPredictionBackfillOut]:
    """使用房间当前生效开机模型异步补全历史事件预测值。

    Args: room_id, payload, session, timezone, gate。
    """
    out = await gate.run_once(
        endpoint=f"hvac_startup_prediction_backfill.{room_id}",
        model=StartupPredictionBackfillOut,
        action=lambda: _enqueue_backfill(
            session, room_id, payload, timezone, gate
        ),
    )
    return ok(out, message="历史预测补全已排队")


async def _enqueue_backfill(
    session: AsyncSession,
    room_id: uuid.UUID,
    payload: StartupPredictionBackfillIn,
    timezone: str,
    gate: WriteGate,
) -> StartupPredictionBackfillOut:
    job = await ac_startup_prediction_backfill.enqueue_backfill(
        session,
        room_id=room_id,
        should_recompute_backfilled=payload.should_recompute_backfilled,
        requested_by=gate.caller.username,
        timezone=timezone,
    )
    return ac_startup_prediction_query.to_backfill_out(job)
