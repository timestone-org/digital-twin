"""验证 R31a 迁移文档单趟分析、画布协商守卫与部署切换回滚契约。"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.canvas_protocol import canvas_format
from platform_server.apps.modeling.errors import (
    GraphInvalid,
    GraphRevisionConflict,
)
from platform_server.apps.modeling.management_errors import (
    DeploymentSwitchNotFound,
)
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingPipeline,
    ModelingRuleVersion,
    ModelVersion,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphObservation,
    PipelineGraph,
)
from platform_server.apps.modeling.schemas.management import (
    CursorListQuery,
    DeploymentRollbackIn,
)
from platform_server.apps.modeling.schemas.pipeline import PipelineOut
from platform_server.apps.modeling.schemas.transfer import (
    PipelineImportIn,
    PipelineTransferDocument,
    TransferOperator,
    TransferPipeline,
)
from platform_server.apps.modeling.services import (
    deployment_service,
    deployment_switch,
    graph_check,
    graph_revision,
    graph_walk,
    pipeline_service,
    pipeline_transfer,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from unit.modeling_fakes import linear_graph, node

NOW = datetime(2026, 12, 29, 3, 0, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(
    user_id="user-r31a", name="R31a测试", source_ip="127.0.0.1"
)  # 测试操作主体


class _StubSession:
    """支持异步刷新的轻量会话替身。"""

    async def flush(self) -> None:
        """空实现异步刷新。"""


def _as_session() -> AsyncSession:
    """构造异步会话测试替身。"""
    return cast("AsyncSession", _StubSession())


def _async_returning(value: object) -> Callable[..., Any]:
    """构造返回预设值的异步桩函数。Args: value。"""

    async def stub(*args: object, **kwargs: object) -> object:
        """返回预设值。Args: args, kwargs。"""
        del args, kwargs
        return value

    return stub


def _fail_async(label: str) -> Callable[..., Any]:
    """构造调用即失败的异步断言桩。Args: label。"""

    async def fail(*args: object, **kwargs: object) -> object:
        """断言该异步路径不应被触发。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError(f"unexpected call: {label}")

    return fail


def _fail_sync(label: str) -> Callable[..., Any]:
    """构造调用即失败的同步断言桩。Args: label。"""

    def fail(*args: object, **kwargs: object) -> object:
        """断言该同步路径不应被触发。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError(f"unexpected call: {label}")

    return fail


def _document(graph: PipelineGraph) -> PipelineTransferDocument:
    """构造与计算图算子集合一致的迁移文档。Args: graph。"""
    return PipelineTransferDocument(
        format_version="1.0",
        pipeline=TransferPipeline(code="wf-r31a", name="迁移测试", graph=graph),
        operators=[
            TransferOperator(
                operator=code, spec_version=registry.get(code).SPEC_VERSION
            )
            for code in sorted({item.operator for item in graph.nodes})
        ],
    )


def _rule_version(
    pipeline_id: uuid.UUID, version_number: int
) -> ModelingRuleVersion:
    """构造测试用规则版本 ORM 实例。Args: pipeline_id, version_number。"""
    return ModelingRuleVersion(
        id=uuid.uuid4(),
        pipeline_id=pipeline_id,
        run_id=uuid.uuid4(),
        version=version_number,
        name=f"规则版本-{version_number}",
        algo="energy_rules",
        task="rule_calculation",
        servable=True,
        serving_channel="json",
        unservable_reason=None,
        serving_json={},
        feature_keys=["能耗", "产量"],
        signature_json={},
        target_key=None,
        metrics_json={},
        fingerprint_json={},
        description=None,
        folder_id=None,
        archived_at=None,
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
        created_at=NOW,
    )


def test_inspect_document_runs_structure_and_config_validation_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证迁移文档预检单趟完成结构、配置与观察输出推导。

    Args: monkeypatch。
    """
    counts = {"structure": 0, "topo": 0, "obs": 0}
    validate_calls: dict[str, int] = {}
    original_structure = pipeline_transfer.check_graph_structure
    original_topo = graph_walk.topological_order
    original_obs = pipeline_transfer.observation_outputs

    def counting_structure(
        graph: PipelineGraph, *, analysis: Any = None
    ) -> list[graph_check.GraphIssue]:
        """统计图结构校验调用次数。Args: graph, analysis。"""
        counts["structure"] += 1
        return original_structure(graph, analysis=analysis)

    def counting_topo(graph: PipelineGraph, **kwargs: Any) -> list[str]:
        """统计拓扑排序调用次数。Args: graph, kwargs。"""
        counts["topo"] += 1
        return original_topo(graph, **kwargs)

    def counting_obs(graph: PipelineGraph, *, analysis: Any = None) -> Any:
        """统计观察输出推导调用次数。Args: graph, analysis。"""
        counts["obs"] += 1
        return original_obs(graph, analysis=analysis)

    graph = linear_graph()
    graph.format_version = "1.1"
    graph.observations = [
        GraphObservation(
            id="ts_obs",
            kind="time_series",
            source_node="s",
            source_port="frame",
            columns=["温度"],
        )
    ]
    for model_cls in {
        registry.get(item.operator).CONFIG_MODEL for item in graph.nodes
    }:
        original_validate = model_cls.model_validate

        def make_spy(name: str, real_validate: Callable[..., Any]) -> Any:
            """构造统计配置模型校验次数的类方法替身。

            Args: name, real_validate。
            """

            def spy(
                _cls: type[Any], raw: Any, *args: Any, **kwargs: Any
            ) -> Any:
                """记录配置校验次数并委托原始校验。

                Args: _cls, raw, args, kwargs。
                """
                validate_calls[name] = validate_calls.get(name, 0) + 1
                return real_validate(raw, *args, **kwargs)

            return classmethod(spy)

        monkeypatch.setattr(
            model_cls,
            "model_validate",
            make_spy(model_cls.__name__, original_validate),
        )

    monkeypatch.setattr(
        pipeline_transfer, "check_graph_structure", counting_structure
    )
    monkeypatch.setattr(graph_walk, "topological_order", counting_topo)
    monkeypatch.setattr(pipeline_transfer, "observation_outputs", counting_obs)

    checked = pipeline_transfer.inspect_document(_document(graph))
    assert checked.can_import is True
    assert counts == {"structure": 1, "topo": 1, "obs": 1}
    assert sum(validate_calls.values()) == len(graph.nodes)

    assert graph_check.check_graph_config(PipelineGraph()) == []
    bad_col_graph = linear_graph()
    bad_col_graph.node_by_id()["f"].config = {"columns": ["不存在列"]}
    col_issues = graph_check.check_graph_config(bad_col_graph)
    assert len(col_issues) == 1
    assert "不存在列" in col_issues[0].message


async def test_import_pipeline_skips_preview_warnings_and_preserves_blocks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证正式导入跳过预览告警且保留全部错误拦截与创建路径。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        pipeline_transfer,
        "_unconfirmed_time_columns",
        _fail_sync("_unconfirmed_time_columns"),
    )
    monkeypatch.setattr(
        pipeline_transfer,
        "check_graph_config",
        _fail_sync("check_graph_config"),
    )
    graph = linear_graph()
    graph.format_version = "1.1"
    graph.observations = [
        GraphObservation(
            id="ts_obs",
            kind="time_series",
            source_node="s",
            source_port="frame",
            columns=["温度"],
        )
    ]
    doc = _document(graph)
    doc.operators[0].spec_version = "0.1"
    created_payloads: list[Any] = []
    expected_out = PipelineOut(
        id=uuid.uuid4(),
        code="imported",
        name="导入结果",
        description=None,
        folder_id=None,
        node_count=len(graph.nodes),
        source_table_codes=["energy"],
        graph=graph,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )

    async def fake_create(
        _session: AsyncSession, *, payload: Any, actor: Actor
    ) -> PipelineOut:
        """捕获创建载荷并返回预设流水线响应。Args: _session, payload, actor。"""
        assert actor == ACTOR
        created_payloads.append(payload)
        return expected_out

    monkeypatch.setattr(pipeline_service, "create_pipeline", fake_create)
    imported = await pipeline_transfer.import_pipeline(
        _as_session(),
        PipelineImportIn(document=doc, code="imported", name="导入结果"),
        ACTOR,
    )
    assert imported == expected_out

    await pipeline_transfer.import_pipeline(
        _as_session(),
        PipelineImportIn(
            document=_document(PipelineGraph()), code="blank", name="空白导入"
        ),
        ACTOR,
    )
    assert len(created_payloads) == 2

    bad_doc = _document(
        PipelineGraph(
            nodes=[node("s", "ledger_source", table_code="energy", extra_bad=1)]
        )
    )
    with pytest.raises(GraphInvalid, match="未知参数"):
        await pipeline_transfer.import_pipeline(
            _as_session(),
            PipelineImportIn(document=bad_doc, code="bad", name="非法导入"),
            ACTOR,
        )

    dup_edge_graph = linear_graph()
    dup_edge_graph.edges.append(
        GraphEdge(
            id=dup_edge_graph.edges[0].id,
            from_node="s",
            from_port="frame",
            to_node="f",
            to_port="frame",
        )
    )
    with pytest.raises(GraphInvalid, match="连线 id 重复"):
        await pipeline_transfer.import_pipeline(
            _as_session(),
            PipelineImportIn(
                document=_document(dup_edge_graph),
                code="dup-edge",
                name="重边",
            ),
            ACTOR,
        )


async def test_export_pipeline_skips_revisions_and_keeps_canvas_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证导出跳过计算键和修订摘要并强制执行 1.1 画布协商守卫。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        pipeline_service,
        "get_pipeline",
        _fail_async("pipeline_service.get_pipeline"),
    )
    monkeypatch.setattr(
        graph_revision,
        "draft_computation_key",
        _fail_sync("draft_computation_key"),
    )
    monkeypatch.setattr(
        graph_revision, "revision_of", _fail_sync("revision_of")
    )
    graph_v11 = linear_graph()
    graph_v11.format_version = "1.1"
    graph_v11.observations = [
        GraphObservation(
            id="obs1",
            kind="missing_rate",
            source_node="s",
            source_port="frame",
        )
    ]
    saved_row = ModelingPipeline(
        id=uuid.uuid4(),
        code="wf-obs",
        name="观察工作流",
        description="含观察节点",
        graph_json=graph_v11.model_dump(),
        source_table_codes=["energy"],
        created_by=ACTOR.user_id,
        created_by_name=ACTOR.name,
    )
    monkeypatch.setattr(
        pipeline_service, "require_pipeline", _async_returning(saved_row)
    )

    with (
        canvas_format(None),
        pytest.raises(GraphRevisionConflict, match=r"1\.1"),
    ):
        await pipeline_transfer.export_pipeline(_as_session(), saved_row.id)

    with canvas_format("1.1"):
        exported = await pipeline_transfer.export_pipeline(
            _as_session(), saved_row.id
        )
    assert (exported.pipeline.code, exported.pipeline.graph.format_version) == (
        "wf-obs",
        "1.1",
    )

    for raw_nodes, expected_msg in (
        (
            [{"id": "x", "operator": "missing_op", "config": {}}],
            "不认识的算子",
        ),
        (
            [
                {
                    "id": "s",
                    "operator": "ledger_source",
                    "config": {"table_code": "energy", "secret": "x"},
                }
            ],
            "未知参数或无效类型",
        ),
    ):
        bad_row = ModelingPipeline(
            id=uuid.uuid4(),
            code="wf-bad",
            name="异常图",
            description=None,
            graph_json={
                "format_version": "1.0",
                "nodes": raw_nodes,
                "edges": [],
            },
            source_table_codes=[],
            created_by=ACTOR.user_id,
            created_by_name=ACTOR.name,
        )
        monkeypatch.setattr(
            pipeline_service, "require_pipeline", _async_returning(bad_row)
        )
        with pytest.raises(GraphInvalid, match=expected_msg):
            await pipeline_transfer.export_pipeline(_as_session(), bad_row.id)


async def test_rollback_uses_from_version_id_and_cursor_switches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证回滚直接读取 from_version_id 且切换历史收窄为游标查询。

    Args: monkeypatch。
    """
    pipeline_id = uuid.uuid4()
    rule_v1 = _rule_version(pipeline_id, 1)
    rule_v2 = _rule_version(pipeline_id, 2)
    deployment = ModelingDeployment(
        id=uuid.uuid4(),
        code="dep-r31a",
        revision=2,
        model_version_id=None,
        rule_version_id=rule_v2.id,
        name="规则部署",
        description=None,
        is_enabled=True,
        max_rows_per_call=10,
        rate_limit_per_minute=60,
        created_by=None,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )
    switch_row = ModelingDeploymentSwitch(
        id=uuid.uuid4(),
        deployment_id=deployment.id,
        deployment_code=deployment.code,
        from_model_id=None,
        from_rule_id=rule_v1.id,
        to_model_id=None,
        to_rule_id=rule_v2.id,
        revision=2,
        is_signature_change_confirmed=False,
        created_by_name=ACTOR.name,
        created_at=NOW,
    )
    seen_targets: list[uuid.UUID] = []

    async def fake_change(
        _session: AsyncSession,
        _dep: ModelingDeployment,
        command: Any,
        _actor: Actor,
        rollback_of: uuid.UUID | None = None,
        *,
        source: ModelVersion | None = None,
    ) -> ModelVersion:
        """记录回滚目标版本标识并返回目标版本。

        Args: _session, _dep, command, _actor, rollback_of, source。
        """
        assert (rollback_of, source) == (switch_row.id, rule_v2)
        seen_targets.append(command.model_version_id)
        return rule_v1

    monkeypatch.setattr(
        deployment_service,
        "lock_deployment",
        _async_returning((deployment, rule_v2)),
    )
    monkeypatch.setattr(
        deployment_switch.switches, "get_switch", _async_returning(switch_row)
    )
    monkeypatch.setattr(deployment_switch, "change_version", fake_change)
    monkeypatch.setattr(
        deployment_service, "present_loaded", _async_returning("presented")
    )

    session = _as_session()
    result = await deployment_switch.rollback_deployment(
        session,
        deployment.id,
        DeploymentRollbackIn(expected_revision=2, switch_id=switch_row.id),
        ACTOR,
    )
    assert (result, seen_targets) == ("presented", [rule_v1.id])

    monkeypatch.setattr(
        deployment_switch.switches, "get_switch", _async_returning(None)
    )
    with pytest.raises(DeploymentSwitchNotFound):
        await deployment_switch.rollback_deployment(
            session,
            deployment.id,
            DeploymentRollbackIn(expected_revision=2, switch_id=uuid.uuid4()),
            ACTOR,
        )

    monkeypatch.setattr(
        deployment_service, "require_deployment", _async_returning(deployment)
    )
    monkeypatch.setattr(
        deployment_switch.switches,
        "list_switches",
        _async_returning([switch_row]),
    )
    page = await deployment_switch.list_switches(
        session, deployment.id, CursorListQuery(limit=10)
    )
    assert [item.from_model_version_id for item in page.items] == [rule_v1.id]
