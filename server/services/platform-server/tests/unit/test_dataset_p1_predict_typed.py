"""P1 台账 PREDICT 2.3 类型化实参与异常隔离回归（BUG-132）。"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import pytest

from platform_server.apps.dataset.formula import (
    BatchAnalysisModel,
    EvalContext,
    FormulaError,
    HistoryCache,
    ModelMemo,
    PredictArg,
    build_externals,
    build_plan,
    evaluate,
    parse_formula,
)
from platform_server.apps.dataset.formula.deps import ColumnFormula
from platform_server.apps.dataset.services.record_compute import (
    ComputeScope,
    _answer_async,  # pyright: ignore[reportPrivateUsage]  # 单测直接验批量相位回退
    evaluate_row,
)
from platform_server.apps.modeling.operators import (
    DTYPE_NUMBER,
    Frame,
    FrameColumn,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_STRING,
)
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.model_provider import (
    compile_for_formula,
)
from platform_server.apps.modeling.services.publish_service import inspect_run
from platform_server.apps.modeling.services.run_executor import execute_graph
from unit.modeling_fakes import DirectRunner, execution_of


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


def _records_of(outcome: Any) -> dict[str, NodeRecord]:
    return {
        node.node_id: NodeRecord(
            preview=dict(node.preview),
            fitted=node.fitted,
            io=dict(node.io),
            artifact=node.artifact,
        )
        for node in outcome.nodes
    }


async def _publish_typed_regression() -> Any:
    frame = Frame(
        columns=(
            FrameColumn(key="cat", name="cat", dtype=DTYPE_STRING),
            FrameColumn(key="flag", name="flag", dtype=DTYPE_BOOLEAN),
            FrameColumn(key="x", name="x", dtype=DTYPE_NUMBER),
            FrameColumn(key="y", name="y", dtype=DTYPE_NUMBER),
        ),
        rows=tuple(
            (
                "A" if i % 2 == 0 else "B",
                i % 3 == 0,
                float(i + 1),
                float(i + 1) * 2.0
                + (10.0 if i % 2 == 0 else 0.0)
                + (5.0 if i % 3 == 0 else 0.0),
            )
            for i in range(120)
        ),
        index=tuple(1_700_000_000_000 + i * 60_000 for i in range(120)),
    )
    graph = PipelineGraph(
        nodes=[
            GraphNode(
                id="s", operator="ledger_source", config={"table_code": "t"}
            ),
            GraphNode(id="oh", operator="one_hot", config={"columns": ["cat"]}),
            GraphNode(
                id="cb",
                operator="cast_type",
                config={"columns": ["flag"], "to": "number"},
            ),
            GraphNode(
                id="sp",
                operator="split_dataset",
                config={"target_column": "y", "method": "time_order"},
            ),
            GraphNode(id="m", operator="linear_regression", config={}),
        ],
        edges=[
            _edge("e1", "s", "frame", "oh", "frame"),
            _edge("e2", "oh", "frame", "cb", "frame"),
            _edge("e3", "cb", "frame", "sp", "frame"),
            _edge("e4", "sp", "train", "m", "train"),
            _edge("e5", "sp", "test", "m", "test"),
        ],
    )
    outcome = await execute_graph(
        graph, execution=execution_of(DirectRunner(), frames={"s": frame})
    )
    assert outcome.status == "succeeded"
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable, verdict.reason
    return verdict


async def test_predict_formula_preserves_typed_args_and_translates_errors() -> (
    None
):
    """BUG-132: PREDICT 保持布尔/文本实参、透传批量接口并转换 OperatorError。"""
    verdict = await _publish_typed_regression()
    model = compile_for_formula(verdict.serving)
    assert isinstance(model, BatchAnalysisModel)
    assert model.should_batch is False
    assert model.predict_many([(["A", True, 10.0], None)]) == [
        pytest.approx(35.0, abs=1e-4)
    ]
    with pytest.raises(FormulaError):
        model.predict_many([([10.0], None)])

    parsed = parse_formula(
        "PREDICT('typed_reg', {cat}, {flag}, {x})",
        known_keys={"cat", "flag", "x"},
    )
    cache = HistoryCache(tz=UTC)
    cache.models = {"typed_reg": model}
    ts = datetime(2026, 1, 5, 1, 0, tzinfo=UTC)
    value = evaluate(
        parsed,
        EvalContext(
            values={"cat": "A", "flag": True, "x": 10.0},
            externals=build_externals(parsed.deps, cache, None),
            row_ts=ts,
        ),
    )
    assert value == pytest.approx(35.0, abs=1e-4)

    # 非布尔/非文本落入布尔/文本入口列时按数值转换路径处理或报 FormulaError
    with pytest.raises(FormulaError):
        evaluate(
            parsed,
            EvalContext(
                values={"cat": "A", "flag": "not_a_bool", "x": 10.0},
                externals=build_externals(parsed.deps, cache, None),
                row_ts=ts,
            ),
        )
    assert (
        evaluate(
            parsed,
            EvalContext(
                values={"cat": 1, "flag": True, "x": 10.0},
                externals=build_externals(parsed.deps, cache, None),
                row_ts=ts,
            ),
        )
        is not None
    )

    scope = ComputeScope(
        plan=build_plan(
            [
                ColumnFormula(
                    key="bad", name="bad", formula="PREDICT('typed_reg', {x})"
                ),
                ColumnFormula(key="ok", name="ok", formula="{x} + 1"),
            ],
            known_keys={"x", "bad", "ok"},
        ),
        table_ids={},
        timezone=UTC,
    )
    computed, errors = evaluate_row(scope, ts, {"x": 10.0}, cache)
    assert computed["ok"] == pytest.approx(11.0)
    assert computed["bad"] is None
    assert "bad" in errors


async def test_batched_recompute_answer_isolates_single_row_formula_error() -> (
    None
):
    """BUG-132: 批量相位单行 FormulaError 不得打断整批，其余行照常进备忘。"""

    class _FlakyBatchModel:
        should_batch = True

        def predict(
            self, args: Sequence[PredictArg], at: datetime | None = None
        ) -> float | None:
            del at
            first = args[0]
            if isinstance(first, (int, float)) and not isinstance(first, bool):
                if first < 0:
                    raise FormulaError("对数变换遇到负数")
                return float(first) * 2.0
            return None

        def predict_many(
            self,
            rows: Sequence[tuple[Sequence[PredictArg], datetime | None]],
        ) -> list[float | None]:
            return [self.predict(args, at) for args, at in rows]

    model = _FlakyBatchModel()
    assert isinstance(model, BatchAnalysisModel)
    ts = datetime(2026, 1, 5, 1, 0, tzinfo=UTC)
    memo = ModelMemo(
        requests=[
            ("m", (1.0,), ts),
            ("m", (-5.0,), ts),
            ("m", (3.0,), ts),
        ]
    )
    await _answer_async(memo, {"m": model})
    assert memo.values[("m", (1.0,), ts)] == pytest.approx(2.0)
    assert memo.values[("m", (3.0,), ts)] == pytest.approx(6.0)
    assert ("m", (-5.0,), ts) not in memo.values
