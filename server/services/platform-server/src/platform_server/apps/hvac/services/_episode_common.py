"""提供开关机事件查询与历史预测对比共用的纯逻辑辅助函数与数据结构。"""

import math
import uuid
from collections import Counter
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, cast

from lib.errors import FieldError, ValidationFailed
from lib.utils.timeutils import format_rfc3339, to_utc
from lib.web import decode_cursor, encode_cursor
from platform_server.apps.hvac.crud import EpisodePage
from platform_server.apps.hvac.schemas import (
    MAX_FILTER_SERIALS,
    PredictionAccuracyBlockOut,
    PredictionVersionRefOut,
    StartupPredictionBackfillOut,
)
from platform_server.apps.hvac.startups import (
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
    PREDICTION_SOURCES,
)

CURSOR_TIME_FIELD = "before"  # 游标锚点时间字段名
# 对比图表返回的最大点数，保留最近样本，完整记录在明细表游标翻页
MAX_COMPARISON_POINTS = 500


@dataclass(frozen=True)
class EpisodeFilterQuery:
    """事件列表的扩展查询条件。"""

    prediction_source: str | None = None
    model_version_id: uuid.UUID | None = None
    started_at_gte: datetime | None = None
    started_at_lt: datetime | None = None
    should_include_excluded: bool = True
    has_prediction: bool | None = None


@dataclass(frozen=True)
class ComparisonFilters:
    """历史/线上预测对比的筛选条件。"""

    running_set: tuple[str, ...] | None = None
    prediction_source: str | None = None
    model_version_id: uuid.UUID | None = None
    started_at_gte: datetime | None = None
    started_at_lt: datetime | None = None


@dataclass(frozen=True)
class PredictionEpisode:
    """单条待对比开关机事件的实测与预测核心字段快照。"""

    started_at: datetime
    running_set: list[str]
    actual_minutes: int | None
    predicted_minutes: float | None
    prediction_source: str | None
    predicted_model_id: uuid.UUID | None
    predicted_model_version_id: uuid.UUID | None


@dataclass(frozen=True)
class ComparableEpisode:
    """可参与预测误差统计的标准化事件样本。"""

    started_at: datetime
    running_set: list[str]
    actual_minutes: int
    predicted_minutes: float
    prediction_source: Literal["recorded", "backfilled"]
    predicted_model_id: uuid.UUID | None
    predicted_model_version_id: uuid.UUID


@dataclass(frozen=True)
class SummaryParts:
    """预测对比摘要的通用统计结果与截断样本集合。"""

    total_episodes: int
    predicted_episodes: int
    missing_predictions: int
    overall: PredictionAccuracyBlockOut
    recorded: PredictionAccuracyBlockOut
    backfilled: PredictionAccuracyBlockOut
    versions: list[PredictionVersionRefOut]
    recent: list[ComparableEpisode]
    is_points_truncated: bool
    latest_backfill: StartupPredictionBackfillOut | None


def rejected(field: str, message: str) -> ValidationFailed:
    """构造筛选参数校验失败异常。Args: field, message。"""
    return ValidationFailed(
        message,
        details=(
            FieldError(field=field, code="invalid_filter", message=message),
        ),
    )


def parse_serials(raw: str | None) -> tuple[str, ...] | None:
    """解析并规范化运行组合序列号参数。Args: raw。"""
    if raw is None:
        return None
    serials = [item.strip() for item in raw.split(",") if item.strip()]
    if not serials:
        raise rejected("running_set", "运行组合不能为空")
    if len(serials) > MAX_FILTER_SERIALS:
        raise rejected("running_set", "运行组合里的空调台数超出上限")
    return tuple(sorted(set(serials)))


def anchor_of(after: str | None) -> datetime | None:
    """从游标字符串解析并归一化为 UTC 的锚点时刻。Args: after。"""
    if after is None:
        return None
    payload = decode_cursor(after)
    moment = payload.get(CURSOR_TIME_FIELD)
    if moment is None:
        raise rejected("after", "游标不可解析，请从上一页响应里原样带回")
    try:
        parsed = datetime.fromisoformat(moment)
        if parsed.tzinfo is None:
            raise ValueError("游标时间戳缺少时区")
        return to_utc(parsed)
    except (ValueError, OverflowError) as error:
        raise rejected(
            "after", "游标不可解析，请从上一页响应里原样带回"
        ) from error


def parse_comparison_filters(
    running_set: str | None,
    *,
    extra: EpisodeFilterQuery | None = None,
) -> ComparisonFilters:
    """解析并校验历史预测对比筛选参数。Args: running_set, extra。"""
    source = extra.prediction_source if extra is not None else None
    if source is not None and source not in PREDICTION_SOURCES:
        raise rejected("prediction_source", "预测来源取值不在目录内")
    since = extra.started_at_gte if extra is not None else None
    until = extra.started_at_lt if extra is not None else None
    if since is not None and until is not None and since >= until:
        raise rejected("started_at__gte", "起始时间必须早于结束时间")
    return ComparisonFilters(
        running_set=parse_serials(running_set),
        prediction_source=source,
        model_version_id=extra.model_version_id if extra else None,
        started_at_gte=since,
        started_at_lt=until,
    )


def parse_episode_filters(
    outcome: str | None,
    running_set: str | None,
    *,
    valid_outcomes: Collection[str],
    invalid_outcome_message: str,
    extra: EpisodeFilterQuery | None = None,
) -> EpisodePage:
    """按事件结果目录校验并构造分页筛选条件。

    Args: outcome, running_set, valid_outcomes, invalid_outcome_message, extra。
    """
    if outcome is not None and outcome not in valid_outcomes:
        raise rejected("outcome", invalid_outcome_message)
    base = parse_comparison_filters(running_set, extra=extra)
    return EpisodePage(
        limit=0,
        outcome=outcome,
        running_set=base.running_set,
        prediction_source=base.prediction_source,
        model_version_id=base.model_version_id,
        started_at_gte=base.started_at_gte,
        started_at_lt=base.started_at_lt,
        should_include_excluded=(
            extra.should_include_excluded if extra else True
        ),
        has_prediction=extra.has_prediction if extra else None,
    )


def encode_next_cursor(
    last_started_at: datetime | None, *, has_more: bool
) -> str | None:
    """根据当前页末尾事件时刻编码下一页游标。

    Args: last_started_at, has_more。
    """
    if not has_more or last_started_at is None:
        return None
    return encode_cursor({CURSOR_TIME_FIELD: format_rfc3339(last_started_at)})


def apply_non_source_filters(
    rows: Sequence[PredictionEpisode], filters: ComparisonFilters
) -> list[PredictionEpisode]:
    """按组合、模型版本与时间范围筛选事件记录。Args: rows, filters。"""
    result: list[PredictionEpisode] = []
    wanted_set = (
        list(filters.running_set) if filters.running_set is not None else None
    )
    for row in rows:
        if wanted_set is not None and list(row.running_set) != wanted_set:
            continue
        if (
            filters.model_version_id is not None
            and row.predicted_model_version_id != filters.model_version_id
        ):
            continue
        if (
            filters.started_at_gte is not None
            and row.started_at < filters.started_at_gte
        ):
            continue
        if (
            filters.started_at_lt is not None
            and row.started_at >= filters.started_at_lt
        ):
            continue
        result.append(row)
    return result


def apply_source_filter(
    rows: Sequence[PredictionEpisode], source: str | None
) -> list[PredictionEpisode]:
    """按预测来源筛选事件记录，未指定来源时原样返回。Args: rows, source。"""
    if source is None:
        return list(rows)
    return [row for row in rows if row.prediction_source == source]


def extract_comparable(
    rows: Sequence[PredictionEpisode],
) -> list[ComparableEpisode]:
    """将具备实测与预测值的事件行提取为可对比样本列表。Args: rows。"""
    items: list[ComparableEpisode] = []
    for row in rows:
        if (
            row.actual_minutes is None
            or row.predicted_minutes is None
            or row.prediction_source is None
            or row.predicted_model_version_id is None
        ):
            continue
        items.append(
            ComparableEpisode(
                started_at=row.started_at,
                running_set=list(row.running_set),
                actual_minutes=row.actual_minutes,
                predicted_minutes=row.predicted_minutes,
                prediction_source=cast(
                    Literal["recorded", "backfilled"], row.prediction_source
                ),
                predicted_model_id=row.predicted_model_id,
                predicted_model_version_id=row.predicted_model_version_id,
            )
        )
    return items


def accuracy_block(
    rows: Sequence[ComparableEpisode],
) -> PredictionAccuracyBlockOut:
    """统计一组可对比事件样本的整体与分项预测误差指标。Args: rows。"""
    if not rows:
        return PredictionAccuracyBlockOut(
            sample_count=0,
            mae=None,
            rmse=None,
            bias=None,
            zero_count=0,
            zero_mae=None,
            waiting_count=0,
            waiting_mae=None,
        )
    errors = [row.predicted_minutes - float(row.actual_minutes) for row in rows]
    zero_abs = [
        abs(error)
        for row, error in zip(rows, errors, strict=True)
        if row.actual_minutes == 0
    ]
    waiting_abs = [
        abs(error)
        for row, error in zip(rows, errors, strict=True)
        if row.actual_minutes > 0
    ]
    total = len(errors)
    return PredictionAccuracyBlockOut(
        sample_count=total,
        mae=sum(abs(error) for error in errors) / total,
        rmse=math.sqrt(sum(error * error for error in errors) / total),
        bias=sum(errors) / total,
        zero_count=len(zero_abs),
        zero_mae=(sum(zero_abs) / len(zero_abs)) if zero_abs else None,
        waiting_count=len(waiting_abs),
        waiting_mae=(
            (sum(waiting_abs) / len(waiting_abs)) if waiting_abs else None
        ),
    )


async def build_version_refs(
    comparable_rows: Sequence[ComparableEpisode],
    *,
    load_labels: Callable[
        [list[uuid.UUID]], Awaitable[Mapping[uuid.UUID, tuple[str, int]]]
    ],
) -> list[PredictionVersionRefOut]:
    """按可对比样本汇总模型版本出现次数并补齐版本名称标签。

    Args: comparable_rows, load_labels。
    """
    total_counts: Counter[uuid.UUID] = Counter()
    recorded_counts: Counter[uuid.UUID] = Counter()
    backfilled_counts: Counter[uuid.UUID] = Counter()
    model_by_version: dict[uuid.UUID, uuid.UUID | None] = {}
    for row in comparable_rows:
        version_id = row.predicted_model_version_id
        total_counts[version_id] += 1
        if row.prediction_source == PREDICTION_SOURCE_RECORDED:
            recorded_counts[version_id] += 1
        elif row.prediction_source == PREDICTION_SOURCE_BACKFILLED:
            backfilled_counts[version_id] += 1
        if row.predicted_model_id is not None:
            model_by_version[version_id] = row.predicted_model_id
        else:
            model_by_version.setdefault(version_id, None)
    labels = await load_labels(list(total_counts))
    refs = [
        PredictionVersionRefOut(
            model_version_id=version_id,
            model_id=model_by_version.get(version_id),
            name=labels[version_id][0] if version_id in labels else None,
            version=labels[version_id][1] if version_id in labels else None,
            count=count,
            recorded_count=recorded_counts[version_id],
            backfilled_count=backfilled_counts[version_id],
        )
        for version_id, count in total_counts.items()
    ]
    refs.sort(
        key=lambda item: (-item.count, item.name or "", -(item.version or 0))
    )
    return refs


def empty_summary_parts(
    latest_backfill: StartupPredictionBackfillOut | None,
) -> SummaryParts:
    """构造无当前批次时的空预测对比统计骨架。Args: latest_backfill。"""
    empty = accuracy_block(())
    return SummaryParts(
        total_episodes=0,
        predicted_episodes=0,
        missing_predictions=0,
        overall=empty,
        recorded=empty,
        backfilled=empty,
        versions=[],
        recent=[],
        is_points_truncated=False,
        latest_backfill=latest_backfill,
    )


def assemble_summary_parts(
    *,
    total_episodes: int,
    predicted_selected: Sequence[ComparableEpisode],
    predicted_base: Sequence[ComparableEpisode],
    missing: int,
    versions: list[PredictionVersionRefOut],
    latest_backfill: StartupPredictionBackfillOut | None,
) -> SummaryParts:
    """汇总选中样本与基线样本的误差分项及最近图表样本。

    Args: total_episodes, predicted_selected, predicted_base, missing,
        versions, latest_backfill。
    """
    recorded_rows = [
        row
        for row in predicted_base
        if row.prediction_source == PREDICTION_SOURCE_RECORDED
    ]
    backfilled_rows = [
        row
        for row in predicted_base
        if row.prediction_source == PREDICTION_SOURCE_BACKFILLED
    ]
    is_truncated = len(predicted_selected) > MAX_COMPARISON_POINTS
    recent = list(predicted_selected[-MAX_COMPARISON_POINTS:])
    return SummaryParts(
        total_episodes=total_episodes,
        predicted_episodes=len(predicted_selected),
        missing_predictions=missing,
        overall=accuracy_block(predicted_selected),
        recorded=accuracy_block(recorded_rows),
        backfilled=accuracy_block(backfilled_rows),
        versions=versions,
        recent=recent,
        is_points_truncated=is_truncated,
        latest_backfill=latest_backfill,
    )
