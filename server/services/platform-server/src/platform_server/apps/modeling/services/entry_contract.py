"""推理入口契约：调用方到底要提供哪几列，以及那几列长什么样。

拆成一个模块是因为它有自己的一套判据——「训练时那一步**真正**看到了什么」——
而发布那一侧只是它的消费者（docs/MODELING_PLATFORM_DESIGN.md D4）。
"""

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
    """发布时要读的一个节点的三样东西。

    ⚠ `fitted` 与 `io` **不在** `preview` 里：摘要有字节预算、超了会被静默削掉，
    而这两样是发布件的原料（docs/MODELING_PLATFORM_DESIGN.md D1 / D3）。
    """

    #: 按输出端口建键的结果摘要
    preview: dict[str, Any]
    #: 这一步学到的参数；`None` 表示这一步没有拟合语义，**或者**这次运行早于
    #: 那两列存在（历史运行），两者由算子的 `REQUIRES_FIT` 区分
    fitted: dict[str, Any] | None
    #: `{"inputs": {端口: [列 key…]}, "outputs": {端口: [列 key…]}}`
    io: dict[str, Any]
    #: 这一步产出的二进制模型的元信息（通道 B）；纯 JSON 的算子是 `None`
    artifact: dict[str, Any] | None = None


@dataclass(frozen=True)
class EntryColumn:
    """入口契约上的一列：调用方要提供的东西，**在特征工程之前**。

    ⚠ 与 `feature_keys` 分开：后者是**建模那一步**看到的列，在特征工程之后。
    两者只在「没有任何算子增删列」时才相等。
    """

    key: str
    dtype: str
    #: 台账列的显示名与单位，只给人看
    label: str
    unit: str
    #: 训练期均值。发布时拿它拼一行实跑——必然落在训练区间内
    mean: float
    #: `{min, max, p50, null_ratio}` 里摘要真有的那几项，供模型签名用
    stats: dict[str, float]
    #: 非数值列（文本/布尔）在训练摘要里观察到的真实样例值
    sample: float | str | bool | None = None


def record_of(records: dict[str, NodeRecord], node_id: str) -> NodeRecord:
    """某个节点的记录；没有记录时给一份空的，不抛。

    Args: records, node_id。
    """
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
    """某一步某一侧某个端口上**实际**流过的列。读不到给 `None`。

    Args: record, side（inputs / outputs）, port。
    """
    found = as_dict(record.io.get(side)).get(port)
    if not isinstance(found, list):
        return None
    return [as_text(item) for item in cast("list[object]", found)]


def without_target(
    keys: list[str] | None, target_key: str | None
) -> list[str] | None:
    """推理时那一行上会有的列 = 训练时那一步看到的列**去掉目标列**。

    ⚠ 这是训练与推理之间唯一的差别：目标列在训练时一路跟着走（切分要用它），
    推理时压根不存在。带拟合的算子都不动目标列，所以这条减法对每一步都成立。
    Args: keys, target_key。
    """
    if keys is None:
        return None
    return [key for key in keys if key != target_key]


def entry_of(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    served: list[str],
    target_key: str | None,
) -> tuple[EntryColumn, ...] | None:
    """调用方必须提供的那几列，**在特征工程之前**。

    取推理链第一步训练时**真正**看到的那些列，去掉目标列。派生列不在其中——
    它们由管线自己造。
    ⚠ 顺序照训练时那份，不排序：绑定按位置映射，重排会让存量绑定静默错位。
    读不到逐步列记录时给 `None`，由调用方判成「这次运行早于本次升级」。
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
    """入口那些列的元信息，取自上游那一步的结果摘要里的列统计。

    ⚠ 用列统计而不是摘要里的前几行：`head` 会被单份字节预算削掉，而统计不会。
    均值还必然落在训练区间内，拿它做发布期那一次实跑不会触发外推告警。
    ⚠ 统计也会缺：摘要只统计前若干列，运行级预算用光时整份摘要换成桩。
    Args: graph, records, first。
    """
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
    """发布时那一次实跑用哪个时刻。

    先取摘要里第一行的时刻，取不到再退回训练窗口的起点。
    ⚠ 不拿「现在」顶替：时间特征在训练窗口之外算出来的月份 / 星期与训练时见过的
    分布对不上，那一次实跑就验不到真正会发生的事。
    Args: graph, records, served。
    """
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
    """某个节点某个输入端口接的是谁的哪个输出端口。

    Args: graph, node_id, port。
    """
    for edge in graph.edges:
        if edge.to_node == node_id and edge.to_port == port:
            return edge.from_node, edge.from_port
    return None


def _input_port_of(graph: PipelineGraph, node_id: str) -> str:
    # ⚠ 模型直接作为推理链入口时，训练帧接在 train 端口。
    return "frame" if upstream_of(graph, node_id, "frame") else "train"


def _entry_column(
    key: str,
    meta: dict[str, dict[str, Any]],
    sample: float | str | bool | None = None,
) -> EntryColumn:
    """一个入口列的类型、标签、单位与训练期统计。

    Args: key, meta, sample。
    """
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
    """摘要里真有的那几项统计；缺的或为空的不写，不冒充成 0。

    ⚠ 冒充成 `min=max=0` 会让每一次非零输入都报超出训练区间。
    Args: stat。
    """
    found: dict[str, float] = {}
    for name in ("min", "max", "p50", "null_ratio"):
        value = stat.get(name)
        if isinstance(value, (int | float)) and not isinstance(value, bool):
            found[name] = float(value)
    return found


def _parsed_moment(text: str) -> datetime | None:
    """摘要里那个 ISO 串。读不动就当没有。

    Args: text。
    """
    try:
        return datetime.fromisoformat(text) if text else None
    except ValueError:  # pragma: no cover —— 那一格是后端自己写的 ISO 串
        return None


def _number(value: object) -> float:
    return float(value) if isinstance(value, (int | float)) else 0.0
