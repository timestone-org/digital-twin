"""将算子输出负载转换为受字节上限约束的预览摘要。"""

import json
from dataclasses import asdict, dataclass
from statistics import median
from typing import Any

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    MetricsPayload,
    ModelPayload,
)

PREVIEW_ROWS = 200  # 帧摘要默认保留行数
PREVIEW_COLS = 60  # 帧摘要默认保留列数
PREVIEW_MAX_BYTES = 256 * 1024  # 单份摘要字节上限
FALLBACK_ROWS = (50, 20, 0)  # 超限时逐级收缩的行数
RUN_PREVIEW_MAX_BYTES = 8 * 1024 * 1024  # 单次运行摘要总上限
REPORT_MAX_BYTES = 64 * 1024  # 单节点报告字节上限
RUN_REPORT_MAX_BYTES = 2 * 1024 * 1024  # 单次运行报告总上限
OVERSIZE_NOTE = "这一步的结果太大，摘要只留下了类型"  # 超限兜底说明

KIND_FRAME = "frame"  # 数据帧摘要类型标识
KIND_MODEL = "model"  # 模型摘要类型标识
KIND_METRICS = "metrics"  # 评估指标摘要类型标识


@dataclass(frozen=True)
class PreparedPreview:
    """表示已压缩并完成体积测量的结果摘要。"""

    content: dict[str, Any]
    size_bytes: int
    is_truncated: bool


def prepare_preview(summary: dict[str, Any]) -> PreparedPreview:
    """压缩并测量一份摘要。Args: summary。"""
    content, is_truncated = fit_budget(summary)
    return PreparedPreview(content, size_of(content), is_truncated)


def summarize(payload: object) -> dict[str, Any]:
    """按算子输出类型生成带类型标识的预览摘要。Args: payload。"""
    if isinstance(payload, Frame):
        return _frame_preview(payload, PREVIEW_ROWS)
    if isinstance(payload, ModelPayload):
        return _model_preview(payload)
    if isinstance(payload, MetricsPayload):
        return _metrics_preview(payload)
    return {"kind": "unknown", "note": "这一步的结果没有可展示的摘要"}


def fit_budget(preview: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """将摘要压缩到字节上限并返回是否发生截断。Args: preview。"""
    if size_of(preview) <= PREVIEW_MAX_BYTES:
        return preview, any(
            bool(preview.get(key))
            for key in ("rows_truncated", "cols_truncated", "pairs_truncated")
        )
    if preview.get("kind") == KIND_FRAME:
        for rows in FALLBACK_ROWS:
            trimmed = _trim_rows(preview, rows)
            if size_of(trimmed) <= PREVIEW_MAX_BYTES:
                return trimmed, True
    return _last_resort(preview), True


def _last_resort(preview: dict[str, Any]) -> dict[str, Any]:
    """移除非核心大字段，仍超限时退化为仅保留类型与说明。Args: preview。"""
    stripped = _stripped(preview)
    if size_of(stripped) <= PREVIEW_MAX_BYTES:
        return stripped
    fallback = {
        "kind": preview.get("kind", "unknown"),
        "note": OVERSIZE_NOTE,
    }
    if preview.get("kind") == KIND_FRAME:
        fallback["data_period"] = preview.get("data_period")
    return fallback


def _frame_preview(frame: Frame, rows: int) -> dict[str, Any]:
    """生成包含形状、列统计与前若干行的数据帧摘要。Args: frame, rows。"""
    columns = frame.columns[:PREVIEW_COLS]
    head = [list(row[:PREVIEW_COLS]) for row in frame.rows[:rows]]
    index = None if frame.index is None else list(frame.index[:rows])
    return {
        "kind": KIND_FRAME,
        "shape": {"rows": frame.row_count, "cols": len(frame.columns)},
        "columns": [_column_stat(frame, column.key) for column in columns],
        "index_name": frame.index_name,
        "data_period": (
            None
            if frame.index is None or frame.provenance.data_period is None
            else asdict(frame.provenance.data_period)
        ),
        "index_head": index,
        "head": head,
        "rows_truncated": frame.row_count > rows,
        "cols_truncated": len(frame.columns) > PREVIEW_COLS,
        "provenance": _provenance(frame),
    }


def _column_stat(frame: Frame, key: str) -> dict[str, Any]:
    """汇总单列的缺失率、唯一值、类型转换失败数及数值统计。Args: frame, key。"""
    column = frame.column_of(key)
    values = frame.values_of(key)
    present = [value for value in values if value is not None]
    stat: dict[str, Any] = {
        "key": column.key,
        "name": column.name,
        "dtype": column.dtype,
        "role": column.role,
        "unit": column.unit,
        "null_ratio": _ratio(len(values) - len(present), len(values)),
        "n_unique": len({str(value) for value in present}),
        "coerce_failed": column.coerce_failed,
    }
    numbers = [float(value) for value in present if _is_number(value)]
    stat.update(_number_stat(numbers))
    return stat


def _number_stat(numbers: list[float]) -> dict[str, float | None]:
    """计算数值列的最小值、最大值、均值与中位数。Args: numbers。"""
    if not numbers:
        return {"min": None, "max": None, "mean": None, "p50": None}
    ordered = sorted(numbers)
    return {
        "min": ordered[0],
        "max": ordered[-1],
        "mean": sum(ordered) / len(ordered),
        "p50": median(ordered),
    }


def _model_preview(payload: ModelPayload) -> dict[str, Any]:
    """生成模型产物的预览摘要。Args: payload。"""
    return {
        "kind": KIND_MODEL,
        "algo": payload.algo,
        "task": payload.task,
        "hyper_params": dict(payload.hyper_params),
        "feature_keys": list(payload.feature_keys),
        "target_key": payload.target_key,
        "serving_channel": payload.serving_channel,
        "fitted": payload.fitted,
    }


def _metrics_preview(payload: MetricsPayload) -> dict[str, Any]:
    """生成评估指标及可视化明细的预览摘要。Args: payload。"""
    return {
        "kind": KIND_METRICS,
        "task": payload.task,
        "metrics": dict(payload.metrics),
        "pairs": [list(pair) for pair in payload.pairs],
        "pairs_truncated": payload.is_truncated,
        "residual_bins": [list(item) for item in payload.residual_bins],
        "labels": list(payload.labels),
        "positive_label_text": payload.positive_label_text,
        "matrix": [list(row) for row in payload.matrix],
        **(
            {"evaluation_sample_key": payload.evaluation_sample_key}
            if payload.evaluation_sample_key is not None
            else {}
        ),
        **(
            {"evaluation_sample_rows": payload.evaluation_sample_rows}
            if payload.evaluation_sample_rows is not None
            else {}
        ),
    }


def _provenance(frame: Frame) -> dict[str, Any]:
    """提取数据帧的来源台账与时间范围信息。Args: frame。"""
    source = frame.provenance
    provenance = {
        "table_codes": list(source.table_codes),
        "since": None if source.since is None else source.since.isoformat(),
        "until": None if source.until is None else source.until.isoformat(),
        "is_truncated": source.is_truncated,
    }
    if source.observed_until is not None:
        provenance["observed_until"] = source.observed_until.isoformat()
    return provenance


def _trim_rows(preview: dict[str, Any], rows: int) -> dict[str, Any]:
    """裁剪数据帧摘要的示例行与索引至指定行数。Args: preview, rows。"""
    trimmed = dict(preview)
    trimmed["head"] = preview["head"][:rows]
    index = preview.get("index_head")
    trimmed["index_head"] = None if index is None else index[:rows]
    trimmed["rows_truncated"] = True
    return trimmed


def _stripped(preview: dict[str, Any]) -> dict[str, Any]:
    """移除大体积明细字段并保留截断标记。Args: preview。"""
    kept = {
        key: value
        for key, value in preview.items()
        if key not in {"head", "index_head", "pairs", "fitted"}
    }
    if "head" in preview or "index_head" in preview:
        kept["rows_truncated"] = True
    if "pairs" in preview:
        kept["pairs_truncated"] = True
    return kept


def size_of(preview: dict[str, Any]) -> int:
    """计算预览摘要序列化后的字节大小。Args: preview。"""
    return len(json.dumps(preview, ensure_ascii=False).encode())


def _ratio(part: int, whole: int) -> float:
    """计算部分占总体的比例，总体为零时返回零。Args: part, whole。"""
    return 0.0 if whole == 0 else part / whole


def _is_number(value: CellValue) -> bool:
    """判断单元格取值是否为非布尔数值。Args: value。"""
    return isinstance(value, (int, float)) and not isinstance(value, bool)
