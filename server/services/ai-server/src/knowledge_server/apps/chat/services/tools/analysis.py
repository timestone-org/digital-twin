"""提供服务端确定性数据分析与工业单位换算工具。"""

import math
import statistics
from collections.abc import Callable
from typing import Any, cast

from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

COMPUTE = "analysis.compute"  # 确定性数据分析工具名
MAX_SERIES = 12  # 单次分析允许的最大序列数
MAX_POINTS = 2_000  # 单条序列允许的最大数据点数
MAX_CONVERT_ITEMS = 50  # 单次单位换算允许的最大数值数
MIN_STDEV_SAMPLES = 2  # 计算样本标准差所需的最小样本数
MIN_CORR_SAMPLES = 2  # 计算相关系数所需的最小有效配对数
MIN_ZSCORE_SAMPLES = 3  # Z-Score 异常检测所需的最小样本数
MIN_IQR_SAMPLES = 4  # 四分位距异常检测所需的最小样本数

# 线性物理量单位换算表，映射为所属物理量组与基准单位系数
_LINEAR_UNITS: dict[str, tuple[str, float]] = {
    "wh": ("energy", 0.001),
    "kwh": ("energy", 1.0),
    "mwh": ("energy", 1_000.0),
    "万kwh": ("energy", 10_000.0),
    "gj": ("energy", 277.7777777778),
    "w": ("power", 0.001),
    "kw": ("power", 1.0),
    "mw": ("power", 1_000.0),
    "pa": ("pressure", 1.0),
    "kpa": ("pressure", 1_000.0),
    "mpa": ("pressure", 1_000_000.0),
    "bar": ("pressure", 100_000.0),
    "m3/h": ("flow", 1.0),
    "l/s": ("flow", 3.6),
    "l/min": ("flow", 0.06),
}

_TEMP_UNITS = {"c", "℃", "°c", "k", "f", "℉", "°f"}  # 支持的温度单位标识集合

_NUMBER_OR_NULL: dict[str, Any] = {  # 可空数值元素的 JSON Schema 片段
    "anyOf": [{"type": "number"}, {"type": "null"}]
}

_SERIES_ITEM_SCHEMA: dict[str, Any] = {  # 单条待分析序列的 JSON Schema 片段
    "type": "object",
    "properties": {
        "name": string_schema("序列名称，如 1#冷机电功率"),
        "values": {
            "type": "array",
            "description": "数值数组；缺失时刻传 null，绝不填 0 冒充",
            "items": _NUMBER_OR_NULL,
        },
        "labels": {
            "type": "array",
            "description": "可选时间戳或类目标签，与 values 一一对应",
            "items": {"type": "string"},
        },
    },
    "required": ["name", "values"],
    "additionalProperties": False,
}

ANALYSIS_SPECS: tuple[ToolSpec, ...] = (  # 数据分析工具规格集合
    ToolSpec(
        name=COMPUTE,
        description=(
            "对真实查到的数值序列执行确定性统计计算（汇总、加权比值/COP与超额能耗、"
            "同环比、多序列对比与低负荷重叠、相关性、异常检测、单位换算）；"
            "严禁心算、编造或循环重复数值凑长度（若尚未取得真实数值，"
            "报告统计类先调 kb.list_bases 与 kb.search，"
            "现场仪表趋势再调 collect.query_history）。"
            "weighted_ratio 必须传顶层 numerator 与 denominator 等长数组"
            "（严禁传 series），缺失处两侧同步留 null；"
            "unit_convert 的 values 传原始未换算数字"
            "（如 18.5 万kWh 传 [18.5] 配 from_unit='万kWh'），勿先手动乘倍率；"
            "summary/anomaly_detect 仅传真实查到的各期明细勿传单个均值；"
            "不同算子分开调用；未限高低阈值时勿传 0；报 invalid_arguments "
            "必须修正参数重调直至成功；若用户同时要求画折线/柱状/饼图，"
            "算完后必须继续调 chart.render 不可跳过；"
            "仅对 kb.search 结果贴 ①②，未查知识库时正文严禁写 ①②。"
        ),
        parameters=object_schema(
            {
                "operation": {
                    "type": "string",
                    "enum": [
                        "summary",
                        "weighted_ratio",
                        "period_change",
                        "compare_series",
                        "correlation",
                        "anomaly_detect",
                        "unit_convert",
                    ],
                    "description": (
                        "算子：summary=统计汇总；weighted_ratio=加权比值与超额核算；"
                        "period_change=同环比；compare_series=多序列对比与重叠时段；"
                        "correlation=Pearson相关；anomaly_detect=异常检测；"
                        "unit_convert=工业单位换算。"
                    ),
                },
                "series": {
                    "type": "array",
                    "description": (
                        "待计算序列列表（summary/compare_series/correlation/"
                        "anomaly_detect 使用）"
                    ),
                    "items": _SERIES_ITEM_SCHEMA,
                },
                "labels": {
                    "type": "array",
                    "description": "共享时间戳或类目标签数组（可选）",
                    "items": {"type": "string"},
                },
                "numerator": {
                    "type": "array",
                    "description": "weighted_ratio 分子序列（如制冷量/产出）",
                    "items": _NUMBER_OR_NULL,
                },
                "denominator": {
                    "type": "array",
                    "description": "weighted_ratio 分母序列（如电耗/投入）",
                    "items": _NUMBER_OR_NULL,
                },
                "scale_hours": {
                    "type": "number",
                    "description": (
                        "weighted_ratio 可选时长倍率（如日均功率转电量传 24），"
                        "缺省 1"
                    ),
                },
                "target_ratio": {
                    "type": "number",
                    "description": (
                        "weighted_ratio 可选目标比值（如标准 COP 5.2）"
                    ),
                },
                "current": {
                    "type": "number",
                    "description": "period_change 本期值",
                },
                "baseline": {
                    "type": "number",
                    "description": "period_change 基期值",
                },
                "low_threshold": {
                    "type": "number",
                    "description": "compare_series/anomaly_detect 低阈值",
                },
                "high_threshold": {
                    "type": "number",
                    "description": "compare_series/anomaly_detect 高阈值",
                },
                "method": {
                    "type": "string",
                    "enum": ["zscore", "iqr", "threshold"],
                    "description": "anomaly_detect 检测方法，缺省 zscore",
                },
                "z_threshold": {
                    "type": "number",
                    "description": "zscore 异常判定倍数，缺省 2.5",
                },
                "values": {
                    "type": "array",
                    "description": "unit_convert 待换算数值数组",
                    "items": _NUMBER_OR_NULL,
                },
                "from_unit": string_schema("unit_convert 原单位，如 万kWh"),
                "to_unit": string_schema("unit_convert 目标单位，如 kWh"),
            },
            ["operation"],
        ),
        runs_on="server",
    ),
)


class AnalysisTools:
    """提供服务端确定性数据分析工具的注册与执行入口。"""

    name = "analysis"  # 数据分析工具提供方标识

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回本工具提供方声明的全部工具规格。"""
        return ANALYSIS_SPECS

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """执行指定数据分析工具并返回结构化计算结果。

        Args: name, arguments。
        """
        if name != COMPUTE:
            raise UnknownTool(f"没有这个工具：{name}")
        return _dispatch(arguments)


def _dispatch(arguments: dict[str, Any]) -> dict[str, Any]:
    """按算子名称分派并执行对应数据分析计算。

    Args: arguments。
    """
    operation = arguments.get("operation")
    handlers: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
        "summary": _op_summary,
        "weighted_ratio": _op_weighted_ratio,
        "period_change": _op_period_change,
        "compare_series": _op_compare_series,
        "correlation": _op_correlation,
        "anomaly_detect": _op_anomaly_detect,
        "unit_convert": _op_unit_convert,
    }
    handler = handlers.get(operation) if isinstance(operation, str) else None
    if handler is None:
        raise UnknownTool(f"不支持的运算类型：{operation}")
    return handler(arguments)


def _round(value: float, digits: int = 4) -> float:
    """按指定小数位对浮点数进行四舍五入。

    Args: value, digits。
    """
    return round(value, digits)


def _as_float(raw: object, field_name: str) -> float:
    """校验输入为有限数值并转换为浮点数。

    Args: raw, field_name。
    """
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise UnknownTool(f"{field_name} 必须是有效数字")
    number = float(raw)
    if not math.isfinite(number):
        raise UnknownTool(f"{field_name} 不能是 NaN 或无穷大")
    return number


def _as_optional_float(raw: object, field_name: str) -> float | None:
    """校验可选输入为空或有限浮点数。

    Args: raw, field_name。
    """
    if raw is None:
        return None
    return _as_float(raw, field_name)


def _parse_values(raw: object, field_name: str) -> list[float | None]:
    """校验并解析包含缺失值的非空数值序列。

    Args: raw, field_name。
    """
    if not isinstance(raw, list) or not raw:
        raise UnknownTool(f"{field_name} 必须是非空数组")
    items = cast("list[object]", raw)
    if len(items) > MAX_POINTS:
        raise UnknownTool(f"{field_name} 超过单次最大点数 {MAX_POINTS}")
    return [
        None if item is None else _as_float(item, f"{field_name}[{index}]")
        for index, item in enumerate(items)
    ]


def _parse_labels(raw: object, count: int) -> list[str]:
    """解析或生成与数据序列等长的标签列表。

    Args: raw, count。
    """
    if raw is None:
        return [str(index) for index in range(count)]
    if not isinstance(raw, list):
        raise UnknownTool("labels 必须是字符串数组")
    items = cast("list[object]", raw)
    return [
        str(items[index]) if index < len(items) else str(index)
        for index in range(count)
    ]


def _parse_series_list(
    arguments: dict[str, Any], *, min_count: int = 1
) -> list[tuple[str, list[float | None], list[str]]]:
    """校验并提取多条带名称、数值与标签的待分析序列。

    Args: arguments, min_count。
    """
    raw_series: object = arguments.get("series")
    if not isinstance(raw_series, list):
        raise UnknownTool(f"series 至少需要 {min_count} 条序列")
    rows = cast("list[object]", raw_series)
    if len(rows) < min_count:
        raise UnknownTool(f"series 至少需要 {min_count} 条序列")
    if len(rows) > MAX_SERIES:
        raise UnknownTool(f"series 最多支持 {MAX_SERIES} 条序列")
    shared_labels: object = arguments.get("labels")
    parsed: list[tuple[str, list[float | None], list[str]]] = []
    for index, raw_item in enumerate(rows):
        if not isinstance(raw_item, dict):
            raise UnknownTool(f"series[{index}] 必须是对象")
        item = cast("dict[str, object]", raw_item)
        name_raw = item.get("name")
        if not isinstance(name_raw, str) or not name_raw.strip():
            raise UnknownTool(f"series[{index}].name 不能为空")
        values = _parse_values(item.get("values"), f"series[{index}].values")
        labels_raw = (
            item.get("labels")
            if item.get("labels") is not None
            else shared_labels
        )
        labels = _parse_labels(labels_raw, len(values))
        parsed.append((name_raw.strip(), values, labels))
    return parsed


def _summarize_one(
    name: str, values: list[float | None], labels: list[str]
) -> dict[str, Any]:
    """计算单条数值序列的汇总统计与缺失计数。

    Args: name, values, labels。
    """
    valid_pairs = [
        (label, value)
        for label, value in zip(labels, values, strict=True)
        if value is not None
    ]
    missing_count = len(values) - len(valid_pairs)
    if not valid_pairs:
        return {
            "name": name,
            "total_count": len(values),
            "valid_count": 0,
            "missing_count": missing_count,
            "zero_count": 0,
            "sum": None,
            "avg": None,
            "nonzero_avg": None,
            "median": None,
            "std": None,
            "min": None,
            "min_label": None,
            "max": None,
            "max_label": None,
        }
    numbers = [value for _, value in valid_pairs]
    nonzero = [value for value in numbers if value != 0.0]
    min_label, min_value = min(valid_pairs, key=lambda pair: pair[1])
    max_label, max_value = max(valid_pairs, key=lambda pair: pair[1])
    return {
        "name": name,
        "total_count": len(values),
        "valid_count": len(numbers),
        "missing_count": missing_count,
        "zero_count": len(numbers) - len(nonzero),
        "sum": _round(sum(numbers)),
        "avg": _round(statistics.mean(numbers)),
        "nonzero_avg": (_round(statistics.mean(nonzero)) if nonzero else None),
        "median": _round(statistics.median(numbers)),
        "std": (
            _round(statistics.stdev(numbers))
            if len(numbers) >= MIN_STDEV_SAMPLES
            else 0.0
        ),
        "min": _round(min_value),
        "min_label": min_label,
        "max": _round(max_value),
        "max_label": max_label,
    }


def _op_summary(arguments: dict[str, Any]) -> dict[str, Any]:
    """执行多条数值序列的汇总统计运算。

    Args: arguments。
    """
    parsed = _parse_series_list(arguments, min_count=1)
    return {
        "operation": "summary",
        "results": [
            _summarize_one(name, values, labels)
            for name, values, labels in parsed
        ],
    }


def _op_weighted_ratio(arguments: dict[str, Any]) -> dict[str, Any]:
    """计算配对序列的加权比值与目标超额消耗。

    Args: arguments。
    """
    if (
        arguments.get("numerator") is None
        and arguments.get("series") is not None
    ):
        raise UnknownTool(
            "weighted_ratio 必须传顶层 numerator 与 denominator 数组，"
            "不要传 series"
        )
    numerator = _parse_values(arguments.get("numerator"), "numerator")
    denominator = _parse_values(arguments.get("denominator"), "denominator")
    if len(numerator) != len(denominator):
        raise UnknownTool(
            "numerator 与 denominator 长度必须一致；"
            "缺失项请两侧同步传 null 或同步剔除该配对后重试"
        )
    scale = _as_optional_float(arguments.get("scale_hours"), "scale_hours")
    factor = 1.0 if scale is None else scale
    if factor <= 0:
        raise UnknownTool("scale_hours 必须大于 0")
    target = _as_optional_float(arguments.get("target_ratio"), "target_ratio")
    if target is not None and target <= 0:
        raise UnknownTool("target_ratio 必须大于 0")

    valid_pairs = [
        (top, bottom)
        for top, bottom in zip(numerator, denominator, strict=True)
        if top is not None and bottom is not None and top > 0 and bottom > 0
    ]
    skipped = len(numerator) - len(valid_pairs)
    if not valid_pairs:
        return {
            "operation": "weighted_ratio",
            "valid_pairs": 0,
            "skipped_pairs": skipped,
            "weighted_ratio": None,
            "note": "没有同时大于 0 的有效配对数据（已剔除缺失或零值记录）。",
        }
    total_numerator = sum(top for top, _ in valid_pairs) * factor
    total_denominator = sum(bottom for _, bottom in valid_pairs) * factor
    ratio = total_numerator / total_denominator
    result: dict[str, Any] = {
        "operation": "weighted_ratio",
        "valid_pairs": len(valid_pairs),
        "skipped_pairs": skipped,
        "scale_hours": factor,
        "total_numerator": _round(total_numerator, 2),
        "total_denominator": _round(total_denominator, 2),
        "weighted_ratio": _round(ratio, 4),
    }
    if target is not None:
        expected_denominator = total_numerator / target
        excess = total_denominator - expected_denominator
        result["target_ratio"] = target
        result["target_denominator"] = _round(expected_denominator, 2)
        result["excess_denominator"] = _round(excess, 2)
        result["excess_pct"] = _round(
            (excess / expected_denominator) * 100.0, 2
        )
    return result


def _op_period_change(arguments: dict[str, Any]) -> dict[str, Any]:
    """计算本期与基期数值的变化量与变化百分比。

    Args: arguments。
    """
    current = _as_float(arguments.get("current"), "current")
    baseline = _as_float(arguments.get("baseline"), "baseline")
    delta = current - baseline
    change_pct = (
        None if baseline == 0.0 else _round((delta / abs(baseline)) * 100.0, 2)
    )
    return {
        "operation": "period_change",
        "current": _round(current),
        "baseline": _round(baseline),
        "delta": _round(delta),
        "change_pct": change_pct,
    }


def _op_compare_series(arguments: dict[str, Any]) -> dict[str, Any]:
    """对比多条序列的汇总指标并统计共同越限时段。

    Args: arguments。
    """
    parsed = _parse_series_list(arguments, min_count=2)
    low_limit = _as_optional_float(
        arguments.get("low_threshold"), "low_threshold"
    )
    high_limit = _as_optional_float(
        arguments.get("high_threshold"), "high_threshold"
    )
    summaries = [
        _summarize_one(name, values, labels) for name, values, labels in parsed
    ]
    min_len = min(len(values) for _, values, _ in parsed)
    labels = parsed[0][2][:min_len]
    all_below: list[str] = []
    all_above: list[str] = []
    for index in range(min_len):
        row = [values[index] for _, values, _ in parsed]
        if any(value is None for value in row):
            continue
        concrete = [value for value in row if value is not None]
        if low_limit is not None and all(
            0 < value < low_limit for value in concrete
        ):
            all_below.append(labels[index])
        if high_limit is not None and all(
            value > high_limit for value in concrete
        ):
            all_above.append(labels[index])

    output: dict[str, Any] = {
        "operation": "compare_series",
        "summaries": summaries,
    }
    if low_limit is not None:
        output["low_threshold"] = low_limit
        output["all_below_threshold_count"] = len(all_below)
        output["all_below_threshold_labels"] = all_below[:50]
    if high_limit is not None:
        output["high_threshold"] = high_limit
        output["all_above_threshold_count"] = len(all_above)
        output["all_above_threshold_labels"] = all_above[:50]
    return output


def _op_correlation(arguments: dict[str, Any]) -> dict[str, Any]:
    """计算两条等长序列的皮尔逊相关系数。

    Args: arguments。
    """
    parsed = _parse_series_list(arguments, min_count=2)
    left_name, left_vals, _ = parsed[0]
    right_name, right_vals, _ = parsed[1]
    if len(left_vals) != len(right_vals):
        raise UnknownTool("correlation 的两条序列长度必须一致")
    pairs = [
        (left, right)
        for left, right in zip(left_vals, right_vals, strict=True)
        if left is not None and right is not None
    ]
    if len(pairs) < MIN_CORR_SAMPLES:
        return {
            "operation": "correlation",
            "left": left_name,
            "right": right_name,
            "valid_pairs": len(pairs),
            "pearson_r": None,
            "note": "有效配对样本少于 2 个，无法计算相关系数。",
        }
    xs = [pair[0] for pair in pairs]
    ys = [pair[1] for pair in pairs]
    mean_x = statistics.mean(xs)
    mean_y = statistics.mean(ys)
    var_x = sum((value - mean_x) ** 2 for value in xs)
    var_y = sum((value - mean_y) ** 2 for value in ys)
    if var_x == 0.0 or var_y == 0.0:
        return {
            "operation": "correlation",
            "left": left_name,
            "right": right_name,
            "valid_pairs": len(pairs),
            "pearson_r": None,
            "note": "至少一条序列方差为 0，相关系数未定义。",
        }
    cov = sum(
        (x_val - mean_x) * (y_val - mean_y)
        for x_val, y_val in zip(xs, ys, strict=True)
    )
    corr = cov / math.sqrt(var_x * var_y)
    return {
        "operation": "correlation",
        "left": left_name,
        "right": right_name,
        "valid_pairs": len(pairs),
        "pearson_r": _round(corr, 4),
    }


def _anomaly_bounds(
    method: str,
    nums: list[float],
    arguments: dict[str, Any],
) -> tuple[float | None, float | None]:
    """按指定检测方法计算异常判定的上下边界。

    Args: method, nums, arguments。
    """
    if method == "threshold":
        low = _as_optional_float(
            arguments.get("low_threshold"), "low_threshold"
        )
        high = _as_optional_float(
            arguments.get("high_threshold"), "high_threshold"
        )
        if low is None and high is None:
            raise UnknownTool(
                "threshold 模式至少需要 low_threshold 或 high_threshold"
            )
        return low, high
    if method == "iqr":
        if len(nums) < MIN_IQR_SAMPLES:
            return None, None
        q1, _, q3 = statistics.quantiles(nums, n=4)
        iqr = q3 - q1
        return q1 - 1.5 * iqr, q3 + 1.5 * iqr
    if len(nums) < MIN_ZSCORE_SAMPLES:
        return None, None
    mean_val = statistics.mean(nums)
    std_val = statistics.stdev(nums)
    if std_val == 0.0:
        return None, None
    z_raw = _as_optional_float(arguments.get("z_threshold"), "z_threshold")
    z_limit = 2.5 if z_raw is None else z_raw
    if z_limit <= 0:
        raise UnknownTool("z_threshold 必须大于 0")
    return mean_val - z_limit * std_val, mean_val + z_limit * std_val


def _op_anomaly_detect(arguments: dict[str, Any]) -> dict[str, Any]:
    """按阈值、四分位距或标准分识别序列异常点与缺失标签。

    Args: arguments。
    """
    parsed = _parse_series_list(arguments, min_count=1)
    name, values, labels = parsed[0]
    method_raw = arguments.get("method")
    method = method_raw if isinstance(method_raw, str) else "zscore"
    if method not in {"zscore", "iqr", "threshold"}:
        raise UnknownTool(f"不支持的异常检测方法：{method}")
    missing = [
        label
        for label, value in zip(labels, values, strict=True)
        if value is None
    ]
    valid = [
        (label, value)
        for label, value in zip(labels, values, strict=True)
        if value is not None
    ]
    low, high = _anomaly_bounds(
        method, [value for _, value in valid], arguments
    )
    anomalies: list[dict[str, Any]] = []
    for label, value in valid:
        if low is not None and value < low:
            anomalies.append(
                {"label": label, "value": _round(value), "kind": "below_low"}
            )
        elif high is not None and value > high:
            anomalies.append(
                {"label": label, "value": _round(value), "kind": "above_high"}
            )
    return {
        "operation": "anomaly_detect",
        "name": name,
        "method": method,
        "valid_count": len(valid),
        "missing_count": len(missing),
        "missing_labels": missing[:30],
        "low_bound": None if low is None else _round(low, 4),
        "high_bound": None if high is None else _round(high, 4),
        "anomaly_count": len(anomalies),
        "anomalies": anomalies[:50],
    }


def _convert_temp(value: float, src: str, dst: str) -> float:
    """在摄氏度、开尔文与华氏度之间执行温度换算。

    Args: value, src, dst。
    """
    celsius = (
        value
        if src in {"c", "℃", "°c"}
        else value - 273.15 if src == "k" else (value - 32.0) * 5.0 / 9.0
    )
    if dst in {"c", "℃", "°c"}:
        return celsius
    if dst == "k":
        return celsius + 273.15
    return celsius * 9.0 / 5.0 + 32.0


def _op_unit_convert(arguments: dict[str, Any]) -> dict[str, Any]:
    """执行同物理量工业单位之间的数值批量换算。

    Args: arguments。
    """
    raw_from = arguments.get("from_unit")
    raw_to = arguments.get("to_unit")
    if not isinstance(raw_from, str) or not isinstance(raw_to, str):
        raise UnknownTool("unit_convert 需要 from_unit 与 to_unit")
    values = _parse_values(arguments.get("values"), "values")
    if len(values) > MAX_CONVERT_ITEMS:
        raise UnknownTool(f"单次最多换算 {MAX_CONVERT_ITEMS} 个数值")
    src = raw_from.strip().lower().replace(" ", "")
    dst = raw_to.strip().lower().replace(" ", "")
    if src in _TEMP_UNITS and dst in _TEMP_UNITS:
        converted = [
            (
                None
                if value is None
                else _round(_convert_temp(value, src, dst), 4)
            )
            for value in values
        ]
        return {
            "operation": "unit_convert",
            "from_unit": raw_from.strip(),
            "to_unit": raw_to.strip(),
            "values": converted,
        }
    src_info = _LINEAR_UNITS.get(src)
    dst_info = _LINEAR_UNITS.get(dst)
    if src_info is None or dst_info is None or src_info[0] != dst_info[0]:
        raise UnknownTool(f"不支持从「{raw_from}」换算到「{raw_to}」")
    factor = src_info[1] / dst_info[1]
    converted = [
        None if value is None else _round(value * factor, 4) for value in values
    ]
    return {
        "operation": "unit_convert",
        "from_unit": raw_from.strip(),
        "to_unit": raw_to.strip(),
        "values": converted,
    }
