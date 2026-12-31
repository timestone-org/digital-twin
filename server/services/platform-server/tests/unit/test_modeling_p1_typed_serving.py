"""建模类型化在线服务与定时重训验证契约测试。"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any, cast

import pytest

from platform_server.apps.modeling.errors import PredictRequestInvalid
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelVersion,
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
from platform_server.apps.modeling.schemas import OpenModelPredictIn
from platform_server.apps.modeling.schemas.detection import OpenModelDetectIn
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services import (
    detection,
    open_model_service,
    promotion_validation,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.open_model_service import (
    OpenModelDeps,
    ResolvedCall,
)
from platform_server.apps.modeling.services.publish_service import inspect_run
from platform_server.apps.modeling.services.run_executor import execute_graph
from platform_server.apps.modeling.services.serving import compile_model
from unit.modeling_fakes import DirectRunner, execution_of


def _edge(
    edge_id: str,
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
) -> GraphEdge:
    """构造计算图边对象。

    Args: edge_id, from_node, from_port, to_node, to_port。
    """
    return GraphEdge(
        id=edge_id,
        from_node=from_node,
        from_port=from_port,
        to_node=to_node,
        to_port=to_port,
    )


def _records_of(outcome: Any) -> dict[str, NodeRecord]:
    """提取执行结果中的节点记录映射。Args: outcome。"""
    return {
        node.node_id: NodeRecord(
            preview=dict(node.preview),
            fitted=node.fitted,
            io=dict(node.io),
            artifact=node.artifact,
        )
        for node in outcome.nodes
    }


def _typed_frame(count: int = 120) -> Frame:
    """构造包含文本、布尔与数值列的样本帧。Args: count。"""
    return Frame(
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
            for i in range(count)
        ),
        index=tuple(1_700_000_000_000 + i * 60_000 for i in range(count)),
    )


async def _publish_typed_regression() -> tuple[Any, Any, PipelineGraph, Frame]:
    """执行并校验含类型转换的回归图以产出可发布结果。"""
    frame = _typed_frame(120)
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
    return verdict, outcome, graph, frame


async def _publish_typed_anomaly() -> Any:
    """执行并校验含类型转换的异常检测图以产出可发布结果。"""
    frame = Frame(
        columns=(
            FrameColumn(key="cat", name="cat", dtype=DTYPE_STRING),
            FrameColumn(key="flag", name="flag", dtype=DTYPE_BOOLEAN),
            FrameColumn(key="x", name="x", dtype=DTYPE_NUMBER),
        ),
        rows=tuple(
            ("A" if i % 2 == 0 else "B", i % 3 == 0, 20.0 + float(i % 5))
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
                operator="split_samples",
                config={"test_ratio": 0.2},
            ),
            GraphNode(id="m", operator="anomaly_distance", config={}),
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


class _DirectInference:
    """测试用直连推理适配器。"""

    async def predict(
        self, request: Any, _identity: object, _store: object
    ) -> list[float | None]:
        """执行批量预测并返回结果列表。Args: request, _identity, _store。"""
        return compile_model(request.serving).predict_many(request.rows)


def _resolved(verdict: Any, task: str, code: str) -> ResolvedCall:
    """构造测试用已解析部署调用。Args: verdict, task, code。"""
    version = SimpleNamespace(
        task=task,
        version=1,
        serving_channel="json",
        serving_json=verdict.serving,
        signature_json=verdict.signature,
    )
    deployment = SimpleNamespace(
        id=uuid.uuid4(), code=code, max_rows_per_call=10
    )
    return ResolvedCall(
        deployment=cast("ModelingDeployment", deployment),
        version=cast("ModelVersion", version),
        user_id=uuid.uuid4(),
    )


async def test_open_predict_accepts_bool_and_rejects_mismatch() -> None:
    """验证预测接口支持布尔入口列并拒绝类型不匹配输入。"""
    verdict, _outcome, _graph, _frame = await _publish_typed_regression()
    resolved = _resolved(verdict, "regression", "typed-reg")
    deps = cast(
        "OpenModelDeps",
        SimpleNamespace(inference=_DirectInference(), store=None),
    )

    payload = OpenModelPredictIn.model_validate(
        {
            "rows": [
                {"cat": "A", "flag": True, "x": 10.0},
                {"cat": "A", "flag": None, "x": 10.0},
            ]
        }
    )
    assert payload.rows[0]["flag"] is True
    answer = await open_model_service.predict(
        deps=deps, resolved=resolved, payload=payload
    )
    assert answer.predictions[0] == pytest.approx(35.0, abs=1e-4)

    invalid_flag = OpenModelPredictIn.model_validate(
        {"rows": [{"cat": "A", "flag": 1, "x": 10.0}]}
    )
    with pytest.raises(PredictRequestInvalid, match="布尔"):
        await open_model_service.predict(
            deps=deps, resolved=resolved, payload=invalid_flag
        )

    bool_on_num = OpenModelPredictIn.model_validate(
        {"rows": [{"cat": "A", "flag": True, "x": True}]}
    )
    with pytest.raises(PredictRequestInvalid, match="不是一个数"):
        await open_model_service.predict(
            deps=deps, resolved=resolved, payload=bool_on_num
        )


async def test_open_detect_accepts_string_and_bool_columns() -> None:
    """验证异常检测接口支持文本与布尔入口列并拒绝错类型输入。"""
    verdict = await _publish_typed_anomaly()
    resolved = _resolved(verdict, "anomaly_detection", "typed-anom")
    deps = cast(
        "OpenModelDeps",
        SimpleNamespace(inference=_DirectInference(), store=None),
    )

    payload = OpenModelDetectIn.model_validate(
        {"rows": [{"cat": "A", "flag": True, "x": 22.0}]}
    )
    out = await detection.detect(deps=deps, resolved=resolved, payload=payload)
    assert len(out.results) == 1
    assert isinstance(out.results[0].is_anomaly, bool)

    wrong_type = OpenModelDetectIn.model_validate(
        {"rows": [{"cat": 123, "flag": True, "x": 22.0}]}
    )
    with pytest.raises(PredictRequestInvalid, match="文本"):
        await detection.detect(deps=deps, resolved=resolved, payload=wrong_type)

    mismatched_flag = OpenModelDetectIn.model_validate(
        {"rows": [{"cat": "A", "flag": 1, "x": 22.0}]}
    )
    with pytest.raises(PredictRequestInvalid, match="布尔"):
        await detection.detect(
            deps=deps, resolved=resolved, payload=mismatched_flag
        )


async def test_holdout_validation_preserves_string_and_bool_columns() -> None:
    """验证重训留出验证保留文本与布尔列并转译运行期推理异常。"""
    verdict, outcome, graph, raw = await _publish_typed_regression()
    holdout = promotion_validation.make_holdout(graph, outcome, raw)
    assert holdout is not None
    round_tripped = promotion_validation.Holdout.model_validate(
        holdout.model_dump(mode="json")
    )
    cat_idx = round_tripped.columns.index("cat")
    flag_idx = round_tripped.columns.index("flag")
    assert isinstance(round_tripped.rows[0][1][cat_idx], str)
    assert isinstance(round_tripped.rows[0][1][flag_idx], bool)

    frozen = promotion_validation._FrozenVersion(  # pyright: ignore[reportPrivateUsage]  # 单测直接验内部推理
        verdict.serving, None
    )
    evaluation = promotion_validation._prepare_evaluation(  # pyright: ignore[reportPrivateUsage]  # 单测直接验内部构造
        frozen, frozen, round_tripped, "regression"
    )
    count, old_err, new_err = (
        promotion_validation._evaluate(  # pyright: ignore[reportPrivateUsage]  # 单测直接验共同评估
            evaluation, None, None
        )
    )
    assert count >= 5
    assert old_err == pytest.approx(0.0, abs=1e-4)
    assert new_err == pytest.approx(0.0, abs=1e-4)

    mixed_holdout = promotion_validation.Holdout(
        columns=["cat", "flag", "x", "y"],
        target="y",
        rows=[
            *round_tripped.rows[:5],
            (1_700_000_000_000, ["A", True, 5, 25.0]),
            (1_700_000_060_000, ["A", True, 5, True]),
        ],
    )
    mixed_eval = promotion_validation._prepare_evaluation(  # pyright: ignore[reportPrivateUsage]  # 单测直接验内部构造
        frozen, frozen, mixed_holdout, "regression"
    )
    assert len(mixed_eval.rows) == 6
    assert mixed_eval.rows[-1][0][2] == 5.0
    assert mixed_eval.rows[-1][0][1] is True

    broken = promotion_validation._FrozenVersion(  # pyright: ignore[reportPrivateUsage]  # 构造参数长度失配触发 OperatorError
        verdict.serving, None
    )
    with pytest.raises(
        promotion_validation.ValidationUnavailable, match="共同验证推理失败"
    ):
        promotion_validation._score(  # pyright: ignore[reportPrivateUsage]  # 验证异常转译
            broken, None, [([1.0], None)]
        )
