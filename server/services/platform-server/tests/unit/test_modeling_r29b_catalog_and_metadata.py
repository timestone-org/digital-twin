"""验证算子与内置模板静态目录缓存及声明式算子元数据契约。"""

import uuid
from typing import Any, cast

import httpx
import pytest
from fastapi import FastAPI
from pydantic import Field, TypeAdapter

from lib.auth import CallerContext
from lib.errors.handlers import register_exception_handlers
from lib.web import PageParams
from platform_server.apps.modeling import protocols
from platform_server.apps.modeling.api import (
    modeling_builtin_templates,
    modeling_operators,
)
from platform_server.apps.modeling.canvas_protocol import canvas_format
from platform_server.apps.modeling.catalog import MODELING_VIEW
from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
    CHANNEL_JSON,
    CONTRACT_FRAME,
    SERVING_CHANNELS,
    OperatorBase,
    OperatorConfig,
    OperatorRegistry,
    OperatorRegistryError,
    PortSpec,
    PredictionPostprocess,
    cached_model_json_schema,
    observation_kinds,
    registry,
)
from platform_server.apps.modeling.operators import (
    base as operator_base,
)
from platform_server.apps.modeling.schemas.common import SearchText
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import (
    builtin_templates,
    configuration,
    observation_outputs,
)
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.graph_walk import source_table_codes
from platform_server.apps.modeling.services.observations import (
    graph_observation_kinds,
)
from platform_server.deps import get_caller
from unit.modeling_fakes import edge, linear_graph, node

EXPECTED_TRAINED_MODEL_OPERATORS = frozenset(  # 可训练模型算子集合
    {
        "classification_model",
        "regression_model",
        "linear_regression",
        "tree_regressor",
        "logistic_regression",
        "anomaly_model",
        "anomaly_distance",
    }
)
EXPECTED_NON_SERVING_COLUMN_CHANGERS = frozenset(  # 静态非推理改列算子集合
    {
        "select_columns",
        "group_aggregate",
        "key_join",
        "ledger_join",
        "concat_rows",
    }
)
EXPECTED_CATALOG_TIME_SOURCES = frozenset(  # 目录级时序观察白名单
    {
        "ledger_source",
        "bdm_source",
        "resample",
        "lag_feature",
        "rolling_feature",
    }
)
EXPECTED_DATAFLOW_TIME_SOURCES = frozenset(  # 数据流级时间索引产出来源
    {
        "ledger_source",
        "bdm_source",
        "hvac_shutdown_source",
        "hvac_startup_source",
        "hvac_startup_events",
        "resample",
    }
)


def _viewer_app() -> FastAPI:
    """构建挂载建模目录与内置模板路由的轻量测试应用。"""
    app = FastAPI()
    app.include_router(modeling_operators.router)
    app.include_router(modeling_builtin_templates.router)
    register_exception_handlers(app)
    caller = CallerContext(
        user_id=uuid.uuid4(),
        username="viewer",
        role="viewer",
        permissions=frozenset({MODELING_VIEW}),
    )
    app.dependency_overrides[get_caller] = lambda: caller
    return app


def test_cached_model_json_schema_reuses_and_spec_isolates_mutations() -> None:
    """验证原始模型 Schema 复用缓存且算子规格返回可变状态隔离副本。"""
    operator = registry.get("cyclic_time")
    raw_first = cached_model_json_schema(operator.CONFIG_MODEL)
    raw_second = cached_model_json_schema(operator.CONFIG_MODEL)
    assert raw_first is raw_second

    first_spec = operator.spec()
    first_spec.config_schema["properties"]["cycles"]["default"].append(
        "mutated"
    )
    first_spec.config_schema["injected"] = True

    second_spec = operator.spec()
    assert second_spec.config_schema["properties"]["cycles"]["default"] == [
        "day",
        "week",
    ]
    assert "injected" not in second_spec.config_schema
    assert "injected" not in cached_model_json_schema(operator.CONFIG_MODEL)

    graph = linear_graph()
    assert check_graph(graph) == []
    assert source_table_codes(graph) == ("energy_h",)


def test_registry_caches_catalog_dtos_and_invalidates_on_register() -> None:
    """验证算子注册表缓存只读 DTO 并在新算子登记时立即失效。"""
    canvas_first = registry.canvas_catalog()
    canvas_second = registry.canvas_catalog()
    assert canvas_first is canvas_second
    assert [item.code for item in canvas_first] == [
        spec.code for spec in registry.specs()
    ]

    catalog_first = registry.operator_catalog()
    catalog_second = registry.operator_catalog()
    assert catalog_first is catalog_second
    assert (
        registry.operator_out("ledger_source") is catalog_first["ledger_source"]
    )
    with pytest.raises(TypeError):
        cast("dict[str, Any]", catalog_first)["custom"] = catalog_first[
            "ledger_source"
        ]
    with pytest.raises(OperatorRegistryError, match="未知算子"):
        registry.operator_out("nonexistent_operator")

    class _SampleConfig(OperatorConfig):
        """用于验证注册表缓存失效的示例参数模型。"""

        columns: list[str] = Field(default_factory=lambda: ["a"], title="列")

    class _FirstOperator(OperatorBase):
        """首个测试注册算子。"""

        CODE = "sample_first"
        NAME = "首个样例"
        CATEGORY = "source"
        CONFIG_MODEL = _SampleConfig
        OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)

    class _SecondOperator(OperatorBase):
        """第二个测试注册算子。"""

        CODE = "sample_second"
        NAME = "次个样例"
        CATEGORY = "preprocess"
        INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)
        OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)

    fresh = OperatorRegistry()
    fresh.register(_FirstOperator)
    before_canvas = fresh.canvas_catalog()
    before_map = fresh.operator_catalog()
    assert [item.code for item in before_canvas] == ["sample_first"]
    assert set(before_map) == {"sample_first"}

    fresh.register(_SecondOperator)
    after_canvas = fresh.canvas_catalog()
    after_map = fresh.operator_catalog()
    assert after_canvas is not before_canvas
    assert after_map is not before_map
    assert [item.code for item in after_canvas] == [
        "sample_first",
        "sample_second",
    ]
    assert set(after_map) == {"sample_first", "sample_second"}


async def test_cached_catalog_preserves_dynamic_canvas_negotiation() -> None:
    """验证缓存画布算子目录在不同协议版本请求间动态协商观察字段。"""
    cached_entry = next(
        item
        for item in registry.canvas_catalog()
        if item.code == "ledger_source"
    )
    plain_entry = registry.operator_out("ledger_source")
    for version, should_include in (
        (None, False),
        ("1.0", False),
        ("1.1", True),
        ("1.0", False),
    ):
        with canvas_format(version):
            dumped_canvas = cached_entry.model_dump()
            dumped_plain = plain_entry.model_dump()
            assert ("observation_kinds" in dumped_canvas) is should_include
            assert "observation_kinds" not in dumped_plain

    app = _viewer_app()
    url = modeling_operators.router.prefix
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        legacy_response = await client.get(url)
        canvas_response = await client.get(
            url, headers={"X-Modeling-Canvas": "1.1"}
        )
        downgraded_response = await client.get(
            url, headers={"X-Modeling-Canvas": "1.0"}
        )

    assert legacy_response.status_code == 200
    assert canvas_response.status_code == 200
    assert downgraded_response.status_code == 200
    legacy_source = next(
        item
        for item in legacy_response.json()["data"]
        if item["code"] == "ledger_source"
    )
    canvas_source = next(
        item
        for item in canvas_response.json()["data"]
        if item["code"] == "ledger_source"
    )
    downgraded_source = next(
        item
        for item in downgraded_response.json()["data"]
        if item["code"] == "ledger_source"
    )
    assert "observation_kinds" not in legacy_source
    assert canvas_source["observation_kinds"] == {
        "frame": ["missing_rate", "time_series"]
    }
    assert "observation_kinds" not in downgraded_source


def test_describe_configuration_reuses_operator_out_safely() -> None:
    """验证配置描述复用缓存算子出参且重写引用时不修改缓存 Schema。"""
    graph = linear_graph()
    cached_before = repr(registry.operator_out("ledger_source").config_schema)
    first = configuration.describe_configuration(graph)
    second = configuration.describe_configuration(graph)
    assert first.nodes[0].operator is registry.operator_out("ledger_source")
    assert second.nodes[0].operator is first.nodes[0].operator
    assert (
        repr(registry.operator_out("ledger_source").config_schema)
        == cached_before
    )


async def test_builtin_templates_cache_and_preserve_search_text() -> None:
    """验证内置模板目录复用预构建出参、执行检索上限且保持通用检索词无上限。"""
    page_all = builtin_templates.list_templates(
        PageParams(page=1, size=200), None, "all"
    )
    page_again = builtin_templates.list_templates(
        PageParams(page=1, size=200), None, "all"
    )
    assert page_all.total == len(page_all.items)
    assert page_all.items[0] is page_again.items[0]

    filtered = builtin_templates.list_templates(
        PageParams(page=1, size=20), "cOp", "rule"
    )
    assert filtered.total == 1
    assert filtered.items[0].category == "rule"

    prediction = builtin_templates.list_templates(
        PageParams(page=1, size=200), None, "prediction"
    )
    assert "blank" not in {item.key for item in prediction.items}

    app = _viewer_app()
    url = modeling_builtin_templates.router.prefix
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        at_limit = await client.get(url, params={"q": "x" * 128})
        padded_limit = await client.get(
            url, params={"q": "  " + "x" * 128 + "  "}
        )
        blank_query = await client.get(url, params={"q": "   ", "size": 200})
        over_limit = await client.get(url, params={"q": "x" * 129})

    assert at_limit.status_code == 200
    assert padded_limit.status_code == 200
    assert blank_query.status_code == 200
    assert blank_query.json()["data"]["total"] == page_all.total
    assert over_limit.status_code == 400
    assert TypeAdapter(SearchText).validate_python("x" * 256) == "x" * 256


def test_serving_channels_share_single_protocol_source() -> None:
    """验证服务通道常量在协议层与算子层共用同一唯一真源对象。"""
    assert protocols.SERVING_CHANNELS == ("binary", "json")
    assert operator_base.SERVING_CHANNELS is protocols.SERVING_CHANNELS
    assert SERVING_CHANNELS is protocols.SERVING_CHANNELS
    assert CHANNEL_JSON == "json"
    assert CHANNEL_BINARY == "binary"


_SPECIAL_OBSERVATION_PORTS: dict[str, dict[str, list[str]]] = {  # 特殊算子图型
    "regression_metrics": {
        "metrics": ["prediction_scatter", "residual_histogram"]
    },
    "residual_analysis": {
        "metrics": ["prediction_scatter", "residual_histogram"]
    },
    "classification_metrics": {"metrics": ["confusion_matrix"]},
    "anomaly_model": {"metrics": ["anomaly_rate"]},
    "anomaly_distance": {"metrics": ["anomaly_rate"]},
    "correlation": {"frame": ["correlation_heatmap"]},
    "describe_stats": {"frame": ["quantile_box"]},
}


def _expected_observation_ports(
    code: str, operator: type[OperatorBase]
) -> dict[str, list[str]]:
    """按声明式算子元数据推导预期端口观察目录。Args: code, operator。"""
    if operator.PROVIDES_SPLIT_PLAN:
        return {
            "train": ["missing_rate", "time_series"],
            "test": ["missing_rate", "time_series"],
        }
    if code in EXPECTED_CATALOG_TIME_SOURCES:
        return {"frame": ["missing_rate", "time_series"]}
    if operator.CATEGORY in {"source", "preprocess", "feature"}:
        return {"frame": ["missing_rate"]}
    if operator.MODEL_TASK == "regression" or issubclass(
        operator, PredictionPostprocess
    ):
        return {"scored": ["prediction_scatter"]}
    return _SPECIAL_OBSERVATION_PORTS.get(code, {})


def test_observation_ports_and_checks_match_all_operators() -> None:
    """验证全部已注册算子的观察端口与血统判定与声明式元数据一致。"""
    for removed in ("SPLITS", "POSTPROCESSORS", "REGRESSORS", "CLASSIFIERS"):
        assert not hasattr(observation_kinds, removed)

    for code in registry.codes():
        operator = registry.get(code)
        assert operator.spec().observation_kinds == _expected_observation_ports(
            code, operator
        ), code

    graph = linear_graph()
    graph.nodes.append(node("post", "clamp_prediction"))
    graph.edges[-1] = edge("to_eval", "post", "scored", "e", "scored")
    graph.edges.append(edge("to_post", "m", "scored", "post", "scored"))
    kinds = graph_observation_kinds(graph)
    assert kinds["post"] == {"scored": ["prediction_scatter"]}
    assert kinds["e"] == {
        "metrics": ["prediction_scatter", "residual_histogram"]
    }

    graph.node_by_id()["m"].operator = "unregistered_model"
    assert graph_observation_kinds(graph)["post"] == {}
    assert graph_observation_kinds(graph)["e"] == {}

    classification_graph = linear_graph()
    classification_graph.node_by_id()["m"].operator = "classification_model"
    classification_graph.node_by_id()["e"].operator = "classification_metrics"
    assert graph_observation_kinds(classification_graph)["e"] == {
        "metrics": ["confusion_matrix"]
    }
    classification_graph.node_by_id()["m"].operator = "unregistered_classifier"
    assert graph_observation_kinds(classification_graph)["e"] == {}


def test_observation_outputs_tasks_and_time_source_separation() -> None:
    """验证观察输出的可训练任务集合一致性及两套时间来源语义隔离。"""
    trained_from_metadata = frozenset(
        code
        for code in registry.codes()
        if registry.get(code).MODEL_TASK in protocols.TRAINED_MODEL_TASKS
    )
    assert trained_from_metadata == EXPECTED_TRAINED_MODEL_OPERATORS

    dataflow_time_sources = cast(
        "set[str]", vars(observation_outputs)["_TIME_SOURCES"]
    )
    assert observation_kinds.TIME_SOURCES == EXPECTED_CATALOG_TIME_SOURCES
    assert dataflow_time_sources == EXPECTED_DATAFLOW_TIME_SOURCES
    assert dataflow_time_sources != observation_kinds.TIME_SOURCES

    regression_outputs = observation_outputs.observation_outputs(linear_graph())
    assert regression_outputs["m"]["scored"].has_time_index is True

    rules_graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="t", columns=["温度"]),
            node("r", "energy_rules", kind="hvac_compliance"),
        ],
        edges=[edge("e1", "s", "frame", "r", "frame")],
    )
    rules_outputs = observation_outputs.observation_outputs(rules_graph)
    assert rules_outputs["r"]["scored"].has_time_index is True

    hvac_graph = PipelineGraph(
        nodes=[
            node(
                "h",
                "hvac_startup_source",
                room_id="00000000-0000-0000-0000-000000000001",
            )
        ],
        edges=[],
    )
    hvac_outputs = observation_outputs.observation_outputs(hvac_graph)
    assert hvac_outputs["h"]["frame"].has_time_index is True
    assert "time_series" not in (
        registry.get("hvac_startup_source")
        .spec()
        .observation_kinds.get("frame", [])
    )


def test_changes_columns_without_serving_metadata_and_drop_missing_guard() -> (
    None
):
    """验证静态非推理改列声明精确覆盖五个算子并保留删缺列动态判定。"""
    declared = frozenset(
        code
        for code in registry.codes()
        if registry.get(code).CHANGES_COLUMNS_WITHOUT_SERVING
    )
    assert declared == EXPECTED_NON_SERVING_COLUMN_CHANGERS

    drop_col_graph = PipelineGraph(
        nodes=[
            node(
                "s", "ledger_source", table_code="t", columns=["温度", "能耗"]
            ),
            node("t", "time_feature", parts=["hour"]),
            node("d", "drop_missing", axis="col", max_null_ratio=0.5),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("e1", "s", "frame", "t", "frame"),
            edge("e2", "t", "frame", "d", "frame"),
            edge("e3", "d", "frame", "p", "frame"),
            edge("e4", "p", "train", "m", "train"),
            edge("e5", "p", "test", "m", "test"),
        ],
    )
    assert any(issue.node_id == "d" for issue in check_graph(drop_col_graph))

    drop_row_graph = PipelineGraph(
        nodes=[
            node(
                "s", "ledger_source", table_code="t", columns=["温度", "能耗"]
            ),
            node("t", "time_feature", parts=["hour"]),
            node("d", "drop_missing", axis="row", subset=["温度"]),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("e1", "s", "frame", "t", "frame"),
            edge("e2", "t", "frame", "d", "frame"),
            edge("e3", "d", "frame", "p", "frame"),
            edge("e4", "p", "train", "m", "train"),
            edge("e5", "p", "test", "m", "test"),
        ],
    )
    assert check_graph(drop_row_graph) == []

    group_after_time = PipelineGraph(
        nodes=[
            node(
                "s", "ledger_source", table_code="t", columns=["温度", "能耗"]
            ),
            node("t", "time_feature", parts=["hour"]),
            node(
                "g",
                "group_aggregate",
                group_columns=["ts_hour"],
                columns=["温度", "能耗"],
                agg="avg",
            ),
            node("p", "split_dataset", target_column="能耗_avg"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("e1", "s", "frame", "t", "frame"),
            edge("e2", "t", "frame", "g", "frame"),
            edge("e3", "g", "frame", "p", "frame"),
            edge("e4", "p", "train", "m", "train"),
            edge("e5", "p", "test", "m", "test"),
        ],
    )
    assert any(issue.node_id == "g" for issue in check_graph(group_after_time))
