"""验证算子报告块经由子进程回传、执行器汇总、落库及接口输出的全链路。"""

import uuid
from dataclasses import replace
from typing import Any

import pytest

from platform_server.apps.modeling.models import ModelingNodeRun
from platform_server.apps.modeling.operators import (
    CONTRACT_FRAME,
    OperatorBase,
    OperatorRegistry,
    PortSpec,
    registry,
)
from platform_server.apps.modeling.operators.reporting import (
    TIER_SCALAR,
    ReportBlock,
)
from platform_server.apps.modeling.services import (
    node_task,
    presenters,
    preview,
    run_dispatch,
)
from platform_server.apps.modeling.services.node_task import (
    NodePayload,
    NodeResult,
)
from platform_server.apps.modeling.services.run_executor import (
    NodeOutcome,
    RunOutcome,
    execute_graph,
)
from unit.modeling_fakes import (
    DirectRunner,
    execution_of,
    linear_frame,
    linear_graph,
)

# 用于探针算子验证的示例摘要报告块。
GIST = ReportBlock(
    kind="rows",
    zone="step",
    port="",
    title="这一步做了什么",
    tier=TIER_SCALAR,
    payload={"before": 10, "after": 10},
)


class ReportingRunner:
    """在真实执行器结果上附加指定报告块的测试执行器。"""

    def __init__(self, blocks: tuple[ReportBlock, ...]) -> None:
        """初始化附加报告块与底层执行器。

        Args: blocks。
        """
        self._blocks = blocks
        self._direct = DirectRunner()

    async def run(self, payload: NodePayload) -> NodeResult:
        """执行节点并在返回结果上附加报告块。

        Args: payload。
        """
        return replace(await self._direct.run(payload), report=self._blocks)


class TalkativeOperator(OperatorBase):
    """返回预设报告块的探针测试算子。"""

    CODE = "talkative_probe"  # 探针算子编码。
    NAME = "会讲话的探针"  # 探针算子名称。
    CATEGORY = "preprocess"  # 探针算子分类。
    # 探针算子输入端口定义。
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)
    # 探针算子输出端口定义。
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """原样透传输入端口数据。

        Args: inputs。
        """
        return dict(inputs)

    def report(self) -> tuple[ReportBlock, ...]:
        """返回预设的探针报告块。"""
        return (GIST,)


def talkative_registry() -> OperatorRegistry:
    """创建仅注册探针算子的独立算子注册表。"""
    isolated = OperatorRegistry()
    isolated.register(TalkativeOperator)
    return isolated


async def run_with(runner: object) -> RunOutcome:
    """使用指定执行器运行最小线性流水线。

    Args: runner。
    """
    return await execute_graph(
        linear_graph(),
        execution=execution_of(runner, frames={"s": linear_frame(50)}),
    )


def test_the_result_carries_no_report_unless_the_operator_makes_one() -> None:
    """验证节点结果默认不携带报告块。"""
    assert NodeResult(outputs={}).report == ()


def test_every_registered_operator_overrides_the_report_call() -> None:
    """验证所有已注册算子均重写了报告生成方法。"""
    inherited = [
        code
        for code in registry.codes()
        if registry.get(code).report is OperatorBase.report
    ]
    assert inherited == []


def test_the_subprocess_asks_the_operator_what_to_say(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证子进程执行时收集并返回算子报告块。

    Args: monkeypatch。
    """
    monkeypatch.setattr(node_task, "registry", talkative_registry())
    result = node_task.run_node_payload(
        NodePayload(
            operator="talkative_probe",
            config={},
            inputs={"frame": linear_frame(5)},
            tz_offset_minutes=0,
            split_plan=None,
        )
    )
    assert result.report == (GIST,)
    assert result.io["outputs"] == {"frame": ["温度", "负荷", "能耗"]}


def test_the_node_process_returns_a_bounded_frame_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证子进程返回受预算限制的数据帧摘要。

    Args: monkeypatch。
    """
    monkeypatch.setattr(node_task, "registry", talkative_registry())
    frame = linear_frame(300)
    result = node_task.run_node_payload(
        NodePayload(
            operator="talkative_probe",
            config={},
            inputs={"frame": frame},
            tz_offset_minutes=0,
            split_plan=None,
        )
    )
    expected, truncated = preview.fit_budget(preview.summarize(frame))
    prepared = result.previews["frame"]
    assert prepared.content == expected
    assert prepared.size_bytes == preview.size_of(expected)
    assert prepared.is_truncated is truncated is True


async def test_a_step_that_says_nothing_leaves_the_column_null() -> None:
    """验证未产出报告块的节点不生成空壳报告对象。"""
    outcome = await run_with(DirectRunner())
    shells = [
        node.operator
        for node in outcome.nodes
        if node.report is not None and not node.report["blocks"]
    ]
    assert shells == []


async def test_a_step_that_talks_lands_its_blocks_through_the_real_runner() -> (
    None
):
    """验证取数节点报告块经执行器完整传递至运行输出。"""
    outcome = await run_with(DirectRunner())
    source = next(
        node for node in outcome.nodes if node.operator == "ledger_source"
    )
    assert source.report is not None
    assert [block["kind"] for block in source.report["blocks"]] == [
        "rows",
        "columns",
        "axis",
    ]


async def test_blocks_made_in_the_subprocess_reach_the_outcome() -> None:
    """验证子进程生成的报告块完整到达节点运行结果。"""
    outcome = await run_with(ReportingRunner((GIST,)))
    reports = [node.report for node in outcome.nodes]
    assert all(report is not None for report in reports)
    first = reports[0]
    assert first is not None
    assert first["blocks"][0]["title"] == "这一步做了什么"
    assert first["blocks"][0]["payload"] == {"before": 10, "after": 10}


async def test_the_report_budget_is_separate_from_the_preview_one() -> None:
    """验证报告块与数据摘要各自独立保留。"""
    outcome = await run_with(ReportingRunner((GIST,)))
    assert all(node.preview for node in outcome.nodes)
    assert all(node.report for node in outcome.nodes)


def test_the_row_written_to_the_database_carries_the_report() -> None:
    """验证节点落库记录正确写入报告 JSON 字段。"""
    node = NodeOutcome(
        node_id="n1",
        operator="fill_missing",
        alias="",
        ordinal=0,
        status="succeeded",
        report={"blocks": [], "dropped": [], "note": ""},
    )
    row = run_dispatch._node_row(uuid.uuid4(), node, None, None)
    assert row.report_json == {"blocks": [], "dropped": [], "note": ""}


def node_row(**columns: object) -> ModelingNodeRun:
    """构造节点运行记录测试实体。

    Args: columns。
    """
    return ModelingNodeRun(
        run_id=uuid.uuid4(),
        node_id="n1",
        operator="fill_missing",
        alias=None,
        ordinal=0,
        status="succeeded",
        duration_ms=1,
        preview_truncated=False,
        **columns,
    )


def test_an_old_row_without_a_report_comes_out_as_null() -> None:
    """验证缺少报告与拟合参数的历史记录输出为空值。"""
    out = presenters.to_node_out(node_row())
    assert out.report is None
    assert out.fitted is None


def test_the_fitted_column_finally_has_a_read_side() -> None:
    """验证接口输出包含拟合参数与报告内容。"""
    out = presenters.to_node_out(
        node_row(
            fitted_json={"温度": {"center": 20.0, "scale": 3.0}},
            report_json={"blocks": [], "dropped": [], "note": ""},
        )
    )
    assert out.fitted == {"温度": {"center": 20.0, "scale": 3.0}}
    assert out.report == {"blocks": [], "dropped": [], "note": ""}
