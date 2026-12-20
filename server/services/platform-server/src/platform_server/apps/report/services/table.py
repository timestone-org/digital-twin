"""提供报告台账表格节点的归并、排序、截断与汇总能力。"""

from datetime import datetime
from zoneinfo import ZoneInfo

from platform_server.apps.report.schemas.common import Aggregation
from platform_server.apps.report.schemas.nodes import DataNodeSpec
from platform_server.apps.report.schemas.preview import NodeValue
from platform_server.apps.report.services.aggregation import (
    aggregate,
    format_value,
)
from platform_server.apps.report.services.source import SourceData

_AUTO_FORMATS = {  # 各时间粒度的默认时间格式
    "none": "%Y-%m-%d %H:%M",
    "hour": "%Y-%m-%d %H:00",
    "day": "%Y-%m-%d",
    "month": "%Y-%m",
}


def build_table(
    found: SourceData, spec: DataNodeSpec, timezone: str
) -> NodeValue:
    """根据取数结果与节点配置构造报告表格节点值。

    Args: found, spec, timezone。
    """
    columns = {column.key: column.name for column in found.columns}
    kinds = {column.key: column.data_type for column in found.columns}
    if not spec.keys or set(spec.keys) - columns.keys():
        raise ValueError("表格必须选择存在的台账列")
    values = _values(found, spec, timezone)
    is_truncated = found.is_truncated or len(values) > spec.limit
    values = values[-spec.limit :]
    if spec.order == "desc":
        values.reverse()
    if spec.is_time_shown:
        rows = [
            [
                _time_label(stamp, spec),
                *(
                    format_value(
                        value, _display_kind(kinds[key], spec), spec.decimals
                    )
                    for key, value in zip(spec.keys, row, strict=True)
                ),
            ]
            for stamp, row in values
        ]
        headers = ["时间", *(columns[key] for key in spec.keys)]
    else:
        rows = [
            [
                format_value(
                    value, _display_kind(kinds[key], spec), spec.decimals
                )
                for key, value in zip(spec.keys, row, strict=True)
            ]
            for _, row in values
        ]
        headers = [columns[key] for key in spec.keys]
    summary = spec.summary
    if summary != "none" and values:
        rows.append(_summary(values, summary, spec, kinds))
    return NodeValue(
        kind="dsTable",
        title=spec.title,
        columns=headers,
        rows=rows,
        is_truncated=is_truncated,
        is_stale=found.is_stale,
    )


def _values(
    found: SourceData, spec: DataNodeSpec, timezone: str
) -> list[tuple[datetime, list[object]]]:
    """提取并按需聚合表格的数据行序列。Args: found, spec, timezone。"""
    if spec.bucket == "none":
        zone = ZoneInfo(timezone)
        return [
            (
                row.ts.astimezone(zone),
                [row.values.get(key) for key in spec.keys],
            )
            for row in found.rows
        ]
    kinds = {column.key: column.data_type for column in found.columns}
    return [
        (
            stamp,
            [
                _aggregate_column(group[key], kinds[key], spec.agg)
                for key in spec.keys
            ],
        )
        for stamp, group in sorted(_groups(found, spec, timezone).items())
    ]


def _summary(
    values: list[tuple[datetime, list[object]]],
    mode: Aggregation,
    spec: DataNodeSpec,
    kinds: dict[str, str],
) -> list[str]:
    """计算可见数据行的汇总行单元格文本。Args: values, mode, spec, kinds。"""
    labels = {
        "avg": "均值",
        "sum": "合计",
        "min": "最小值",
        "max": "最大值",
        "count": "计数",
    }
    summary_cells = [
        format_value(
            _aggregate_column(
                [row[index] for _, row in values],
                _display_kind(kinds[key], spec),
                mode,
            ),
            ("number" if mode == "count" else _display_kind(kinds[key], spec)),
            spec.decimals,
        )
        for index, key in enumerate(spec.keys)
    ]
    if spec.is_time_shown:
        return [labels[mode], *summary_cells]
    if summary_cells and kinds[spec.keys[0]] != "number" and mode != "count":
        return [labels[mode], *summary_cells[1:]]
    if summary_cells:
        return [f"{labels[mode]}：{summary_cells[0]}", *summary_cells[1:]]
    return []


def _aggregate_column(
    values: list[object], kind: str, mode: Aggregation
) -> object:
    """按字段类型与汇总方式计算单列聚合值。Args: values, kind, mode。"""
    if kind != "number" and mode not in ("count", "first", "last"):
        return None
    return aggregate(values, mode)


def _display_kind(kind: str, spec: DataNodeSpec) -> str:
    """确定表格单元格格式化时使用的展示数据类型。Args: kind, spec。"""
    return "number" if spec.bucket != "none" and spec.agg == "count" else kind


def _groups(
    found: SourceData, spec: DataNodeSpec, timezone: str
) -> dict[datetime, dict[str, list[object]]]:
    """按本地时间桶对数据行进行分组。Args: found, spec, timezone。"""
    grouped: dict[datetime, dict[str, list[object]]] = {}
    for row in found.rows:
        stamp = bucket_start(row.ts.astimezone(ZoneInfo(timezone)), spec.bucket)
        if stamp not in grouped:
            grouped[stamp] = {key: [] for key in spec.keys}
        for key in spec.keys:
            grouped[stamp][key].append(row.values.get(key))
    return grouped


def bucket_start(stamp: datetime, bucket: str) -> datetime:
    """计算本地时刻所属时间桶的起始时刻。Args: stamp, bucket。"""
    if bucket == "none":
        return stamp
    stamp = stamp.replace(minute=0, second=0, microsecond=0)
    if bucket == "hour":
        return stamp
    stamp = stamp.replace(hour=0)
    return stamp.replace(day=1) if bucket == "month" else stamp


def _time_label(stamp: datetime, spec: DataNodeSpec) -> str:
    """按节点配置格式化时间列文本。Args: stamp, spec。"""
    formats = {
        "datetime": "%Y-%m-%d %H:%M",
        "date": "%Y-%m-%d",
        "time": "%H:%M",
        "month": "%Y-%m",
    }
    if spec.time_format != "auto":
        return stamp.strftime(formats[spec.time_format])
    return stamp.strftime(_AUTO_FORMATS[spec.bucket])
