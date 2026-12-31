"""提供公式求值所需的历史数据、跨表引用与模型上下文加载能力。"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, tzinfo
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud import (
    RecordWindow,
    record_crud,
)
from platform_server.apps.dataset.errors import DatasetRecordInvalid
from platform_server.apps.dataset.formula import (
    AnalysisModel,
    AnalysisUnavailable,
    ComputePlan,
    HistoryCache,
    RowSnapshot,
    WholeStats,
    WindowRef,
    WindowSpec,
    window_lower_bound,
)
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services import analysis_provider
from platform_server.apps.dataset.services.effective import to_snapshot
from platform_server.apps.dataset.services.sessions import Sessions

MAX_FORMULA_HISTORY_ROWS = 200_000  # 公式历史预取最大行数上限


@dataclass(frozen=True)
class ComputeScope:
    """公式求值所需的静态计划、台账映射、时区与模型作用域。"""

    plan: ComputePlan
    table_ids: dict[str, uuid.UUID]
    timezone: tzinfo
    models: dict[str, AnalysisModel | AnalysisUnavailable] = field(
        default_factory=dict[str, AnalysisModel | AnalysisUnavailable]
    )

    @property
    def max_prev(self) -> int:
        """获取公式引用的最大前置回溯行数。"""
        return max(
            (ref.steps for ref in self.plan.prev_refs),
            default=0,
        )

    @property
    def local_windows(self) -> set[WindowSpec]:
        """获取本表引用的时间窗口集合。"""
        return {
            ref.spec for ref in self.plan.window_refs if ref.table_code is None
        }

    @property
    def external_windows(self) -> list[WindowRef]:
        """获取跨表引用的时间窗口列表。"""
        return [
            ref for ref in self.plan.window_refs if ref.table_code is not None
        ]


@dataclass(frozen=True)
class RowTarget:
    """待求值数据行的定位与可选当前行覆盖信息。"""

    table_id: uuid.UUID
    ts: datetime
    exclude_row_id: uuid.UUID | None = None
    current_values: dict[str, Any] | None = None


@dataclass(frozen=True)
class WholeRefKey:
    """整列聚合引用的输出键与目标列名映射。"""

    reference: str
    column: str


@dataclass(frozen=True)
class RowSpan:
    """待求值批次覆盖的时间区间与时间戳集合。"""

    table_id: uuid.UUID
    start: datetime
    end: datetime
    timestamps: tuple[datetime, ...] = ()


def earliest_window_lower_bound(
    timestamps: Sequence[datetime],
    specs: Iterable[WindowSpec],
    tz: tzinfo,
    *,
    fallback: datetime,
) -> datetime:
    """计算整批目标时刻在指定窗口集合下的最早下界。

    Args: timestamps, specs, tz, fallback。
    """
    moments = timestamps if timestamps else (fallback,)
    lowers = [
        window_lower_bound(moment, spec, tz)
        for spec in specs
        for moment in moments
    ]
    return min(lowers) if lowers else fallback


async def load_formula_rows(
    session: AsyncSession, window: RecordWindow
) -> list[DatasetRecord]:
    """在行数上限内预取公式计算所需的历史记录。

    Args: session, window。
    """
    rows = await record_crud.scan_oldest(
        session, window=window, limit=MAX_FORMULA_HISTORY_ROWS
    )
    if len(rows) > MAX_FORMULA_HISTORY_ROWS:
        raise DatasetRecordInvalid(
            f"公式历史预取超过 {MAX_FORMULA_HISTORY_ROWS} 行，数据不完整，"
            "请缩短公式窗口或重算范围"
        )
    return rows


async def load_history(
    session: AsyncSession, scope: ComputeScope, target: RowTarget
) -> HistoryCache:
    """加载单行公式求值所需的全部历史数据与模型定义。

    Args: session, scope, target。
    """
    cache = HistoryCache(tz=scope.timezone)
    cache.models = scope.models
    if not scope.plan.needs_history:
        return cache
    span = RowSpan(table_id=target.table_id, start=target.ts, end=target.ts)
    cache.external_rows = await load_external_rows(session, scope, span)
    cache.whole_stats = fold_current(
        await load_whole_stats(session, scope, target), target.current_values
    )
    cache.prev_rows = await _load_prev(session, scope, target)
    cache.window_rows = await _load_windows(session, scope, target)
    return cache


async def prepare_models(
    sessions: Sessions, scope: ComputeScope
) -> ComputeScope:
    """加载公式作用域所需的分析模型并返回更新后的作用域。

    Args: sessions, scope。
    """
    models = await analysis_provider.load_models(
        sessions, frozenset(scope.plan.model_refs)
    )
    return replace(scope, models=models)


async def load_whole_stats(
    session: AsyncSession, scope: ComputeScope, target: RowTarget
) -> dict[str, WholeStats]:
    """加载作用域内全部整列聚合引用对应的统计底数。

    Args: session, scope, target。
    """
    stats: dict[str, WholeStats] = {}
    by_table: dict[str | None, list[WholeRefKey]] = {}
    for ref in scope.plan.whole_refs:
        by_table.setdefault(ref.table_code, []).append(
            WholeRefKey(reference=ref.key, column=ref.column_key)
        )
    for code, refs in by_table.items():
        table_id = (
            target.table_id if code is None else scope.table_ids.get(code)
        )
        if table_id is None:
            stats.update({item.reference: WholeStats() for item in refs})
            continue
        stats.update(
            await _stats_of(
                session,
                table_id=table_id,
                refs=refs,
                exclude_row_id=target.exclude_row_id if code is None else None,
            )
        )
    return stats


def fold_current(
    stats: dict[str, WholeStats], values: dict[str, Any] | None
) -> dict[str, WholeStats]:
    """将当前行数值并入本表的整列统计底数。

    Args: stats, values。
    """
    if values is None:
        return stats
    return {
        key: (
            stats[key].fold(values.get(key)) if "." not in key else stats[key]
        )
        for key in stats
    }


async def load_external_rows(
    session: AsyncSession, scope: ComputeScope, span: RowSpan
) -> dict[str, list[RowSnapshot]]:
    """加载跨表公式引用所需的外部台账历史快照。

    Args: session, scope, span。
    """
    rows: dict[str, list[RowSnapshot]] = {}
    for code in sorted(scope.plan.external_table_codes):
        table_id = scope.table_ids.get(code)
        if table_id is None:
            rows[code] = []
            continue
        rows[code] = await _external_series(
            session, scope, span, table_id, code
        )
    return rows


async def _stats_of(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    refs: list[WholeRefKey],
    exclude_row_id: uuid.UUID | None,
) -> dict[str, WholeStats]:
    """查询指定台账若干列的整列聚合统计。

    Args: session, table_id, refs, exclude_row_id。
    """
    found = await record_crud.whole_stats(
        session,
        table_id=table_id,
        keys=[item.column for item in refs],
        exclude_row_id=exclude_row_id,
    )
    empty = WholeStats()
    return {item.reference: found.get(item.column, empty) for item in refs}


async def _load_prev(
    session: AsyncSession, scope: ComputeScope, target: RowTarget
) -> list[RowSnapshot]:
    """加载目标行之前指定数量的前置行快照。

    Args: session, scope, target。
    """
    if scope.max_prev <= 0:
        return []
    rows = await record_crud.list_before(
        session,
        window=RecordWindow(
            table_id=target.table_id,
            before=target.ts,
            exclude_row_id=target.exclude_row_id,
        ),
        limit=scope.max_prev,
    )
    return [to_snapshot(row) for row in rows]


async def _load_windows(
    session: AsyncSession, scope: ComputeScope, target: RowTarget
) -> dict[str, list[RowSnapshot]]:
    """加载本表各时间窗口引用所需的历史快照映射。

    Args: session, scope, target。
    """
    specs = scope.local_windows
    if not specs:
        return {}
    lowers = [
        window_lower_bound(target.ts, spec, scope.timezone) for spec in specs
    ]
    rows = await load_formula_rows(
        session,
        window=RecordWindow(
            table_id=target.table_id,
            since=min(lowers),
            until=target.ts,
            exclude_row_id=target.exclude_row_id,
        ),
    )
    widest = [to_snapshot(row) for row in rows]
    return {spec.literal: widest for spec in specs}


async def _external_series(
    session: AsyncSession,
    scope: ComputeScope,
    span: RowSpan,
    table_id: uuid.UUID,
    code: str,
) -> list[RowSnapshot]:
    """加载单张外部台账在目标区间内所需的历史快照序列。

    Args: session, scope, span, table_id, code。
    """
    specs = [
        ref.spec for ref in scope.external_windows if ref.table_code == code
    ]
    lower = min(
        earliest_window_lower_bound(
            span.timestamps, specs, scope.timezone, fallback=span.start
        ),
        span.start,
    )
    series = await load_formula_rows(
        session,
        window=RecordWindow(table_id=table_id, since=lower, until=span.end),
    )
    anchor = await record_crud.list_before(
        session,
        window=RecordWindow(table_id=table_id, before=lower),
        limit=1,
    )
    return [to_snapshot(row) for row in [*reversed(anchor), *series]]
