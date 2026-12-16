"""空调原始数据的读取面：可绑定对象发现、表格翻页与聚合序列。

区间上限、游标口径与桶档位见 docs/AC_DATA_DESIGN.md §5.2、§5.5、§5.6。
"""

import math
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from lib.errors import ValidationFailed
from lib.utils.timeutils import to_utc
from lib.web import CursorPage, CursorParams, decode_cursor, encode_cursor
from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    SOURCE_TIME_COLUMN,
    metric_keys,
)
from platform_server.apps.hvac.errors import (
    CursorInvalid,
    MetricUnknown,
    TimeRangeInvalid,
)
from platform_server.apps.hvac.schemas import (
    RawSampleOut,
    RawSeriesOut,
    SeriesOptions,
    SeriesPointOut,
    SourceObjectOut,
    SourceObjectsOut,
    TimeWindow,
)
from platform_server.apps.hvac.services.ac_data_service import (
    require_binding,
    require_dataset,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_frames import to_finite_float
from platform_server.apps.hvac.services.sessions import Sessions

# 表格一次最多看一个月，折线图一次最多看一年——不给一个能拉全表的入口
MAX_SAMPLES_SPAN = timedelta(days=31)
MAX_SERIES_SPAN = timedelta(days=366)
# 折线图的桶档位，向上取到最近的一档
BUCKET_MINUTES = (1, 5, 10, 15, 30, 60, 120, 360, 720, 1440)
# 一次最多画几条线：再多前端也读不出来，而每条线都是一列聚合
MAX_SERIES_METRICS = 8
# 游标里锚点时刻与同刻已消费偏移的字段名
CURSOR_TIME_FIELD = "ts"
CURSOR_SKIP_FIELD = "skip"
_CURSOR_FIELDS = frozenset({CURSOR_TIME_FIELD, CURSOR_SKIP_FIELD})
# 同一时刻允许跨越的最大重复行数上限，防异常游标放大 TOP 触发拒绝服务
MAX_CURSOR_SKIP = 10_000


@dataclass(frozen=True)
class SampleCursor:
    """一次原始数据翻页的锚点：起始时刻（UTC）与该时刻上已消费的行数。"""

    ts: datetime
    skip: int = 0


async def list_source_objects(
    reader: AcSourceReader, *, dataset: str
) -> SourceObjectsOut:
    """外库里列形状符合该数据集的全部对象。

    Args: reader, dataset。
    """
    spec = require_dataset(dataset)
    required = (SOURCE_TIME_COLUMN, *metric_keys(spec))
    names = await reader.list_bindable_objects(required)
    captions = await reader.list_captions()
    return SourceObjectsOut(
        items=[
            SourceObjectOut(
                name=name,
                caption=caption_for(name, captions),
                # ⚠ 恒为 null：可绑定的都是视图，SQL Server 不为视图存行数
                # 统计，真去数一次就是一次 190 万行的全扫描
                row_count_hint=None,
            )
            for name in names
        ]
    )


def caption_for(name: str, captions: Mapping[str, str]) -> str | None:
    """按对象名末段的设备号取厂商台账里的名字，对不上给 None。

    Args: name, captions。
    """
    return captions.get(name.rsplit("_", maxsplit=1)[-1])


async def _source_object(sessions: Sessions, unit_id: uuid.UUID) -> str:
    """在短事务内读出这次请求的来源对象。Args: sessions, unit_id。"""
    async with sessions.session() as session:
        binding = await require_binding(
            session, ac_unit_id=unit_id, dataset=DATASET_RAW_MINUTE
        )
        return binding.source_object


async def list_raw_samples(
    sessions: Sessions,
    reader: AcSourceReader,
    *,
    ac_unit_id: uuid.UUID,
    window: TimeWindow,
    cursor: CursorParams,
) -> CursorPage[RawSampleOut]:
    """一台空调的原始数据表格，游标翻页。

    Args: sessions, reader, ac_unit_id, window, cursor。
    """
    source_object = await _source_object(sessions, ac_unit_id)
    ensure_window(window, max_span=MAX_SAMPLES_SPAN)
    columns = metric_keys(require_dataset(DATASET_RAW_MINUTE))
    anchor = anchor_of(cursor.after, window)
    if anchor.ts >= to_utc(window.end):
        return CursorPage[RawSampleOut](items=[], next=None, has_more=False)
    rows = await reader.fetch_samples(
        source_object=source_object,
        columns=columns,
        window=TimeWindow(start=anchor.ts, end=window.end),
        # 跳过同刻已返回的行并多取一行判断还有没有下一页，省掉一次 count
        row_limit=cursor.limit + anchor.skip + 1,
    )
    return to_cursor_page(
        rows, limit=cursor.limit, columns=columns, anchor=anchor
    )


async def list_raw_series(
    sessions: Sessions,
    reader: AcSourceReader,
    *,
    ac_unit_id: uuid.UUID,
    window: TimeWindow,
    options: SeriesOptions,
) -> RawSeriesOut:
    """一台空调的聚合序列，桶宽由服务端按点数上限挑并回显。

    Args: sessions, reader, ac_unit_id, window, options。
    """
    source_object = await _source_object(sessions, ac_unit_id)
    ensure_window(window, max_span=MAX_SERIES_SPAN)
    metrics = validated_metrics(options.metrics)
    bucket_minutes = choose_bucket_minutes(
        window.end - window.start, options.max_points
    )
    rows = await reader.fetch_buckets(
        source_object=source_object,
        columns=metrics,
        window=window,
        bucket_minutes=bucket_minutes,
    )
    return RawSeriesOut(
        interval_minutes=bucket_minutes,
        metrics=list(metrics),
        points=[
            SeriesPointOut.model_validate(
                {
                    "ts": row.ts,
                    "values": {
                        name: to_finite_float(row.values.get(name))
                        for name in metrics
                    },
                }
            )
            for row in rows
        ],
    )


def ensure_window(window: TimeWindow, *, max_span: timedelta) -> None:
    """区间必须带时区、左闭右开且不超上限。

    ⚠ naive 时间一律拒绝：把它当成 UTC 还是当成服务器本地时都只是猜，而猜错
    的表现是「同一个请求在不同机器上取到不同的数据」，两边都不报错。
    Args: window, max_span。
    """
    if window.start.tzinfo is None or window.end.tzinfo is None:
        raise TimeRangeInvalid("时间必须带时区，形如 2026-08-12T00:00:00Z")
    if window.start >= window.end:
        raise TimeRangeInvalid("区间左端必须早于右端")
    if window.end - window.start > max_span:
        raise TimeRangeInvalid(f"区间不得超过 {max_span.days} 天")


def choose_bucket_minutes(span: timedelta, max_points: int) -> int:
    """按点数上限挑一个桶档位，向上取到最近的一档。

    Args: span, max_points。
    """
    wanted = math.ceil(span.total_seconds() / 60 / max_points)
    for minutes in BUCKET_MINUTES:
        if minutes >= wanted:
            return minutes
    return BUCKET_MINUTES[-1]


def validated_metrics(raw: str) -> tuple[str, ...]:
    """把逗号分隔的指标串校验成目录内的 key 元组，保持请求顺序。

    Args: raw。
    """
    allowed = set(metric_keys(require_dataset(DATASET_RAW_MINUTE)))
    wanted = tuple(
        dict.fromkeys(item.strip() for item in raw.split(",") if item.strip())
    )
    unknown = [key for key in wanted if key not in allowed]
    if unknown:
        raise MetricUnknown(f"指标不在目录内：{'、'.join(sorted(unknown))}")
    if not wanted:
        raise MetricUnknown("至少要选一个指标")
    if len(wanted) > MAX_SERIES_METRICS:
        raise MetricUnknown(f"一次最多看 {MAX_SERIES_METRICS} 个指标")
    return wanted


def anchor_of(after: str | None, window: TimeWindow) -> SampleCursor:
    """首页从区间左端起算，翻页从游标锚点与同刻已消费偏移起算。

    Args: after, window。
    """
    window_start = to_utc(window.start)
    if after is None:
        return SampleCursor(ts=window_start, skip=0)
    decoded = decode_anchor(after)
    if decoded.ts < window_start:
        return SampleCursor(ts=window_start, skip=0)
    return decoded


def decode_anchor(raw: str) -> SampleCursor:
    """把游标解回锚点时刻与同刻偏移；畸形输入一律按游标不可解析拒绝。

    Args: raw。
    """
    try:
        payload = decode_cursor(raw)
    except ValidationFailed as error:
        raise _cursor_rejected() from error
    if not set(payload) <= _CURSOR_FIELDS:
        raise _cursor_rejected()
    moment = payload.get(CURSOR_TIME_FIELD)
    if moment is None:
        raise _cursor_rejected()
    try:
        parsed = datetime.fromisoformat(moment)
    except ValueError as error:
        raise _cursor_rejected() from error
    if parsed.tzinfo is None:
        raise _cursor_rejected()
    raw_skip = payload.get(CURSOR_SKIP_FIELD)
    # 兼容旧格式纯时间戳游标：不含 skip 时视为锚点时刻已返回 1 行
    skip = 1 if raw_skip is None else _parse_skip(raw_skip)
    return SampleCursor(ts=to_utc(parsed), skip=skip)


def _parse_skip(raw: str) -> int:
    """解析并校验游标里的同刻跳过计数。

    Args: raw。
    """
    if not raw.isascii() or not raw.isdigit():
        raise _cursor_rejected()
    value = int(raw)
    if value < 1 or value > MAX_CURSOR_SKIP or str(value) != raw:
        raise _cursor_rejected()
    return value


def to_cursor_page(
    rows: Sequence[SourceRow],
    *,
    limit: int,
    columns: Sequence[str],
    anchor: SampleCursor | None = None,
) -> CursorPage[RawSampleOut]:
    """跳过同刻已消费行后切成一页，多出来的那一行只用于判断还有没有下一页。

    Args: rows, limit, columns, anchor。
    """
    unseen = _skip_consumed(rows, anchor)
    has_more = len(unseen) > limit
    visible = unseen[:limit]
    next_cursor = (
        _next_cursor(visible, anchor) if has_more and visible else None
    )
    return CursorPage[RawSampleOut](
        items=[to_sample(row, columns) for row in visible],
        next=next_cursor,
        has_more=has_more,
    )


def _skip_consumed(
    rows: Sequence[SourceRow], anchor: SampleCursor | None
) -> list[SourceRow]:
    """仅跳过与锚点时刻完全相同的已消费行，不误删更晚时刻的数据。

    Args: rows, anchor。
    """
    if anchor is None or anchor.skip <= 0:
        return list(rows)
    skipped = 0
    remaining: list[SourceRow] = []
    for row in rows:
        if to_utc(row.ts) == anchor.ts and skipped < anchor.skip:
            skipped += 1
            continue
        remaining.append(row)
    return remaining


def _next_cursor(
    visible: Sequence[SourceRow], anchor: SampleCursor | None
) -> str:
    """按本页末行时刻与同刻累计已消费行数构造下一页游标。

    ⚠ 时刻写 `isoformat()` 而不是截断到毫秒的 `format_rfc3339`，避免亚毫秒
    时间戳在翻页边界重复或遗漏。
    Args: visible, anchor。
    """
    last_ts = to_utc(visible[-1].ts)
    trailing = 0
    for row in reversed(visible):
        if to_utc(row.ts) == last_ts:
            trailing += 1
        else:
            break
    if anchor is not None and anchor.ts == last_ts:
        next_skip = anchor.skip + trailing
    else:
        next_skip = trailing
    return encode_cursor(
        {
            CURSOR_TIME_FIELD: last_ts.isoformat(),
            CURSOR_SKIP_FIELD: str(next_skip),
        }
    )


def to_sample(row: SourceRow, columns: Sequence[str]) -> RawSampleOut:
    """一行外库数据 → 一行表格。NULL、布尔与非有限数统一保持 null，不折成 0。

    Args: row, columns。
    """
    payload: dict[str, object] = {"ts": row.ts}
    payload.update(
        {name: to_finite_float(row.values.get(name)) for name in columns}
    )
    return RawSampleOut.model_validate(payload)


def _cursor_rejected() -> CursorInvalid:
    return CursorInvalid("游标不可解析，请从上一页响应里原样带回")
