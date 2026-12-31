"""提供数据集目录、数据源绑定、原始读数与达标范围接口。

绑定与达标范围采用覆盖式 PUT 语义，读需 ac:view，写需 ac:manage。
"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, CursorPage, CursorParams, cursor_params, ok
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.deps import (
    get_ac_source_reader,
    get_session,
    get_sessions,
    require,
)
from platform_server.apps.hvac.schemas import (
    DEFAULT_SERIES_POINTS,
    MAX_SERIES_POINTS,
    MIN_SERIES_POINTS,
    AcDataBindingOut,
    AcDataBindingPutIn,
    AcDataBindingsOut,
    DatasetsOut,
    LiveReadingsOut,
    MetricLimitsOut,
    MetricLimitsPutIn,
    RawSampleOut,
    RawSeriesOut,
    SeriesOptions,
    SourceObjectsOut,
    TimeWindow,
)
from platform_server.apps.hvac.services import (
    ac_data_service,
    ac_live_readings,
    ac_reading_service,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["ac-data"])


def time_window(
    range_from: Annotated[datetime, Query(alias="from")],
    range_to: Annotated[datetime, Query(alias="to")],
) -> TimeWindow:
    """将起止时间查询参数封装为时间窗口对象。

    Args: range_from, range_to。
    """
    return TimeWindow(start=range_from, end=range_to)


def series_options(
    metrics: str,
    max_points: Annotated[
        int, Query(ge=MIN_SERIES_POINTS, le=MAX_SERIES_POINTS)
    ] = DEFAULT_SERIES_POINTS,
) -> SeriesOptions:
    """将折线图查询参数封装为序列选项对象。

    Args: metrics, max_points。
    """
    return SeriesOptions(metrics=metrics, max_points=max_points)


SessionDep = Annotated[AsyncSession, Depends(get_session)]
SessionsDep = Annotated[Sessions, Depends(get_sessions)]
ReaderDep = Annotated[AcSourceReader, Depends(get_ac_source_reader)]
WindowDep = Annotated[TimeWindow, Depends(time_window)]
CursorDep = Annotated[CursorParams, Depends(cursor_params)]
SeriesDep = Annotated[SeriesOptions, Depends(series_options)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]


@router.get(
    "/ac-datasets",
    response_model=ApiResponse[DatasetsOut],
    summary="数据集目录",
)
async def list_datasets(_viewer: ViewDep) -> ApiResponse[DatasetsOut]:
    """查询可用数据集目录及其指标定义。

    Args: _viewer。
    """
    return ok(ac_data_service.list_datasets())


@router.get(
    "/ac-datasets/{dataset}/source-objects",
    response_model=ApiResponse[SourceObjectsOut],
    summary="可绑定的数据源对象",
)
async def list_source_objects(
    dataset: str, reader: ReaderDep, _manager: ManageDep
) -> ApiResponse[SourceObjectsOut]:
    """查询符合指定数据集结构的可绑定外部数据源对象。

    Args: dataset, reader, _manager。
    """
    return ok(
        await ac_reading_service.list_source_objects(reader, dataset=dataset)
    )


@router.get(
    "/ac-units/{ac_unit_id}/raw-samples",
    response_model=ApiResponse[CursorPage[RawSampleOut]],
    summary="原始数据表格",
)
async def list_raw_samples(
    ac_unit_id: uuid.UUID,
    sessions: SessionsDep,
    reader: ReaderDep,
    window: WindowDep,
    cursor: CursorDep,
    _viewer: ViewDep,
) -> ApiResponse[CursorPage[RawSampleOut]]:
    """按时间窗口游标分页查询空调原始数据明细。

    Args: ac_unit_id, sessions, reader, window, cursor, _viewer。
    """
    page = await ac_reading_service.list_raw_samples(
        sessions, reader, ac_unit_id=ac_unit_id, window=window, cursor=cursor
    )
    return ok(page)


@router.get(
    "/ac-units/{ac_unit_id}/raw-series",
    response_model=ApiResponse[RawSeriesOut],
    summary="原始数据的聚合序列",
)
async def list_raw_series(
    ac_unit_id: uuid.UUID,
    sessions: SessionsDep,
    reader: ReaderDep,
    window: WindowDep,
    options: SeriesDep,
    _viewer: ViewDep,
) -> ApiResponse[RawSeriesOut]:
    """按时间窗口查询空调原始数据的聚合时序。

    Args: ac_unit_id, sessions, reader, window, options, _viewer。
    """
    series = await ac_reading_service.list_raw_series(
        sessions, reader, ac_unit_id=ac_unit_id, window=window, options=options
    )
    return ok(series)


@router.get(
    "/rooms/{room_id}/live-readings",
    response_model=ApiResponse[LiveReadingsOut],
    summary="房间机组的当下读数",
)
async def read_live_readings(
    room_id: uuid.UUID,
    sessions: SessionsDep,
    reader: ReaderDep,
    _viewer: ViewDep,
) -> ApiResponse[LiveReadingsOut]:
    """查询房间内已绑定空调的最新可用读数。

    Args: room_id, sessions, reader, _viewer。
    """
    return ok(
        await ac_live_readings.read_live(sessions, reader, room_id=room_id)
    )


@router.get(
    "/ac-units/{ac_unit_id}/data-bindings",
    response_model=ApiResponse[AcDataBindingsOut],
    summary="空调的数据源绑定",
)
async def list_bindings(
    ac_unit_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[AcDataBindingsOut]:
    """查询指定空调已配置的数据源绑定列表。

    Args: ac_unit_id, session, _viewer。
    """
    return ok(
        await ac_data_service.list_bindings(session, ac_unit_id=ac_unit_id)
    )


@router.put(
    "/ac-units/{ac_unit_id}/data-bindings/{dataset}",
    response_model=ApiResponse[AcDataBindingOut],
    summary="设置数据源绑定",
)
async def put_binding(
    ac_unit_id: uuid.UUID,
    dataset: str,
    payload: AcDataBindingPutIn,
    sessions: SessionsDep,
    reader: ReaderDep,
    _manager: ManageDep,
) -> ApiResponse[AcDataBindingOut]:
    """设置或覆盖空调指定数据集的数据源绑定。

    Args: ac_unit_id, dataset, payload, sessions, reader, _manager。
    """
    binding = await ac_data_service.put_binding(
        sessions,
        reader,
        ac_unit_id=ac_unit_id,
        dataset=dataset,
        payload=payload,
    )
    return ok(binding, message="数据源绑定已设置")


@router.delete(
    "/ac-units/{ac_unit_id}/data-bindings/{dataset}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="解除数据源绑定",
)
async def delete_binding(
    ac_unit_id: uuid.UUID,
    dataset: str,
    session: SessionDep,
    _manager: ManageDep,
) -> Response:
    """幂等解除空调指定数据集的数据源绑定。

    Args: ac_unit_id, dataset, session, _manager。
    """
    await ac_data_service.delete_binding(
        session, ac_unit_id=ac_unit_id, dataset=dataset
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/ac-units/{ac_unit_id}/metric-limits",
    response_model=ApiResponse[MetricLimitsOut],
    summary="空调的达标范围",
)
async def list_metric_limits(
    ac_unit_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[MetricLimitsOut]:
    """查询指定空调各指标的达标上下限配置。

    Args: ac_unit_id, session, _viewer。
    """
    return ok(
        await ac_data_service.list_metric_limits(session, ac_unit_id=ac_unit_id)
    )


@router.put(
    "/ac-units/{ac_unit_id}/metric-limits",
    response_model=ApiResponse[MetricLimitsOut],
    summary="设置达标范围",
)
async def put_metric_limits(
    ac_unit_id: uuid.UUID,
    payload: MetricLimitsPutIn,
    session: SessionDep,
    _manager: ManageDep,
) -> ApiResponse[MetricLimitsOut]:
    """覆盖式设置空调各指标的达标上下限配置。

    Args: ac_unit_id, payload, session, _manager。
    """
    limits = await ac_data_service.put_metric_limits(
        session, ac_unit_id=ac_unit_id, payload=payload
    )
    return ok(limits, message="达标范围已设置")
