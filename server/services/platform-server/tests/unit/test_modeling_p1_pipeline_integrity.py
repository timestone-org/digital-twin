"""P1 建模算子与发布回归：PCA NaN、多模型发布指标错位、切分后列角色陈旧。"""

from __future__ import annotations

import json
from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    DTYPE_NUMBER,
    ROLE_FEATURE,
    ROLE_IGNORED,
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_STRING,
    ROLE_TARGET,
    with_column_cast,
    with_roles,
)
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.model_service import (
    published_metrics_of,
)
from platform_server.apps.modeling.services.publish_service import (
    inspect_run,
    model_artifact,
)
from platform_server.apps.modeling.services.run_executor import execute_graph
from unit.modeling_fakes import DirectRunner, execution_of


def _records_of(outcome: Any) -> dict[str, NodeRecord]:
    return {
        node.node_id: NodeRecord(
            preview=node.preview,
            fitted=node.fitted,
            io=node.io,
            artifact=node.artifact,
        )
        for node in outcome.nodes
    }


@pytest.mark.parametrize(
    "rows",
    [
        ((5.0, 10.0), (5.0, 10.0), (5.0, 10.0), (5.0, 10.0)),
        ((5.0, 10.0),),
    ],
    ids=["constant-features", "single-row"],
)
def test_pca_report_emits_strict_finite_json_on_zero_variance(
    rows: tuple[tuple[float, float], ...],
) -> None:
    """全常量列或单行输入时 PCA 讲解不得含 NaN，确保可严格落库 JSONB。"""
    frame = Frame(
        columns=(
            FrameColumn(key="a", name="a", dtype=DTYPE_NUMBER),
            FrameColumn(key="b", name="b", dtype=DTYPE_NUMBER),
        ),
        rows=rows,
    )
    op, _ = registry.build("pca", {"columns": ["a", "b"], "n_components": 1})
    op.bind_runtime(tz_offset_minutes=480, split_plan=None)
    op.run({"frame": frame})

    report = report_budget.fit_report(op.report())
    assert report is not None
    serialized = json.dumps(report, ensure_ascii=False, allow_nan=False)
    assert "nan" not in serialized.lower()
    structure = next(
        block for block in report["blocks"] if block["kind"] == "structure"
    )
    assert structure["payload"]["explained"] == []
    assert structure["payload"]["cumulative"] == []


def test_report_budget_size_of_rejects_non_finite_values() -> None:
    """report_budget.size_of 必须严格拒绝 NaN/Infinity（JSONB 口径）。"""
    with pytest.raises(ValueError, match="JSON compliant"):
        report_budget.size_of({"blocks": [{"value": float("nan")}]})


def _edge(
    edge_id: str,
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
) -> GraphEdge:
    return GraphEdge(
        id=edge_id,
        from_node=from_node,
        from_port=from_port,
        to_node=to_node,
        to_port=to_port,
    )


async def test_multi_model_publish_binds_metrics_only_to_published_model() -> (
    None
):
    """多模型图按首个模型发布，且冻结指标严格限定在该模型自身下游评估节点。"""
    frame = Frame(
        columns=(
            FrameColumn(key="x", name="x", dtype=DTYPE_NUMBER),
            FrameColumn(key="y", name="y", dtype=DTYPE_NUMBER),
        ),
        rows=tuple((float(i - 20), float((i - 20) ** 2)) for i in range(40)),
        index=tuple(1_700_000_000_000 + i * 60_000 for i in range(40)),
    )
    graph = PipelineGraph(
        nodes=[
            GraphNode(
                id="s", operator="ledger_source", config={"table_code": "t"}
            ),
            GraphNode(
                id="sp", operator="split_dataset", config={"target_column": "y"}
            ),
            GraphNode(id="m1", operator="linear_regression", config={}),
            GraphNode(
                id="m2", operator="tree_regressor", config={"max_depth": 4}
            ),
            GraphNode(id="e2", operator="regression_metrics", config={}),
        ],
        edges=[
            _edge("e1", "s", "frame", "sp", "frame"),
            _edge("e2", "sp", "train", "m1", "train"),
            _edge("e3", "sp", "test", "m1", "test"),
            _edge("e4", "sp", "train", "m2", "train"),
            _edge("e5", "sp", "test", "m2", "test"),
            _edge("e6", "m2", "scored", "e2", "scored"),
        ],
    )
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": frame}),
    )
    records = _records_of(outcome)

    verdict = inspect_run(graph, records)
    assert verdict.is_servable
    assert verdict.algo == "linear_regression"
    assert model_artifact(graph, records) == {}
    # m1 无下游评估节点时必须返回空，绝不能盗用 m2 下游 e2 的指标
    assert published_metrics_of(graph, records) == {}

    # 即使 e2 在节点列表中排在 e1 之前，也必须只冻结 m1 下游 e1 的指标
    both_eval = PipelineGraph(
        nodes=[
            *graph.nodes,
            GraphNode(id="e1", operator="regression_metrics", config={}),
        ],
        edges=[
            *graph.edges,
            _edge("e7", "m1", "scored", "e1", "scored"),
        ],
    )
    both_records = {
        **records,
        "e2": NodeRecord(
            preview={"metrics": {"kind": "metrics", "metrics": {"r2": 0.99}}},
            fitted=None,
            io={},
        ),
        "e1": NodeRecord(
            preview={"metrics": {"kind": "metrics", "metrics": {"r2": 0.12}}},
            fitted=None,
            io={},
        ),
    }
    assert published_metrics_of(both_eval, both_records) == {"r2": 0.12}


def test_single_model_metrics_ignores_unconnected_evaluator() -> None:
    """单模型图中未接在该模型下游的孤立评估节点指标不得被冻结。"""
    graph = PipelineGraph(
        nodes=[
            GraphNode(id="m1", operator="linear_regression"),
            GraphNode(id="e_orphan", operator="regression_metrics"),
        ],
        edges=[],
    )
    records = {
        "e_orphan": NodeRecord(
            preview={"metrics": {"kind": "metrics", "metrics": {"r2": 0.99}}},
            fitted=None,
            io={},
        )
    }
    assert published_metrics_of(graph, records) == {}

    connected = PipelineGraph(
        nodes=graph.nodes,
        edges=[_edge("e1", "m1", "scored", "e_orphan", "scored")],
    )
    assert published_metrics_of(connected, records) == {"r2": 0.99}


def test_post_split_one_hot_promotes_encoded_columns_to_feature_role() -> None:
    """切分后 OneHot 的 0/1 数值列必须为 feature，不能继承 ignored。"""
    base = with_roles(
        Frame(
            columns=(
                FrameColumn(key="cat", name="cat", dtype=DTYPE_STRING),
                FrameColumn(key="x", name="x", dtype=DTYPE_NUMBER),
                FrameColumn(key="y", name="y", dtype=DTYPE_NUMBER),
            ),
            rows=tuple(
                ("A" if i % 2 == 0 else "B", float(i), float(i * 2 + (i % 2)))
                for i in range(10)
            ),
        ),
        target_key="y",
    )
    assert base.column_of("cat").role == ROLE_IGNORED

    oh, _ = registry.build("one_hot", {"columns": ["cat"]})
    oh.bind_runtime(tz_offset_minutes=480, split_plan=None)
    encoded = oh.run({"frame": base})["frame"]
    assert encoded.column_of("cat=A").role == ROLE_FEATURE
    assert encoded.column_of("cat=B").role == ROLE_FEATURE

    lr, _ = registry.build("linear_regression", {})
    lr.bind_runtime(tz_offset_minutes=480, split_plan=None)
    model_out = lr.run({"train": encoded, "test": encoded})["model"]
    assert "cat=A" in model_out.feature_keys
    assert "cat=B" in model_out.feature_keys


def test_post_split_cast_and_text_length_update_column_role() -> None:
    """切分后 CastType 与 TextTransform(length) 同步更新列角色且保留目标列。"""
    base = with_roles(
        Frame(
            columns=(
                FrameColumn(
                    key="num_text", name="num_text", dtype=DTYPE_STRING
                ),
                FrameColumn(key="note", name="note", dtype=DTYPE_STRING),
                FrameColumn(key="drop_me", name="drop_me", dtype=DTYPE_NUMBER),
                FrameColumn(key="x", name="x", dtype=DTYPE_NUMBER),
                FrameColumn(key="y", name="y", dtype=DTYPE_NUMBER),
            ),
            rows=tuple(
                (
                    str(i + 1),
                    "a" * (i + 1),
                    float(i),
                    float(i * 3),
                    float(i * 5),
                )
                for i in range(8)
            ),
        ),
        target_key="y",
    )
    assert base.column_of("num_text").role == ROLE_IGNORED
    assert base.column_of("note").role == ROLE_IGNORED
    assert base.column_of("drop_me").role == ROLE_FEATURE

    cast_num, _ = registry.build(
        "cast_type", {"columns": ["num_text"], "to": "number"}
    )
    cast_num.bind_runtime(tz_offset_minutes=480, split_plan=None)
    after_num = cast_num.run({"frame": base})["frame"]
    assert after_num.column_of("num_text").role == ROLE_FEATURE

    text_len, _ = registry.build(
        "text_transform", {"columns": ["note"], "method": "length"}
    )
    text_len.bind_runtime(tz_offset_minutes=480, split_plan=None)
    after_len = text_len.run({"frame": after_num})["frame"]
    assert after_len.column_of("note").role == ROLE_FEATURE

    cast_to_text, _ = registry.build(
        "cast_type", {"columns": ["drop_me"], "to": "string"}
    )
    cast_to_text.bind_runtime(tz_offset_minutes=480, split_plan=None)
    after_text = cast_to_text.run({"frame": after_len})["frame"]
    assert after_text.column_of("drop_me").role == ROLE_IGNORED

    lr, _ = registry.build("linear_regression", {})
    lr.bind_runtime(tz_offset_minutes=480, split_plan=None)
    model_out = lr.run({"train": after_text, "test": after_text})["model"]
    assert set(model_out.feature_keys) == {"num_text", "note", "x"}

    # 目标列做类型转换时角色必须保持 ROLE_TARGET
    cast_target = with_column_cast(
        base, "y", [True] * base.row_count, DTYPE_BOOLEAN
    )
    assert cast_target.column_of("y").role == ROLE_TARGET
