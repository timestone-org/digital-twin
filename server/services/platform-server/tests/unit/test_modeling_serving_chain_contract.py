"""推理链顺序契约：非可服务列筛选在图校验及发布期被拦截，填充遵循 ADR-0010。

守住三条边界：
1. `select_columns` 等不参与推理的列变更算子不许接在可服务步骤之后，避免训练
   与推理入口及逐步列契约错位；
2. 遵循平台 ADR-0010（仅链首连续 `FILLS_MISSING` 步骤对入口缺值生效），允许
   `one_hot -> fill_missing` 与 `time_feature -> fill_missing` 训练并确保签名与
   推理一致；
3. 存量 1.0/2.0/2.1/2.2 冻结格式与合法组合（前置 `select_columns`、链首
   `fill_missing -> time_feature`）仍可用。
"""

from datetime import UTC, datetime
from typing import Any

import pytest

from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.graph_check import (
    check_graph,
    check_graph_structure,
)
from platform_server.apps.modeling.services.publish_service import (
    _seen_by,
    inspect_run,
)
from platform_server.apps.modeling.services.run_executor import (
    RunOutcome,
    execute_graph,
)
from platform_server.apps.modeling.services.serving import compile_model
from unit.modeling_fakes import (
    DirectRunner,
    edge,
    execution_of,
    linear_frame,
    node,
)

SAMPLE_MOMENT = datetime(2026, 1, 5, 1, 0, tzinfo=UTC)


def _records_of(outcome: RunOutcome) -> dict[str, NodeRecord]:
    return {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }


def _time_then_select_graph(*, has_standardize: bool) -> PipelineGraph:
    """构造 `time_feature -> select_columns -> [standardize] -> model`。

    Args: has_standardize。
    """
    nodes = [
        node(
            "s",
            "ledger_source",
            table_code="energy_h",
            columns=["温度", "负荷", "能耗"],
        ),
        node("t", "time_feature", parts=["hour"]),
        node("c", "select_columns", columns=["温度", "ts_hour", "能耗"]),
    ]
    edges = [
        edge("st", "s", "frame", "t", "frame"),
        edge("tc", "t", "frame", "c", "frame"),
    ]
    prev = "c"
    if has_standardize:
        nodes.append(node("z", "standardize"))
        edges.append(edge("cz", "c", "frame", "z", "frame"))
        prev = "z"
    nodes.extend(
        [
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
            node("e", "regression_metrics"),
        ]
    )
    edges.extend(
        [
            edge("ep", prev, "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
            edge("me", "m", "scored", "e", "scored"),
        ]
    )
    return PipelineGraph(nodes=nodes, edges=edges)


def _time_then_fill_graph(
    upstream_operator: str = "time_feature", **upstream_config: object
) -> PipelineGraph:
    """构造 `<upstream_operator> -> fill_missing -> standardize -> model`。

    Args: upstream_operator, upstream_config。
    """
    return PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("u", upstream_operator, **upstream_config),
            node(
                "f",
                "fill_missing",
                strategy="constant",
                value=7.0,
                columns=["温度"],
            ),
            node("z", "standardize"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("su", "s", "frame", "u", "frame"),
            edge("uf", "u", "frame", "f", "frame"),
            edge("fz", "f", "frame", "z", "frame"),
            edge("zp", "z", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )


@pytest.mark.parametrize(
    "has_standardize", [True, False], ids=["with-standardize", "direct-model"]
)
def test_select_columns_after_time_feature_is_rejected_by_graph_check(
    has_standardize: bool,
) -> None:
    """`time_feature -> select_columns` 会在推理期跳过选列，保存期即拦截。"""
    graph = _time_then_select_graph(has_standardize=has_standardize)
    issues = check_graph(graph)
    assert any(
        issue.node_id == "c" and "选择数据列" in issue.message
        for issue in issues
    )
    structure_issues = check_graph_structure(graph)
    assert any(issue.node_id == "c" for issue in structure_issues)


@pytest.mark.parametrize(
    "has_standardize", [True, False], ids=["with-standardize", "direct-model"]
)
async def test_select_columns_after_time_feature_is_refused_at_publish(
    has_standardize: bool,
) -> None:
    """即使跳过图校验直接发布，`inspect_run` 也不得静默泄露被裁列或错位发布。"""
    graph = _time_then_select_graph(has_standardize=has_standardize)
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": linear_frame(120)}),
    )
    assert outcome.status == "succeeded", outcome.error_text
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable is False
    assert "列" in verdict.reason


def test_drop_missing_columns_after_time_feature_is_rejected() -> None:
    """按列删缺失同样不参与推理且改变列集，不可放在可服务步骤之后。"""
    graph = PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("t", "time_feature", parts=["hour"]),
            node("d", "drop_missing", axis="col", max_null_ratio=0.5),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("st", "s", "frame", "t", "frame"),
            edge("td", "t", "frame", "d", "frame"),
            edge("dp", "d", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    issues = check_graph(graph)
    assert any(issue.node_id == "d" for issue in issues)


async def test_select_columns_before_time_feature_publishes_and_predicts() -> (
    None
):
    """前置 `select_columns -> time_feature -> standardize` 契约一致可推理。"""
    graph = PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("c", "select_columns", columns=["温度", "能耗"]),
            node("t", "time_feature", parts=["hour"]),
            node("z", "standardize"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sc", "s", "frame", "c", "frame"),
            edge("ct", "c", "frame", "t", "frame"),
            edge("tz", "t", "frame", "z", "frame"),
            edge("zp", "z", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    assert check_graph(graph) == []
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": linear_frame(120)}),
    )
    assert outcome.status == "succeeded", outcome.error_text
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable is True, verdict.reason
    assert [col.key for col in verdict.entry_columns] == ["温度"]
    got = compile_model(verdict.serving).predict([25.0], SAMPLE_MOMENT)
    assert got is not None


async def test_fill_missing_before_time_feature_applies_frozen_defaults() -> (
    None
):
    """链首 `fill_missing -> time_feature` 遵守 ADR-0010 且线上缺值可填充。"""
    graph = PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node(
                "f",
                "fill_missing",
                strategy="constant",
                value=7.0,
                columns=["温度"],
            ),
            node("t", "time_feature", parts=["hour"]),
            node("z", "standardize"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sf", "s", "frame", "f", "frame"),
            edge("ft", "f", "frame", "t", "frame"),
            edge("tz", "t", "frame", "z", "frame"),
            edge("zp", "z", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    assert check_graph(graph) == []
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": linear_frame(120)}),
    )
    assert outcome.status == "succeeded", outcome.error_text
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable is True, verdict.reason
    temp_input = verdict.signature["inputs"][0]
    assert temp_input["is_required"] is False
    assert temp_input["default_on_missing"] == 7.0
    compiled = compile_model(verdict.serving)
    assert compiled.predict([None, 430.0], SAMPLE_MOMENT) == pytest.approx(
        1309.0, rel=1e-4
    )
    assert compiled.predict([25.0, None], SAMPLE_MOMENT) is None


def test_one_hot_before_fill_missing_is_allowed_by_graph_check() -> None:
    """`one_hot -> fill_missing` 是合法训练预处理顺序，不应被图校验拒绝。"""
    graph = PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗", "工况"],
            ),
            node("cat", "one_hot", columns=["工况"]),
            node("f", "fill_missing", strategy="median"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sc", "s", "frame", "cat", "frame"),
            edge("cf", "cat", "frame", "f", "frame"),
            edge("fp", "f", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    assert check_graph(graph) == []
    assert check_graph_structure(graph) == []


async def test_fill_missing_after_time_feature_matches_adr_0010() -> None:
    """`time_feature -> fill_missing` 允许训练且签名与推理一致不宣称缺省。"""
    graph = _time_then_fill_graph("time_feature", parts=["hour"])
    assert check_graph(graph) == []
    assert check_graph_structure(graph) == []
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": linear_frame(120)}),
    )
    assert outcome.status == "succeeded", outcome.error_text
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable is True, verdict.reason
    temp_input = verdict.signature["inputs"][0]
    assert temp_input["is_required"] is True
    assert temp_input.get("default_on_missing") is None
    compiled = compile_model(verdict.serving)
    assert compiled.predict([None, 430.0], SAMPLE_MOMENT) is None
    assert compiled.predict([25.0, 430.0], SAMPLE_MOMENT) is not None


@pytest.mark.parametrize(
    ("operator", "config"),
    [
        (
            "cast_type",
            {"columns": ["温度"], "to": "number", "on_error": "coerce"},
        ),
        (
            "column_math",
            {
                "left_column": "温度",
                "method": "divide",
                "constant": 2.0,
                "on_invalid": "null",
            },
        ),
        (
            "numeric_transform",
            {"columns": ["温度"], "method": "log", "on_invalid": "null"},
        ),
    ],
    ids=["cast-coerce", "column-math-null", "numeric-transform-null"],
)
def test_fill_missing_after_null_producing_step_remains_allowed(
    operator: str, config: dict[str, object]
) -> None:
    """会在推理期把非法值转为 null 的步骤之后允许接 `fill_missing`。"""
    graph = _time_then_fill_graph(operator, **config)
    assert check_graph(graph) == []


def test_eda_pipeline_without_model_allows_time_feature_select_columns() -> (
    None
):
    """无模型纯探索图不走推理链，不误伤 `time_feature -> select_columns`。"""
    graph = PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("t", "time_feature", parts=["hour"]),
            node("c", "select_columns", columns=["温度", "ts_hour"]),
            node("eda", "describe_stats"),
        ],
        edges=[
            edge("st", "s", "frame", "t", "frame"),
            edge("tc", "t", "frame", "c", "frame"),
            edge("ce", "c", "frame", "eda", "frame"),
        ],
    )
    assert check_graph(graph) == []


def test_seen_by_falls_back_to_flowed_when_io_has_no_frame_or_train() -> None:
    """历史或空 io 记录缺少 frame/train 端口时回落到上一步流出的列。"""
    empty = NodeRecord(preview={}, fitted=None, io={})
    assert _seen_by(empty, ["温度", "负荷"], "能耗") == ["温度", "负荷"]


@pytest.mark.parametrize(
    ("version", "fitted_time", "expected_missing"),
    [
        ("1.0", {}, None),
        ("2.0", {"tz_offset_minutes": 480}, None),
        ("2.1", {"tz_offset_minutes": 480}, 23.0),
        ("2.2", {"timezone": "Asia/Shanghai"}, 23.0),
    ],
    ids=["v1.0", "v2.0", "v2.1", "v2.2"],
)
def test_historical_serving_formats_preserve_frozen_missing_semantics(
    version: str,
    fitted_time: dict[str, object],
    expected_missing: float | None,
) -> None:
    """存量 1.0/2.0/2.1/2.2 工件严格保留冻结缺省与时区口径（ADR-0010/0013）。"""
    serving: dict[str, Any] = {
        "format_version": version,
        "task": "regression",
        "input_columns": ["x"],
        "entry_columns": [{"key": "x", "dtype": "number"}],
        "steps": [
            {
                "operator": "fill_missing",
                "config": {"strategy": "constant", "value": 7.0},
                "fitted": {"x": 7.0},
                "expected_input_columns": ["x"],
            },
            {
                "operator": "time_feature",
                "config": {"parts": ["hour"]},
                "fitted": fitted_time,
                "expected_input_columns": ["x"],
            },
            {
                "operator": "linear_regression",
                "config": {},
                "fitted": {
                    "coef": {"x": 2.0, "ts_hour": 1.0},
                    "intercept": 0.0,
                },
                "expected_input_columns": ["x", "ts_hour"],
            },
        ],
    }
    compiled = compile_model(serving)
    # 东八区 09:00：2*7 + 9 = 23.0
    got = compiled.predict([None], SAMPLE_MOMENT)
    if expected_missing is None:
        assert got is None
    else:
        assert got == pytest.approx(expected_missing)
