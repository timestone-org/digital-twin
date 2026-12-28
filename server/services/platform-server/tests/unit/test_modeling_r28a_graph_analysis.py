"""验证单趟图分析、成环遍历不变式、校验短路顺序及响应展示去重。"""

import uuid
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.stream import StreamGroup, StreamLike
from platform_server.apps.modeling.canvas_protocol import canvas_format
from platform_server.apps.modeling.crud.template import InstanceRecord
from platform_server.apps.modeling.errors import GraphInvalid
from platform_server.apps.modeling.models import ModelingPipeline, ModelingRun
from platform_server.apps.modeling.models.template import (
    ModelingInstance,
    ModelingTemplate,
)
from platform_server.apps.modeling.operators import (
    OperatorConfig,
    OperatorRegistryError,
    registry,
)
from platform_server.apps.modeling.schemas import (
    PipelineCreateIn,
    PipelineGraph,
    PipelineUpdateIn,
    RunStartIn,
)
from platform_server.apps.modeling.schemas.graph import GraphObservation
from platform_server.apps.modeling.schemas.template import (
    ModelingConfiguration,
    ModelingInstanceConfigureIn,
    ModelingInstanceCreateIn,
    ModelingTemplateCreateIn,
)
from platform_server.apps.modeling.services import (
    configuration,
    graph_check,
    graph_revision,
    graph_walk,
    instance_service,
    observation_outputs,
    pipeline_service,
    presenters,
    run_service,
    template_service,
)
from platform_server.apps.modeling.services.graph_walk import GraphAnalysis
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.run_service import RunContext
from unit.modeling_fakes import edge, linear_graph, node

NOW = datetime(2026, 12, 28, 0, 0, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(user_id="u1", name="测试人")  # 固定测试操作者


def _spy_config_validations(
    monkeypatch: pytest.MonkeyPatch, graph: PipelineGraph
) -> Counter[str]:
    """统计图中涉及算子配置模型的校验次数。Args: monkeypatch, graph。"""
    counts: Counter[str] = Counter()
    patched: set[type[OperatorConfig]] = set()
    for item in graph.nodes:
        if not registry.has(item.operator):
            continue
        model = registry.get(item.operator).CONFIG_MODEL
        if model in patched:
            continue
        patched.add(model)
        original = model.model_validate

        def make_wrapper(target: type[OperatorConfig], bound: Any) -> Any:
            """构造统计指定配置模型校验次数的包装函数。Args: target, bound。"""

            def wrapped(
                payload: object, *args: Any, **kwargs: Any
            ) -> OperatorConfig:
                """记录一次配置模型校验并转发。Args: payload, args, kwargs。"""
                counts[target.__name__] += 1
                return cast("OperatorConfig", bound(payload, *args, **kwargs))

            return wrapped

        monkeypatch.setattr(
            model, "model_validate", make_wrapper(model, original)
        )
    return counts


def _spy_pipeline_graph_validate(
    monkeypatch: pytest.MonkeyPatch,
) -> list[object]:
    """记录计算图模型反序列化调用次数。Args: monkeypatch。"""
    calls: list[object] = []
    original = PipelineGraph.model_validate

    def wrapped(payload: object, *args: Any, **kwargs: Any) -> PipelineGraph:
        """记录反序列化调用并转发给原始方法。Args: payload, args, kwargs。"""
        calls.append(payload)
        return original(payload, *args, **kwargs)

    monkeypatch.setattr(PipelineGraph, "model_validate", wrapped)
    return calls


def _spy_flow_and_topo(monkeypatch: pytest.MonkeyPatch) -> Counter[str]:
    """统计列流推算与拓扑排序函数的调用次数。Args: monkeypatch。"""
    counts: Counter[str] = Counter()
    real_flow = graph_walk.column_flow
    real_topo = graph_walk.topological_order

    def counting_flow(
        target: PipelineGraph,
        nodes: Any,
        *,
        analysis: GraphAnalysis | None = None,
    ) -> Any:
        """统计列流推算调用次数并转发。Args: target, nodes, analysis。"""
        counts["flow"] += 1
        return real_flow(target, nodes, analysis=analysis)

    def counting_topo(
        target: PipelineGraph, *, precedes: Any = None
    ) -> list[str]:
        """统计拓扑排序调用次数并转发。Args: target, precedes。"""
        counts["topo"] += 1
        return real_topo(target, precedes=precedes)

    monkeypatch.setattr(graph_walk, "column_flow", counting_flow)
    monkeypatch.setattr(graph_walk, "topological_order", counting_topo)
    return counts


def _async_returning(value: object) -> Callable[..., Any]:
    """构造始终异步返回固定值的测试桩函数。Args: value。"""

    async def stub(*args: object, **kwargs: object) -> object:
        """忽略输入参数并返回预设结果。Args: args, kwargs。"""
        del args, kwargs
        return value

    return stub


def _noop(*args: object, **kwargs: object) -> None:
    """忽略所有参数的空操作函数。Args: args, kwargs。"""
    del args, kwargs


def _json_dump(model: Any) -> dict[str, Any]:
    """将响应模型序列化为 JSON 字典以便精确比对。Args: model。"""
    return cast("dict[str, Any]", model.model_dump(mode="json"))


def _cyclic_graph() -> PipelineGraph:
    """构造同时包含无环前缀与有环分支的测试计算图。"""
    return PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "能耗"],
            ),
            node("r", "fill_missing"),
            node("a", "fill_missing"),
            node("b", "fill_missing"),
            node("c", "standardize"),
        ],
        edges=[
            edge("sr", "s", "frame", "r", "frame"),
            edge("ab", "a", "frame", "b", "frame"),
            edge("ba", "b", "frame", "a", "frame"),
            edge("bc", "b", "frame", "c", "frame"),
        ],
    )


def _sample_pipeline(graph: PipelineGraph) -> ModelingPipeline:
    """构造内存中的工作流持久记录样例。Args: graph。"""
    return ModelingPipeline(
        id=uuid.uuid4(),
        code="pipe-r28a",
        name="回归工作流",
        description="说明",
        folder_id=None,
        graph_json=graph.model_dump(),
        source_table_codes=["energy_h"],
        created_by="u1",
        created_by_name="测试人",
        created_at=NOW,
        updated_at=NOW,
    )


def _sample_template(
    graph: PipelineGraph, pipeline_id: uuid.UUID
) -> ModelingTemplate:
    """构造内存中的建模模板持久记录样例。Args: graph, pipeline_id。"""
    return ModelingTemplate(
        id=uuid.uuid4(),
        pipeline_id=pipeline_id,
        code="template-r28a",
        name="回归模板",
        description="说明",
        version=1,
        graph_json=graph.model_dump(mode="json"),
        is_enabled=True,
        created_by="u1",
        created_by_name="测试人",
        created_at=NOW,
        updated_at=NOW,
    )


def _sample_instance_record(graph: PipelineGraph) -> InstanceRecord:
    """构造内存中的模型实例组合记录样例。Args: graph。"""
    pipeline = _sample_pipeline(graph)
    template = _sample_template(graph, pipeline.id)
    instance = ModelingInstance(
        id=pipeline.id,
        template_id=template.id,
        revision=2,
        archived_at=None,
        created_at=NOW,
        updated_at=NOW,
    )
    return InstanceRecord(
        instance=instance,
        pipeline=pipeline,
        template=template,
        latest_run=None,
        latest_model_version_id=None,
    )


def _sample_run(pipeline_id: uuid.UUID, graph: PipelineGraph) -> ModelingRun:
    """构造内存中的运行持久记录样例。Args: pipeline_id, graph。"""
    return ModelingRun(
        id=uuid.uuid4(),
        pipeline_id=pipeline_id,
        status="pending",
        graph_snapshot=graph_revision.frozen_graph(graph).model_dump(
            mode="json"
        ),
        trigger="manual",
        is_keeping_frames=False,
        auto_publish=False,
        publication_status="pending",
        publication_expected_revision=0,
        publication_deployment_id=None,
        source_truncated=False,
        created_by="u1",
        created_by_name="测试人",
        created_at=NOW,
    )


class _DummySession:
    """仅提供空刷盘方法的测试异步会话替身。"""

    def __init__(self) -> None:
        """初始化提交后回调存储。"""
        self.info: dict[str, object] = {}

    async def flush(self) -> None:
        """空操作模拟数据库刷盘。"""


def test_check_result_runs_single_pass_validation_flow_and_topo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证图校验接口单趟解析配置、推算列流与拓扑排序各仅执行一次。

    Args: monkeypatch。
    """
    graph = linear_graph()
    graph.format_version = "1.1"
    graph.observations = [
        GraphObservation(
            id="obs1",
            source_node="e",
            source_port="metrics",
            kind="residual_histogram",
        )
    ]
    config_counts = _spy_config_validations(monkeypatch, graph)
    walk_counts = _spy_flow_and_topo(monkeypatch)

    result = pipeline_service.check_result(graph)

    assert result.is_valid
    assert result.computation_key
    assert walk_counts["flow"] == 1
    assert walk_counts["topo"] == 1
    assert sum(config_counts.values()) == len(graph.nodes)
    assert all(count == 1 for count in config_counts.values())


def test_check_result_on_invalid_and_unknown_nodes_still_validates_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证含无效参数与未知算子的校验保持单次配置解析。Args: monkeypatch。"""
    graph = PipelineGraph(
        nodes=[
            node("bad_split", "split_dataset"),
            node("ghost", "unknown_operator"),
            node("fill", "fill_missing"),
        ],
        edges=[edge("e1", "ghost", "frame", "fill", "frame")],
    )
    config_counts = _spy_config_validations(monkeypatch, graph)
    walk_counts = _spy_flow_and_topo(monkeypatch)

    result = pipeline_service.check_result(graph)

    assert not result.is_valid
    assert result.computation_key == ""
    assert walk_counts["flow"] == 1
    assert walk_counts["topo"] == 1
    assert sum(config_counts.values()) == 2
    assert graph_revision.draft_computation_key(graph) == ""

    analysis = GraphAnalysis(graph)
    assert analysis.graph is graph
    with pytest.raises(ValidationError):
        analysis.require_config(0)
    with pytest.raises(OperatorRegistryError):
        analysis.require_config(1)
    with pytest.raises(TypeError):
        cast("dict[str, object]", analysis.nodes)["x"] = graph.nodes[0]
    with pytest.raises(TypeError):
        cast("dict[str, object]", analysis.flow)["x"] = None


def test_cyclic_graph_preserves_walk_order_vs_topo_order_semantics() -> None:
    """验证成环图在列流推算与观察输出上保持声明序与拓扑序差异不变式。"""
    graph = _cyclic_graph()
    nodes = graph.node_by_id()
    analysis = GraphAnalysis(graph)

    assert analysis.topo_order == ("s", "r")
    assert analysis.walk_order == ("s", "r", "a", "b", "c")

    standalone_flow = graph_walk.column_flow(graph, nodes)
    shared_flow = graph_walk.column_flow(graph, nodes, analysis=analysis)
    assert standalone_flow == shared_flow == dict(analysis.flow)
    assert set(standalone_flow) == {"s", "r", "a", "b", "c"}
    assert standalone_flow["r"].inputs["frame"] == ("温度", "能耗")
    assert standalone_flow["a"].inputs["frame"] is None

    standalone_outputs = observation_outputs.observation_outputs(graph)
    shared_outputs = observation_outputs.observation_outputs(
        graph, analysis=analysis
    )
    assert standalone_outputs == shared_outputs
    assert set(shared_outputs) == {"s", "r"}
    assert graph_walk.known_columns_by_node(
        graph, nodes
    ) == graph_walk.known_columns_by_node(graph, nodes, analysis=analysis)
    assert graph_walk.known_keys_by_node(
        graph, nodes
    ) == graph_walk.known_keys_by_node(graph, nodes, analysis=analysis)

    checked = pipeline_service.check_result(graph)
    assert not checked.is_valid
    assert any("环" in item.message for item in checked.issues)
    assert set(checked.observation_outputs) == {"s", "r"}
    assert set(checked.known_columns) == {"s", "r", "a", "b", "c"}


def test_check_graph_preserves_short_circuit_error_order() -> None:
    """验证图校验在节点和连线错误处按既有顺序短路。"""
    both_graph = linear_graph()
    both_graph.nodes[3].config = {}
    both_graph.nodes[1].config = {"columns": ["不存在"]}
    both_graph.edges[0] = edge("e1", "s", "missing_port", "f", "frame")

    shared_both = graph_check.check_graph(
        both_graph, analysis=GraphAnalysis(both_graph)
    )
    assert graph_check.check_graph(both_graph) == shared_both
    assert [issue.message for issue in shared_both] == [
        "参数「目标列」是必填的",
        "这条连线接在一个不存在的端口上",
    ]

    edge_graph = linear_graph()
    edge_graph.nodes[1].config = {"columns": ["不存在"]}
    edge_graph.edges[0] = edge("e1", "s", "missing_port", "f", "frame")
    edge_graph.edges = [item for item in edge_graph.edges if item.id != "e5"]

    shared_edge = graph_check.check_graph(
        edge_graph, analysis=GraphAnalysis(edge_graph)
    )
    assert graph_check.check_graph(edge_graph) == shared_edge
    assert [issue.message for issue in shared_edge] == [
        "这条连线接在一个不存在的端口上"
    ]


def test_duplicate_node_ids_validate_each_position_independently() -> None:
    """验证节点标识重复时各位置节点的配置独立校验且列流推算不崩溃。"""
    graph = PipelineGraph(
        nodes=[node("dup", "split_dataset"), node("dup", "fill_missing")]
    )
    analysis = GraphAnalysis(graph)
    issues = graph_check.check_graph(graph, analysis=analysis)
    assert [issue.message for issue in issues] == [
        "参数「目标列」是必填的",
        "节点 id 重复",
    ]
    assert analysis.walk_order == ("dup", "dup")
    assert set(analysis.flow) == {"dup"}


def test_check_graph_structure_skips_config_validation_and_runs_topo_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证结构校验不触发参数校验且拓扑排序仅执行一次。Args: monkeypatch。"""
    graph = linear_graph()
    graph.nodes[3].config = {}
    config_counts = _spy_config_validations(monkeypatch, graph)
    walk_counts = _spy_flow_and_topo(monkeypatch)

    assert graph_check.check_graph_structure(graph) == []
    assert sum(config_counts.values()) == 0
    assert walk_counts["topo"] == 1


def test_require_template_graph_and_configure_graph_use_frozen_graph_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模板图校验与配置复用冻结规范化且仅单次解析。Args: monkeypatch。"""
    graph = linear_graph()
    config_counts = _spy_config_validations(monkeypatch, graph)
    normalized = configuration.require_template_graph(graph)
    assert normalized == graph_revision.frozen_graph(graph)
    assert sum(config_counts.values()) == len(graph.nodes) * 2

    config_counts.clear()
    with_task_graph, task = configuration.validate_template_graph(graph)
    assert with_task_graph == normalized
    assert task == "regression"
    assert sum(config_counts.values()) == len(graph.nodes)

    payload = ModelingConfiguration(
        nodes={item.id: dict(item.config) for item in graph.nodes}
    )
    assert configuration.configure_graph(graph, payload) == normalized
    configured, configured_task = configuration.configure_graph_with_task(
        graph, payload
    )
    assert configured == normalized
    assert configured_task == "regression"

    with pytest.raises(GraphInvalid):
        configuration.configure_graph_with_task(
            graph, ModelingConfiguration(nodes={"s": {}})
        )
    broken = linear_graph()
    broken.nodes[3].config = {}
    with pytest.raises(GraphInvalid):
        configuration.validate_template_graph(broken)


def test_presenters_reuse_parsed_graph_with_byte_identical_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证各展示器传入图对象时跳过重复解析且输出一致。Args: monkeypatch。"""
    graph = linear_graph()
    pipeline = _sample_pipeline(graph)
    frozen = graph_revision.frozen_graph(graph)
    run = _sample_run(pipeline.id, graph)
    template = _sample_template(frozen, pipeline.id)
    record = _sample_instance_record(frozen)

    for version in (None, "1.1"):
        with canvas_format(version):
            expected_pipe = _json_dump(presenters.to_pipeline_out(pipeline))
            expected_run = _json_dump(presenters.to_run_out(run, []))
            calls = _spy_pipeline_graph_validate(monkeypatch)
            reused_pipe = presenters.to_pipeline_out(pipeline, graph=graph)
            reused_run = presenters.to_run_out(run, [], graph=frozen)
            assert _json_dump(reused_pipe) == expected_pipe
            assert _json_dump(reused_run) == expected_run
            assert len(calls) == 0

    expected_template = _json_dump(template_service.to_template(template))
    expected_instance = _json_dump(instance_service.to_instance(record))
    validate_calls = _spy_pipeline_graph_validate(monkeypatch)
    task_calls = 0
    real_task = configuration.model_task_of

    def counting_task(target: PipelineGraph) -> Any:
        """统计任务识别函数调用次数并转发。Args: target。"""
        nonlocal task_calls
        task_calls += 1
        return real_task(target)

    monkeypatch.setattr(template_service, "model_task_of", counting_task)
    monkeypatch.setattr(instance_service, "model_task_of", counting_task)

    reused_template = template_service.to_template(
        template, graph=frozen, task="regression"
    )
    reused_instance = instance_service.to_instance(
        record, graph=frozen, task="regression"
    )
    assert _json_dump(reused_template) == expected_template
    assert _json_dump(reused_instance) == expected_instance
    assert len(validate_calls) == 0
    assert task_calls == 0

    template_only = template_service.to_template(template, graph=frozen)
    instance_only = instance_service.to_instance(record, graph=frozen)
    assert _json_dump(template_only) == expected_template
    assert _json_dump(instance_only) == expected_instance
    assert len(validate_calls) == 0
    assert task_calls == 2


async def test_pipeline_create_and_update_skip_redundant_graph_parse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建和更新工作流时直接复用内存图对象而不重复解析持久化文档。

    Args: monkeypatch。
    """
    graph = linear_graph()
    stored: list[ModelingPipeline] = []

    def fake_add(
        session: AsyncSession, row: ModelingPipeline
    ) -> ModelingPipeline:
        """补齐时间戳并返回新增工作流对象。Args: session, row。"""
        del session
        row.id = uuid.uuid4()
        row.created_at = NOW
        row.updated_at = NOW
        stored.append(row)
        return row

    async def fake_lock(
        session: AsyncSession, pipeline_id: uuid.UUID
    ) -> ModelingPipeline:
        """返回先前创建的工作流记录。Args: session, pipeline_id。"""
        del session, pipeline_id
        return stored[0]

    monkeypatch.setattr(
        pipeline_service.pipeline_crud, "get_by_code", _async_returning(None)
    )
    monkeypatch.setattr(pipeline_service.pipeline_crud, "add", fake_add)
    monkeypatch.setattr(pipeline_service.pipeline_crud, "lock", fake_lock)
    monkeypatch.setattr(
        pipeline_service.instances, "get", _async_returning(None)
    )

    validate_calls = _spy_pipeline_graph_validate(monkeypatch)
    session = cast("AsyncSession", _DummySession())

    created = await pipeline_service.create_pipeline(
        session,
        payload=PipelineCreateIn(code="p-create", name="新建", graph=graph),
        actor=ACTOR,
    )
    updated = await pipeline_service.update_pipeline(
        session,
        pipeline_id=created.id,
        payload=PipelineUpdateIn(name="改名", graph=graph),
    )

    assert len(validate_calls) == 0
    assert created.graph == graph
    assert updated.graph == graph
    assert updated.name == "改名"


async def test_run_start_reuses_analysis_and_frozen_graph(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发起运行时单趟校验并直接复用冻结图生成运行响应。

    Args: monkeypatch。
    """
    graph = linear_graph()
    pipeline = _sample_pipeline(graph)
    created_runs: list[ModelingRun] = []

    async def fake_add_active(
        session: AsyncSession, row: ModelingRun
    ) -> ModelingRun:
        """保存新建运行记录并补齐标识与创建时间。Args: session, row。"""
        del session
        row.id = uuid.uuid4()
        row.created_at = NOW
        row.source_truncated = False
        created_runs.append(row)
        return row

    async def fake_get_run_row(
        session: AsyncSession, run_id: uuid.UUID
    ) -> ModelingRun:
        """返回刚创建的运行记录。Args: session, run_id。"""
        del session, run_id
        return created_runs[0]

    none_async = _async_returning(None)
    empty_items = _async_returning([])
    empty_ids: set[uuid.UUID] = set()
    empty_versions: dict[uuid.UUID, uuid.UUID] = {}
    patch = monkeypatch.setattr
    patch(run_service.pipeline_crud, "lock", _async_returning(pipeline))
    patch(run_service, "require_pipeline", _async_returning(pipeline))
    patch(run_service.run_crud, "pending_publication_of", none_async)
    patch(run_service, "require_active_instance", none_async)
    patch(run_service.deployment_crud, "for_pipeline", empty_items)
    patch(run_service.run_crud, "add_active", fake_add_active)
    patch(run_service.run_crud, "get", fake_get_run_row)
    patch(run_service.node_run_crud, "list_by_run", empty_items)
    patch(run_service.query_crud, "instance_ids", _async_returning(empty_ids))
    patch(
        run_service.query_crud,
        "published_versions",
        _async_returning(empty_versions),
    )

    config_counts = _spy_config_validations(monkeypatch, graph)
    validate_calls = _spy_pipeline_graph_validate(monkeypatch)
    result = await run_service.start_run(
        cast("AsyncSession", _DummySession()),
        pipeline_id=pipeline.id,
        payload=RunStartIn(),
        context=RunContext(
            actor=ACTOR,
            stream=cast("StreamLike", object()),
            target=StreamGroup(
                stream="modeling:runs",
                group="modeling-workers",
                consumer="worker-1",
            ),
            now=NOW,
        ),
    )

    assert len(validate_calls) == 1
    assert sum(config_counts.values()) == len(graph.nodes)
    assert result.graph == graph_revision.frozen_graph(graph)


async def test_template_and_instance_services_reuse_validated_graph_and_task(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布模板与配置实例避免重复解析图和任务。Args: monkeypatch。"""
    graph = linear_graph()
    frozen = graph_revision.frozen_graph(graph)
    pipeline = _sample_pipeline(graph)
    record = _sample_instance_record(frozen)

    def fake_add_template(
        session: AsyncSession, row: ModelingTemplate
    ) -> ModelingTemplate:
        """补齐模板主键与时间戳。Args: session, row。"""
        del session
        row.id = uuid.uuid4()
        row.is_enabled = True
        row.created_at = NOW
        row.updated_at = NOW
        return row

    def fake_add_pipeline(
        session: AsyncSession, row: ModelingPipeline
    ) -> ModelingPipeline:
        """补齐新建实例工作流标识。Args: session, row。"""
        del session
        row.id = record.pipeline.id
        return row

    none_async = _async_returning(None)
    record_async = _async_returning(record)
    patch = monkeypatch.setattr
    patch(template_service, "lock_pipeline", _async_returning(pipeline))
    patch(template_service.templates, "next_version", _async_returning(1))
    patch(template_service.templates, "add", fake_add_template)
    patch(template_service, "record_audit", _noop)
    patch(instance_service.templates, "lock", _async_returning(record.template))
    patch(instance_service.pipeline_crud, "add", fake_add_pipeline)
    patch(instance_service.instances, "add", _noop)
    patch(instance_service, "record_audit", _noop)
    patch(instance_service, "require_instance", record_async)
    patch(instance_service, "lock_instance", record_async)
    patch(instance_service, "require_active_instance", none_async)
    patch(instance_service.run_crud, "active_of", none_async)

    session = cast("AsyncSession", _DummySession())
    validate_calls = _spy_pipeline_graph_validate(monkeypatch)
    created_template = await template_service.create_template(
        session,
        ModelingTemplateCreateIn(pipeline_id=pipeline.id, name="新模板"),
        ACTOR,
    )
    assert created_template.task == "regression"
    assert len(validate_calls) == 1

    config_payload = ModelingConfiguration(
        nodes={item.id: dict(item.config) for item in frozen.nodes}
    )
    validate_calls.clear()
    created_instance = await instance_service.create_instance(
        session,
        ModelingInstanceCreateIn(
            template_id=record.template.id,
            code="instance-1",
            name="实例一",
            configuration=config_payload,
        ),
        ACTOR,
    )
    assert created_instance.task == "regression"
    assert len(validate_calls) == 1

    validate_calls.clear()
    created_default = await instance_service.create_instance(
        session,
        ModelingInstanceCreateIn(
            template_id=record.template.id, code="instance-2", name="实例二"
        ),
        ACTOR,
    )
    assert created_default.task == "regression"
    assert len(validate_calls) == 1

    validate_calls.clear()
    configured_instance = await instance_service.configure_instance(
        session,
        record.instance.id,
        ModelingInstanceConfigureIn(
            expected_revision=record.instance.revision,
            configuration=config_payload,
        ),
        ACTOR,
    )
    assert configured_instance.task == "regression"
    assert len(validate_calls) == 1


async def test_instance_get_configuration_parses_current_graph_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证查询实例当前及历史配置时仅解析一次当前计算图。Args: monkeypatch。"""
    frozen = graph_revision.frozen_graph(linear_graph())
    record = _sample_instance_record(frozen)
    run = _sample_run(record.instance.id, frozen)

    monkeypatch.setattr(
        instance_service, "require_instance", _async_returning(record)
    )
    monkeypatch.setattr(instance_service.run_crud, "get", _async_returning(run))

    validate_calls = _spy_pipeline_graph_validate(monkeypatch)
    session = cast("AsyncSession", _DummySession())

    current_out = await instance_service.get_configuration(
        session, record.instance.id
    )
    assert current_out.instance is not None
    assert current_out.instance.task == "regression"
    assert len(validate_calls) == 1

    validate_calls.clear()
    historical_out = await instance_service.get_configuration(
        session, record.instance.id, run_id=run.id
    )
    assert historical_out.instance is not None
    assert historical_out.instance.task == "regression"
    assert len(validate_calls) == 2
