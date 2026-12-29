"""流水线迁移的版本、算子清单、结构与配置分级校验。"""

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.schemas.graph import GraphEdge, PipelineGraph
from platform_server.apps.modeling.schemas.transfer import (
    PipelineTransferDocument,
    TransferOperator,
    TransferPipeline,
)
from platform_server.apps.modeling.services.pipeline_transfer import (
    inspect_document,
)
from unit.modeling_fakes import linear_graph, node


def document(graph: PipelineGraph | None = None) -> PipelineTransferDocument:
    """构造测试用流水线迁移文档。Args: graph。"""
    graph = graph or PipelineGraph(
        nodes=[node("s", "ledger_source", table_code="energy")]
    )
    return PipelineTransferDocument(
        format_version="1.0",
        pipeline=TransferPipeline(code="energy", name="能耗分析", graph=graph),
        operators=[
            TransferOperator(
                operator=code, spec_version=registry.get(code).SPEC_VERSION
            )
            for code in sorted({item.operator for item in graph.nodes})
        ],
    )


def test_valid_document_preserves_graph_and_reports_sources() -> None:
    """验证合法迁移文档可导入并保留图结构与来源表。"""
    source = document()
    checked = inspect_document(source)
    assert checked.can_import is True
    assert checked.issues == []
    assert checked.source_table_codes == ["energy"]
    assert checked.node_count == 1
    assert checked.edge_count == 0
    assert checked.document.model_dump() == source.model_dump()


@pytest.mark.parametrize("kind", ["missing", "duplicate", "extra", "unknown"])
def test_invalid_operator_manifests_block_import(kind: str) -> None:
    """验证缺失、重复、多余或未知算子清单阻断导入。

    Args: kind。
    """
    source = document()
    if kind == "missing":
        source.operators = []
    elif kind == "duplicate":
        source.operators.append(source.operators[0])
    elif kind == "extra":
        source.operators.append(
            TransferOperator(operator="standardize", spec_version="1.0")
        )
    else:
        source.pipeline.graph.nodes[0].operator = "unknown_operator"
        source.operators = [
            TransferOperator(operator="unknown_operator", spec_version="1.0")
        ]
    checked = inspect_document(source)
    assert checked.can_import is False
    assert any(issue.level == "error" for issue in checked.issues)


def test_version_difference_is_visible_and_does_not_prevent_import() -> None:
    """验证算子契约版本差异给出告警但不阻断导入。"""
    source = document()
    source.operators[0].spec_version = "0.1"
    checked = inspect_document(source)
    assert checked.can_import is True
    assert checked.issues[0].level == "warning"
    assert "契约版本不同" in checked.issues[0].message


def test_incomplete_parameters_remain_a_visible_draft() -> None:
    """验证缺失必填参数的文档作为可见草稿允许导入。"""
    source = document()
    source.pipeline.graph.nodes[0].config = {}
    checked = inspect_document(source)
    assert checked.can_import is True
    assert any(
        "数据台账" in issue.message and issue.level == "warning"
        for issue in checked.issues
    )


def test_unknown_configuration_parameters_block_import() -> None:
    """验证包含未知配置参数的迁移文档会被阻断导入。"""
    source = document()
    source.pipeline.graph.nodes[0].config["api_key"] = "not-exportable"
    checked = inspect_document(source)
    assert checked.can_import is False
    assert any(
        issue.level == "error" and issue.node_id == "s"
        for issue in checked.issues
    )


def test_nested_object_cannot_be_used_as_a_scalar_parameter() -> None:
    """验证标量配置字段拒绝嵌套对象取值。"""
    source = document()
    source.pipeline.graph.nodes[0].config["table_code"] = {
        "url": "example",
        "api_key": "synthetic",
    }
    checked = inspect_document(source)
    assert checked.can_import is False
    assert any(issue.level == "error" for issue in checked.issues)


def test_empty_graph_is_a_portable_draft_but_dangling_edges_are_rejected() -> (
    None
):
    """验证空图可作为草稿导入而悬空连线会被拒绝。"""
    source = document()
    source.pipeline.graph = PipelineGraph()
    source.operators = []
    checked = inspect_document(source)
    assert checked.can_import is True
    assert any("空白草稿" in issue.message for issue in checked.issues)
    source.pipeline.graph.edges = [
        GraphEdge(
            id="dangling",
            from_node="x",
            from_port="frame",
            to_node="y",
            to_port="frame",
        )
    ]
    assert inspect_document(source).can_import is False


@pytest.mark.parametrize(
    "kind",
    ["dangling", "port", "cycle", "duplicate_edge", "unwired"],
)
def test_invalid_graph_structure_blocks_import(kind: str) -> None:
    """验证非法图结构会阻断迁移文档导入。Args: kind。"""
    source = document(linear_graph())
    graph = source.pipeline.graph
    if kind == "dangling":
        graph.edges[0].from_node = "absent"
    if kind == "port":
        graph.edges[0].from_port = "absent"
    if kind == "cycle":
        graph.edges.append(
            GraphEdge(
                id="cycle",
                from_node="f",
                from_port="frame",
                to_node="f",
                to_port="frame",
            )
        )
    if kind == "duplicate_edge":
        graph.edges[1].id = graph.edges[0].id
    if kind == "unwired":
        graph.edges = []
    checked = inspect_document(source)
    assert checked.can_import is False
    assert any(issue.level == "error" for issue in checked.issues)


def test_unknown_graph_format_version_is_rejected_by_schema() -> None:
    """验证不支持的图格式版本在入参模型校验边界即被拒绝。"""
    payload = document(linear_graph()).model_dump()
    payload["pipeline"]["graph"]["format_version"] = "2.0"
    with pytest.raises(ValidationError, match="不支持的流水线图格式版本"):
        PipelineGraph.model_validate(payload["pipeline"]["graph"])
    with pytest.raises(ValidationError, match="不支持的流水线图格式版本"):
        PipelineTransferDocument.model_validate(payload)


def test_fit_row_changes_before_split_block_import() -> None:
    """验证拆分前改变拟合行集合的图结构被阻断导入。"""
    graph = linear_graph()
    graph.nodes.append(node("drop", "drop_missing"))
    incoming = next(edge for edge in graph.edges if edge.to_node == "p")
    previous = incoming.from_node
    incoming.from_node = "drop"
    graph.edges.append(
        GraphEdge(
            id="before_drop",
            from_node=previous,
            from_port="frame",
            to_node="drop",
            to_port="frame",
        )
    )
    checked = inspect_document(document(graph))
    assert checked.can_import is False
    assert any(
        "防泄漏" in issue.message and issue.level == "error"
        for issue in checked.issues
    )


@pytest.mark.parametrize("patch", [{"format_version": "2.0"}, {"runs": []}])
def test_unknown_document_version_and_metadata_are_rejected(
    patch: dict[str, object],
) -> None:
    """验证未知文档版本与多余元数据被校验拒绝。

    Args: patch。
    """
    with pytest.raises(ValidationError):
        PipelineTransferDocument.model_validate(
            {**document().model_dump(), **patch}
        )


def test_large_json_configuration_is_rejected() -> None:
    """验证超过体积上限的迁移文档配置被拒绝。"""
    source = document().model_dump()
    source["pipeline"]["graph"]["nodes"][0]["config"]["large"] = "x" * (
        2 * 1024 * 1024
    )
    with pytest.raises(ValidationError, match="2 MB"):
        PipelineTransferDocument.model_validate(source)
