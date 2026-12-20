"""文档限额、业务节点遍历、页面设置与指标依赖校验。"""

import json
from collections.abc import Iterator
from graphlib import CycleError, TopologicalSorter
from typing import Any

from pydantic import ValidationError

from platform_server.apps.dataset.services import report_formula
from platform_server.apps.report.schemas.api_source import ReportApiSource
from platform_server.apps.report.schemas.collect_source import (
    ReportCollectSource,
)
from platform_server.apps.report.schemas.document import (
    DocumentNode,
    MetricDef,
    PageSettings,
)
from platform_server.apps.report.schemas.nodes import DataNodeSpec
from platform_server.apps.report.schemas.preview import (
    TemplateIssue,
    ValidationOut,
)
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.docx_tables import table_placements

# 业务节点类型集合
BUSINESS_NODES = frozenset(("metricRef", "condText", "dsChart", "dsTable"))
MAX_DEPTH = 30  # 文档最大嵌套层级
MAX_NODES = 5000  # 文档最大节点数量
MAX_BYTES = 1_000_000  # 模板最大体积（字节）
MAX_EXPRESSION_LENGTH = 2000  # 表达式最大字符数
_PAGE_SIZES_CM: dict[str, tuple[float, float]] = {  # 预设纸张尺寸（厘米）
    "A4": (21.0, 29.7),
    "A3": (29.7, 42.0),
    "Letter": (21.59, 27.94),
    "Legal": (21.59, 35.56),
}


def walk_nodes(root: DocumentNode) -> Iterator[tuple[str, DocumentNode]]:
    """按内容路径遍历并拒绝超深、超大文档。Args: root。"""
    stack = [("", root, 0)]
    count = 0
    while stack:
        path, node, depth = stack.pop()
        count += 1
        if depth > MAX_DEPTH or count > MAX_NODES:
            raise ValueError("文档层级或节点数量超过上限")
        yield path, node
        for index in reversed(range(len(node.content))):
            child_path = (
                f"{path}.content.{index}" if path else f"content.{index}"
            )
            stack.append((child_path, node.content[index], depth + 1))


_NODE_NAMES = {  # 业务节点显示名称
    "metricRef": "数字",
    "condText": "条件文本",
    "dsChart": "图表",
    "dsTable": "表格",
}


def node_label(path: str, node: DocumentNode) -> str:
    """将内容路径转换为面向用户的节点描述。Args: path, node。"""
    parts = path.split(".")
    where = (
        f"第 {int(parts[1]) + 1} 段的"
        if len(parts) > 1 and parts[1].isdigit()
        else ""
    )
    name = _NODE_NAMES.get(node.type, f"节点 {node.type}")
    if node.type == "metricRef" and text_attr(node, "expr"):
        return f"{where}{name} {text_attr(node, 'expr')}"
    title = text_attr(node, "title")
    return f"{where}{name}「{title}」" if title else f"{where}{name}"


def text_attr(node: DocumentNode, key: str, default: str = "") -> str:
    """读取节点字符串属性，缺失时返回默认值。Args: node, key, default。"""
    value = node.attrs.get(key)
    return value if isinstance(value, str) else default


def number_attr(node: DocumentNode, key: str, default: float) -> float:
    """读取节点数值属性，缺失时返回默认值。Args: node, key, default。"""
    value = node.attrs.get(key)
    return float(value) if isinstance(value, (int, float)) else default


def metric_order(metrics: list[MetricDef]) -> tuple[str, ...]:
    """依赖先行排列，拒绝未知引用与环。Args: metrics。"""
    names = {metric.name for metric in metrics}
    if len(names) != len(metrics):
        raise ValueError("指标名称不能重复")
    graph: dict[str, frozenset[str]] = {}
    for metric in metrics:
        refs = (
            report_formula.metric_references(metric.expr or "")
            if metric.mode == "expr"
            else frozenset[str]()
        )
        if refs - names:
            raise ValueError(f"指标「{metric.name}」引用了未定义指标")
        graph[metric.name] = refs
    try:
        return tuple(TopologicalSorter(graph).static_order())
    except CycleError as error:
        raise ValueError("指标表达式存在循环引用") from error


def _page_issues(page: PageSettings) -> list[TemplateIssue]:
    """校验页面尺寸与页边距是否留出可用正文区域。Args: page。"""
    width, height = _PAGE_SIZES_CM.get(
        page.size, (page.width_cm, page.height_cm)
    )
    if page.orientation == "landscape":
        width, height = max(width, height), min(width, height)
    margins = page.margins_cm
    issues: list[TemplateIssue] = []
    if margins.left + margins.right >= width - 1.0:
        issues.append(
            TemplateIssue(
                scope="page",
                where="page_json.margins_cm",
                message="左右页边距之和过大，正文可用宽度不足 1 厘米",
            )
        )
    if margins.top + margins.bottom >= height - 1.0:
        issues.append(
            TemplateIssue(
                scope="page",
                where="page_json.margins_cm",
                message="上下页边距之和过大，正文可用高度不足 1 厘米",
            )
        )
    return issues


def validate_template(template: TemplateBody) -> ValidationOut:
    """校验模板结构、页面设置及所有指标与数据来源引用。Args: template。"""
    issues: list[TemplateIssue] = []
    try:
        if template.doc_json.type != "doc":
            raise ValueError("文档根节点必须为 doc")
        nodes = list(walk_nodes(template.doc_json))
        if (
            len(json.dumps(template.model_dump(), ensure_ascii=False).encode())
            > MAX_BYTES
        ):
            raise ValueError("模板体积超过上限")
        issues.extend(_page_issues(template.page_json))
        metric_order(template.metrics)
        api_sources = {
            f"api:{source.code}": source for source in template.api_sources
        }
        if len(api_sources) != len(template.api_sources):
            raise ValueError("API 数据来源编码不能重复")
        collect_sources = {
            f"collect:{source.code}": source
            for source in template.collect_sources
        }
        if len(collect_sources) != len(template.collect_sources):
            raise ValueError("采集数据来源编码不能重复")
        issues.extend(
            _metric_issues(template.metrics, api_sources, collect_sources)
        )
        names = {metric.name for metric in template.metrics}
        for path, node in nodes:
            issues.extend(
                _node_issues(path, node, names, api_sources, collect_sources)
            )
    except (ValueError, report_formula.FormulaError) as error:
        issues.append(
            TemplateIssue(scope="doc", where="doc_json", message=str(error))
        )
    return ValidationOut(
        is_valid=not any(issue.is_blocking for issue in issues), issues=issues
    )


def _node_issues(
    path: str,
    node: DocumentNode,
    names: set[str],
    api_sources: dict[str, ReportApiSource],
    collect_sources: dict[str, ReportCollectSource],
) -> list[TemplateIssue]:
    """校验单个文档节点的配置与引用合法性。

    Args: path, node, names, api_sources, collect_sources。
    """
    if node.type == "table":
        return _static_table_issues(path, node)
    if node.type in ("dsTable", "dsChart"):
        return _data_node_issues(path, node, api_sources, collect_sources)
    if node.type not in ("metricRef", "condText"):
        return []
    expression = text_attr(node, "expr")
    if not expression:
        return [
            TemplateIssue(
                scope="node",
                where=path,
                message="数据节点尚未配置",
                is_blocking=False,
            )
        ]
    try:
        if len(expression) > MAX_EXPRESSION_LENGTH:
            raise ValueError("表达式超过长度上限")
        if report_formula.metric_references(expression) - names:
            raise ValueError("节点引用了未定义指标")
    except (ValueError, report_formula.FormulaError) as error:
        return [TemplateIssue(scope="node", where=path, message=str(error))]
    return []


def _static_table_issues(path: str, node: DocumentNode) -> list[TemplateIssue]:
    """校验静态表格的单元格合并布局。Args: path, node。"""
    try:
        table_placements(node.content)
    except ValueError as error:
        return [TemplateIssue(scope="node", where=path, message=str(error))]
    return []


def _check_external_metric(
    metric: MetricDef,
    api_sources: dict[str, ReportApiSource],
    collect_sources: dict[str, ReportCollectSource],
) -> None:
    """校验外部 API 或采集来源指标的字段与时间设置。

    Args: metric, api_sources, collect_sources。
    """
    table = metric.table or ""
    if metric.mode == "expr":
        return
    if table.startswith("api:"):
        source = api_sources.get(table)
        if source is None:
            raise ValueError("引用了未定义的第三方 API 数据来源")
        if metric.key not in {column.key for column in source.columns}:
            raise ValueError("引用了未定义的 API 映射字段")
        if metric.offset or metric.window or metric.anchor != "period":
            raise ValueError(
                "API 报告期偏移请在数据来源中设置，不能重复设置窗口或最新值锚点"
            )
        return
    if table.startswith("collect:"):
        collect_source = collect_sources.get(table)
        if collect_source is None:
            raise ValueError("引用了未定义的采集数据来源")
        if metric.key not in {point.key for point in collect_source.points}:
            raise ValueError("引用了未定义的采集点位字段")
        if metric.offset or metric.window or metric.anchor != "period":
            raise ValueError(
                "采集来源的时间偏移与窗口请在采集数据来源中设置，不能重复设置"
            )


def _metric_issues(
    metrics: list[MetricDef],
    api_sources: dict[str, ReportApiSource],
    collect_sources: dict[str, ReportCollectSource],
) -> list[TemplateIssue]:
    """校验指标列表的窗口语法与外部来源引用。

    Args: metrics, api_sources, collect_sources。
    """
    issues: list[TemplateIssue] = []
    for index, metric in enumerate(metrics):
        try:
            if metric.window:
                report_formula.parse_window(metric.window)
            _check_external_metric(metric, api_sources, collect_sources)
        except (ValueError, report_formula.FormulaError) as error:
            issues.append(
                TemplateIssue(
                    scope="metric", where=f"metrics.{index}", message=str(error)
                )
            )
    return issues


def _data_node_issues(
    path: str,
    node: DocumentNode,
    api_sources: dict[str, ReportApiSource],
    collect_sources: dict[str, ReportCollectSource],
) -> list[TemplateIssue]:
    """校验数据表格与图表节点的配置与来源引用。

    Args: path, node, api_sources, collect_sources。
    """
    try:
        spec = DataNodeSpec.model_validate(node.attrs)
        if spec.window:
            report_formula.parse_window(spec.window)
        references = (
            [(item.table, item.key, item.offset) for item in spec.series]
            if node.type == "dsChart"
            else [(spec.table, key, 0) for key in spec.keys]
        )
        if not references or any(
            not table or not key for table, key, _ in references
        ):
            raise ValueError("请选择数据来源和字段")
        for table, key, offset in references:
            metric = MetricDef(
                name="数据内容",
                table=table,
                key=key,
                offset=spec.offset + offset,
                window=spec.window,
                anchor=spec.anchor,
            )
            _check_external_metric(metric, api_sources, collect_sources)
            if node.type == "dsChart":
                _check_chart_column(metric, api_sources)
        if node.type == "dsChart":
            _check_chart_axis(spec, api_sources, collect_sources)
    except ValidationError as error:
        field = ".".join(str(part) for part in error.errors()[0]["loc"])
        return [
            TemplateIssue(
                scope="node",
                where=f"{path}.attrs.{field}",
                message="数据配置的字段类型或范围不正确，请检查条数、精度和报告期偏移",
            )
        ]
    except (ValueError, report_formula.FormulaError) as error:
        return [TemplateIssue(scope="node", where=path, message=str(error))]
    return []


def _check_chart_column(
    metric: MetricDef, api_sources: dict[str, ReportApiSource]
) -> None:
    """校验图表选用的 API 字段为数值类型。Args: metric, api_sources。"""
    source = api_sources.get(metric.table or "")
    if source is not None and any(
        column.key == metric.key and column.data_type != "number"
        for column in source.columns
    ):
        raise ValueError("图表只能选择数字类型的数据字段")


def _check_chart_axis(
    spec: DataNodeSpec,
    api_sources: dict[str, ReportApiSource],
    collect_sources: dict[str, ReportCollectSource],
) -> None:
    """校验图表类型与横轴模式的组合约束。

    Args: spec, api_sources, collect_sources。
    """
    if spec.kind == "pie" and spec.x_axis == "time":
        raise ValueError("饼图请选择按分类字段或按数据字段展示")
    if spec.x_axis != "category":
        return
    if not spec.category_key:
        raise ValueError("请选择横轴的分类字段")
    if len({item.table for item in spec.series}) > 1:
        raise ValueError("按分类展示时所有序列必须来自同一个数据来源")
    source_key = spec.series[0].table
    api_src = api_sources.get(source_key)
    if api_src is not None and spec.category_key not in {
        column.key for column in api_src.columns
    }:
        raise ValueError("横轴分类字段不在该 API 的映射列中")
    collect_src = collect_sources.get(source_key)
    if collect_src is not None and spec.category_key not in {
        point.key for point in collect_src.points
    }:
        raise ValueError("横轴分类字段不在该采集来源的点位列中")


def data_node_spec_schema() -> dict[str, Any]:
    """返回报告业务表格与图表节点 attrs 的 JSON Schema。"""
    return DataNodeSpec.model_json_schema()
