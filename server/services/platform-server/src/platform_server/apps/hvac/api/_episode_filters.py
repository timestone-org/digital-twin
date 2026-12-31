"""提供开关机事件列表与历史预测对比接口共用的查询参数依赖。"""

import uuid
from collections.abc import Callable
from dataclasses import replace
from typing import Annotated

from fastapi import Depends, Query
from pydantic import AwareDatetime

from platform_server.apps.hvac.crud import EpisodePage
from platform_server.apps.hvac.services._episode_common import (
    ComparisonFilters,
    EpisodeFilterQuery,
    parse_comparison_filters,
)


def prediction_filter_parts(
    prediction_source: Annotated[str | None, Query()] = None,
    model_version_id: Annotated[uuid.UUID | None, Query()] = None,
    started_at_gte: Annotated[
        AwareDatetime | None, Query(alias="started_at__gte")
    ] = None,
    started_at_lt: Annotated[
        AwareDatetime | None, Query(alias="started_at__lt")
    ] = None,
) -> EpisodeFilterQuery:
    """将历史预测维度与起始时间窗查询参数封装为筛选对象。

    Args: prediction_source, model_version_id, started_at_gte, started_at_lt。
    """
    return EpisodeFilterQuery(
        prediction_source=prediction_source,
        model_version_id=model_version_id,
        started_at_gte=started_at_gte,
        started_at_lt=started_at_lt,
    )


def make_episode_filters_dep(
    parser: Callable[[str | None, str | None, EpisodeFilterQuery], EpisodePage],
) -> Callable[..., EpisodePage]:
    """构建校验并组装事件列表筛选条件的路由依赖。Args: parser。"""

    def _episode_filters(
        pred: Annotated[EpisodeFilterQuery, Depends(prediction_filter_parts)],
        outcome: Annotated[str | None, Query()] = None,
        running_set: Annotated[str | None, Query()] = None,
        should_include_excluded: Annotated[
            bool, Query(alias="include_excluded")
        ] = True,
        has_prediction: Annotated[bool | None, Query()] = None,
    ) -> EpisodePage:
        """将全部事件过滤查询参数封装为筛选条件。

        Args: pred, outcome, running_set, should_include_excluded,
            has_prediction。
        """
        extra = replace(
            pred,
            should_include_excluded=should_include_excluded,
            has_prediction=has_prediction,
        )
        return parser(outcome, running_set, extra)

    return _episode_filters


def comparison_filters(
    pred: Annotated[EpisodeFilterQuery, Depends(prediction_filter_parts)],
    running_set: Annotated[str | None, Query()] = None,
) -> ComparisonFilters:
    """将历史预测对比摘要的过滤参数封装为条件对象。Args: pred, running_set。"""
    return parse_comparison_filters(running_set, extra=pred)
