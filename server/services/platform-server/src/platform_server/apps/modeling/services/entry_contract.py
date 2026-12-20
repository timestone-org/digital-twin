"""定义并提取模型推理入口的列契约、统计元信息与实跑样本。"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast

from platform_server.apps.modeling.operators import DTYPE_NUMBER, registry
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_STRING,
)
from platform_server.apps.modeling.operators.hvac_source import (
    EVENT_FILTER,
    HVAC_CONTRACT,
    HVAC_SOURCES,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.graph_walk import prediction_path
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_list,
    as_text,
)


@dataclass(frozen=True)
class NodeRecord:
    """保存节点运行结果摘要、拟合参数、端口列信息与模型产物元信息。"""

    preview: dict[str, Any]
    fitted: dict[str, Any] | None
    io: dict[str, Any]
    artifact: dict[str, Any] | None = None


@dataclass(frozen=True)
class EntryColumn:
    """描述推理入口列的字段信息、统计量与样例值。"""

    key: str
    dtype: str
    label: str
    unit: str
    mean: float
    stats: dict[str, float]
    sample: float | str | bool | None = None


def record_of(records: dict[str, NodeRecord], node_id: str) -> NodeRecord:
    """获取指定节点的记录，缺失时返回空记录。Args: records, node_id。"""
    return records.get(node_id) or NodeRecord(preview={}, fitted=None, io={})


def serving_input_scope(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    model_id: str,
    columns: tuple[EntryColumn, ...],
) -> dict[str, Any]:
    """冻结入口列与单源空调训练身份。

    Args: graph, records, model_id, columns。
    """
    scope: dict[str, Any] = {
        "entry_columns": [
            {"key": item.key, "dtype": item.dtype} for item in columns
        ]
    }
    ancestors = prediction_path(graph, model_id)
    roots = [
        node
        for node in graph.nodes
        if node.id in ancestors and not registry.get(node.operator).INPUTS
    ]
    if len(roots) == 1 and roots[0].operator in HVAC_SOURCES:
        filters = [
            node
            for node in graph.nodes
            if node.id in ancestors and node.operator == EVENT_FILTER
        ]
        if len(filters) > 1:
            return scope
        origin = filters[0] if filters else roots[0]
        source = as_dict(record_of(records, origin.id).fitted)
        if source:
            scope[HVAC_CONTRACT] = source
    return scope


def frame_columns_of(
    record: NodeRecord, side: str, port: str
) -> list[str] | None:
    """读取节点指定侧端口上记录的列名列表。Args: record, side, port。"""
    found = as_dict(record.io.get(side)).get(port)
    if not isinstance(found, list):
        return None
    return [as_text(item) for item in cast("list[object]", found)]


def without_target(
    keys: list[str] | None, target_key: str | None
) -> list[str] | None:
    """从列名列表中排除目标列。Args: keys, target_key。"""
    if keys is None:
        return None
    return [key for key in keys if key != target_key]


def entry_of(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    served: list[str],
    target_key: str | None,
) -> tuple[EntryColumn, ...] | None:
    """提取推理入口必需的输入列契约。

    Args: graph, records, served, target_key。
    """
    if not served:
        return ()
    first = served[0]
    seen = without_target(
        frame_columns_of(
            record_of(records, first), "inputs", _input_port_of(graph, first)
        ),
        target_key,
    )
    if seen is None:
        return None
    meta = entry_meta(graph, records, first)
    samples = _entry_samples(graph, records, first)
    return tuple(_entry_column(key, meta, samples.get(key)) for key in seen)


def entry_meta(
    graph: PipelineGraph, records: dict[str, NodeRecord], first: str
) -> dict[str, dict[str, Any]]:
    """获取推理入口列的统计元信息。Args: graph, records, first。"""
    upstream = upstream_of(graph, first, _input_port_of(graph, first))
    if upstream is None:
        return {}
    node_id, port = upstream
    record = record_of(records, node_id)
    stats = as_list(as_dict(record.preview.get(port)).get("columns"))
    if not stats:
        meta = as_dict(as_dict(record.io.get("output_meta")).get(port))
        stats = as_list(meta.get("columns"))
    return {as_text(as_dict(item).get("key")): as_dict(item) for item in stats}


def entry_data_period(
    graph: PipelineGraph, records: dict[str, NodeRecord], served: list[str]
) -> dict[str, Any] | None:
    """读取实际推理入口上游冻结的数据周期。Args: graph, records, served。"""
    if not served:
        return None
    upstream = upstream_of(graph, served[0], _input_port_of(graph, served[0]))
    if upstream is None:
        return None
    node_id, port = upstream
    preview = as_dict(record_of(records, node_id).preview.get(port))
    return as_dict(preview.get("data_period")) or None


def smoke_moment(
    graph: PipelineGraph, records: dict[str, NodeRecord], served: list[str]
) -> datetime | None:
    """获取发布前实跑使用的参考时刻。Args: graph, records, served。"""
    if not served:
        return None
    upstream = upstream_of(graph, served[0], _input_port_of(graph, served[0]))
    if upstream is None:
        return None
    node_id, port = upstream
    record = record_of(records, node_id)
    preview = as_dict(record.preview.get(port))
    head = as_list(preview.get("index_head"))
    if head and isinstance(head[0], (int | float)):
        return datetime.fromtimestamp(float(head[0]) / 1000, UTC)
    since = _parsed_moment(
        as_text(as_dict(preview.get("provenance")).get("since"))
    )
    if since is not None:
        return since
    return _moment_from_meta(
        as_dict(as_dict(record.io.get("output_meta")).get(port))
    )


def _moment_from_meta(meta: dict[str, Any]) -> datetime | None:
    """从不计入摘要预算的 io 元信息兜底恢复发布实跑时刻。Args: meta。"""
    first_index = meta.get("first_index")
    if isinstance(first_index, (int | float)) and not isinstance(
        first_index, bool
    ):
        return datetime.fromtimestamp(float(first_index) / 1000, UTC)
    return _parsed_moment(as_text(meta.get("since")))


def upstream_of(
    graph: PipelineGraph, node_id: str, port: str
) -> tuple[str, str] | None:
    """查找指定节点输入端口的上游节点与输出端口。Args: graph, node_id, port。"""
    for edge in graph.edges:
        if edge.to_node == node_id and edge.to_port == port:
            return edge.from_node, edge.from_port
    return None


def _input_port_of(graph: PipelineGraph, node_id: str) -> str:
    """确定节点在推理链中接收数据的输入端口名称。Args: graph, node_id。"""
    return "frame" if upstream_of(graph, node_id, "frame") else "train"


def _entry_column(
    key: str,
    meta: dict[str, dict[str, Any]],
    sample: float | str | bool | None = None,
) -> EntryColumn:
    """根据列名、元信息与样例值构造入口列描述。Args: key, meta, sample。"""
    stat = meta.get(key, {})
    return EntryColumn(
        key=key,
        dtype=as_text(stat.get("dtype")) or DTYPE_NUMBER,
        label=as_text(stat.get("name")) or key,
        unit=as_text(stat.get("unit")),
        mean=_number(stat.get("mean")),
        stats=_real_stats(stat),
        sample=sample,
    )


def smoke_value_of(item: EntryColumn) -> float | str | bool:
    """按入口列声明的类型构造发布前实跑样本值。Args: item。"""
    if item.dtype == DTYPE_STRING:
        return item.sample if isinstance(item.sample, str) else ""
    if item.dtype == DTYPE_BOOLEAN:
        return item.sample if isinstance(item.sample, bool) else False
    return item.mean


def _entry_samples(
    graph: PipelineGraph, records: dict[str, NodeRecord], first: str
) -> dict[str, float | str | bool]:
    """提取上游首行中的各列非空样例值。Args: graph, records, first。"""
    upstream = upstream_of(graph, first, _input_port_of(graph, first))
    if upstream is None:
        return {}
    node_id, port = upstream
    preview = as_dict(record_of(records, node_id).preview.get(port))
    keys = [
        as_text(as_dict(item).get("key"))
        for item in as_list(preview.get("columns"))
    ]
    found: dict[str, float | str | bool] = {}
    for raw_row in as_list(preview.get("head")):
        row = as_list(raw_row)
        if not row:
            continue
        for seat, key in enumerate(keys):
            if not key or key in found or seat >= len(row):
                continue
            cell = row[seat]
            if isinstance(cell, (bool, int, float, str)):
                found[key] = cell
        if len(found) == len(keys):
            break
    return found


def _real_stats(stat: dict[str, Any]) -> dict[str, float]:
    """提取列统计中存在的有效数值项。Args: stat。"""
    found: dict[str, float] = {}
    for name in ("min", "max", "p50", "null_ratio"):
        value = stat.get(name)
        if isinstance(value, (int | float)) and not isinstance(value, bool):
            found[name] = float(value)
    return found


def _parsed_moment(text: str) -> datetime | None:
    """解析 ISO 时间字符串，无效时返回空值。Args: text。"""
    try:
        return datetime.fromisoformat(text) if text else None
    except ValueError:  # pragma: no cover —— 那一格是后端自己写的 ISO 串
        return None


def _number(value: object) -> float:
    """将数值对象转为浮点数，非数值时返回零。Args: value。"""
    return float(value) if isinstance(value, (int | float)) else 0.0
