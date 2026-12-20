"""按窗口合并取数，再按依赖顺序求值报告指标。"""

from dataclasses import dataclass, field, replace
from datetime import datetime
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from platform_server.apps.dataset.services import report_formula
from platform_server.apps.report.schemas.document import MetricDef
from platform_server.apps.report.schemas.preview import MetricValue
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.aggregation import (
    aggregate,
    decimal_value,
    formula_values,
    value_kind,
    wire_value,
)
from platform_server.apps.report.services.document import metric_order
from platform_server.apps.report.services.period import (
    WindowOptions,
    resolve_window,
)
from platform_server.apps.report.services.source import (
    SourceData,
    SourceWindow,
    latest_stamp,
    read_window,
)

MAX_TOTAL_ROWS = 50_000  # 单次报告取数总行数上限
MAX_OUTPUT_VALUES = 50_000  # 单次报告输出值数量上限


def _prefetched_source(
    context: "PreviewContext", table: str
) -> SourceData | None:
    """按来源标识获取已预取的外部数据。Args: context, table。"""
    if table.startswith("api:"):
        return context.api_data.get(table)
    if table.startswith("collect:"):
        return context.collect_data.get(table)
    return None


@dataclass
class PreviewContext:
    """单次试算内的上下文状态与预取数据。"""

    template: TemplateBody
    period: str
    timezone: str
    output_values: int = 0
    windows: dict[SourceWindow, SourceData] = field(
        default_factory=dict[SourceWindow, SourceData]
    )
    latest: dict[tuple[str, datetime], datetime | None] = field(
        default_factory=dict[tuple[str, datetime], datetime | None]
    )
    api_data: dict[str, SourceData] = field(
        default_factory=dict[str, SourceData]
    )
    #: 试算时取数失败的 API 来源 → 原因；引用它的指标与节点按这句报错
    api_errors: dict[str, str] = field(default_factory=dict[str, str])
    collect_data: dict[str, SourceData] = field(
        default_factory=dict[str, SourceData]
    )
    #: 试算时取数失败的采集来源 → 原因
    collect_errors: dict[str, str] = field(default_factory=dict[str, str])

    def _consumed_rows(self) -> int:
        """统计已消耗的取数总行数。"""
        dataset_rows = sum(
            len(found.rows)
            for key, found in self.windows.items()
            if not key.table.startswith(("api:", "collect:"))
        )
        prefetched_rows = sum(
            len(found.rows) for found in self.api_data.values()
        )
        prefetched_rows += sum(
            len(found.rows) for found in self.collect_data.values()
        )
        return dataset_rows + prefetched_rows

    async def read(
        self, session: AsyncSession, window: SourceWindow
    ) -> SourceData:
        """读取指定窗口数据并执行行预算约束。Args: session, window。"""
        if window in self.windows:
            return self.windows[window]
        if window.table in self.api_errors:
            raise ValueError(self.api_errors[window.table])
        if window.table in self.collect_errors:
            raise ValueError(self.collect_errors[window.table])
        if window.table.startswith(("api:", "collect:")):
            found = _prefetched_source(self, window.table)
            if found is None:
                kind = (
                    "第三方 API"
                    if window.table.startswith("api:")
                    else "采集点位"
                )
                raise ValueError(f"{kind}数据尚未获取，请重新检查数据来源")
            self.windows[window] = replace(
                found,
                rows=found.rows[-window.limit :],
                is_truncated=(
                    found.is_truncated or len(found.rows) > window.limit
                ),
            )
            return self.windows[window]
        remaining = MAX_TOTAL_ROWS - self._consumed_rows()
        if remaining <= 0:
            raise ValueError("本次报告取数总量已达到上限，请缩小时间窗")
        bounded = replace(window, limit=min(window.limit, remaining))
        self.windows[window] = await read_window(session, bounded)
        return self.windows[window]


def _metric_offset(context: PreviewContext, metric: MetricDef) -> int:
    """确定指标对应的报告期偏移。Args: context, metric。"""
    table = metric.table or ""
    if table.startswith("api:"):
        source = next(
            (
                item
                for item in context.template.api_sources
                if table == f"api:{item.code}"
            ),
            None,
        )
        if source is None:
            raise ValueError("引用了未定义的第三方 API 数据来源")
        return source.offset
    if table.startswith("collect:"):
        collect_source = next(
            (
                item
                for item in context.template.collect_sources
                if table == f"collect:{item.code}"
            ),
            None,
        )
        if collect_source is None:
            raise ValueError("引用了未定义的采集数据来源")
        return collect_source.offset
    return metric.offset


async def metric_window(
    session: AsyncSession, context: PreviewContext, metric: MetricDef
) -> SourceWindow:
    """计算指标的查询时间边界与陈旧标记。Args: session, context, metric。"""
    zone = ZoneInfo(context.timezone)
    table = metric.table or ""
    offset = _metric_offset(context, metric)
    options = WindowOptions(offset=offset, window=metric.window)
    since, until = resolve_window(
        context.period, context.template.granularity, zone, options
    )
    period_since, _ = resolve_window(
        context.period,
        context.template.granularity,
        zone,
        WindowOptions(offset=offset),
    )
    if metric.anchor == "latest" and not table.startswith(("api:", "collect:")):
        cache_key = (table, until)
        if cache_key not in context.latest:
            context.latest[cache_key] = await latest_stamp(
                session, table, until
            )
        since, until = resolve_window(
            context.period,
            context.template.granularity,
            zone,
            WindowOptions(
                offset=metric.offset,
                window=metric.window,
                latest=context.latest[cache_key],
            ),
        )
    return SourceWindow(
        table=table,
        since=since,
        until=until,
        is_stale=until <= period_since,
    )


async def resolve_metrics(
    session: AsyncSession, context: PreviewContext
) -> list[MetricValue]:
    """按依赖顺序计算全部指标并记录缺失、截断与错误。Args: session, context。"""
    by_name = {metric.name: metric for metric in context.template.metrics}
    found: dict[str, MetricValue] = {}
    for name in metric_order(context.template.metrics):
        metric = by_name[name]
        try:
            found[name] = (
                _evaluate_expression(metric, found)
                if metric.mode == "expr"
                else await _resolve_source(session, context, metric)
            )
        except (AppError, ValueError, report_formula.FormulaError) as error:
            message = (
                error.message if isinstance(error, AppError) else str(error)
            )
            found[name] = MetricValue(name=name, value=None, error=message)
    return [found[metric.name] for metric in context.template.metrics]


def _evaluate_expression(
    metric: MetricDef, found: dict[str, MetricValue]
) -> MetricValue:
    """基于已求值指标计算表达式指标。Args: metric, found。"""
    expression = metric.expr or ""
    references = report_formula.metric_references(expression)
    if any(found[name].error for name in references):
        return MetricValue(
            name=metric.name, value=None, error="所引用指标取数失败"
        )
    values = formula_values(list(found.values()))
    result = report_formula.evaluate_metrics(expression, values)
    wired = wire_value(result)
    return MetricValue(
        name=metric.name,
        value=wired,
        value_kind=value_kind(result) if wired is not None else "empty",
        error="表达式计算失败或结果无效" if wired is None else None,
        is_stale=any(found[name].is_stale for name in references),
        is_truncated=any(found[name].is_truncated for name in references),
    )


async def _resolve_source(
    session: AsyncSession, context: PreviewContext, metric: MetricDef
) -> MetricValue:
    """读取来源窗口并按口径聚合生成指标值。Args: session, context, metric。"""
    window = await metric_window(session, context, metric)
    found = await context.read(session, window)
    column = next((col for col in found.columns if col.key == metric.key), None)
    if column is None:
        raise ValueError("指标引用的数据字段不存在")
    values = [row.values.get(metric.key or "") for row in found.rows]
    mode = "last" if metric.mode in ("latest", "at_bucket") else metric.agg
    if column.data_type != "number" and mode not in ("count", "first", "last"):
        raise ValueError(f"非数字字段「{column.name}」不支持「{mode}」聚合")
    raw = aggregate(values, mode)
    if column.data_type == "number" and raw is not None:
        raw = decimal_value(raw)
    result = wire_value(raw)
    return MetricValue(
        name=metric.name,
        value=result,
        value_kind=value_kind(raw),
        is_stale=found.is_stale,
        since=window.since,
        until=window.until,
        error="窗口内没有有效数据" if result is None else None,
        is_truncated=found.is_truncated and metric.mode == "window_agg",
    )
