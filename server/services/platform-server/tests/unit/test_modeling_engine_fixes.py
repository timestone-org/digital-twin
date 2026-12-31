"""平台引擎防泄漏旁路、产物回收、文本列发布隔离、自动晋级与执行池测试。"""

import asyncio
import uuid
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pytest

from lib.objectstore import ObjectStore
from lib.testing import FakeObjectStore
from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    Provenance,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    DTYPE_STRING,
    ROLE_FEATURE,
    ROLE_IGNORED,
    ROLE_TARGET,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import (
    entry_contract,
    frame_export,
    node_task,
    operator_results,
    preview,
    promotion_validation,
    retention,
    run_executor,
)
from platform_server.apps.modeling.services.artifact_store import run_prefix
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.publish_service import inspect_run
from platform_server.apps.modeling.services.run_executor import (
    NodeOutcome,
    RunOutcome,
    execute_graph,
)
from platform_server.apps.modeling.services.run_pool import NodePool
from platform_server.apps.modeling.services.serving import compile_model
from platform_server.apps.modeling.services.sessions import Sessions
from unit.modeling_fakes import (
    DirectRunner,
    edge,
    execution_of,
    linear_frame,
    node,
)
from unit.test_modeling_converge import BareSessions, RecordingStore
from unit.test_modeling_run_pool import PendingExecutor


def test_eda_side_branch_does_not_trigger_pre_split_resize_leak() -> None:
    """验证探索分析旁路不触发切分前泄漏校验，而调整行数的节点仍会触发。"""
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node("f", "fill_missing"),
            node("eda", "describe_stats"),
            node("corr", "correlation"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sf", "s", "frame", "f", "frame"),
            edge("f_eda", "f", "frame", "eda", "frame"),
            edge("f_corr", "f", "frame", "corr", "frame"),
            edge("fp", "f", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    assert check_graph(graph) == []

    bad = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node("f", "fill_missing"),
            node("drop", "drop_missing"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sf", "s", "frame", "f", "frame"),
            edge("fd", "f", "frame", "drop", "frame"),
            edge("dp", "drop", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    issues = check_graph(bad)
    assert any(item.node_id == "f" for item in issues)


async def test_converge_pipeline_reclaims_superseded_versions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证收敛流水线回收已被替代版本并保留部署版本。

    Args: monkeypatch。
    """
    deployed_run = uuid.uuid4()
    superseded_run = uuid.uuid4()
    seen_exclude: list[frozenset[uuid.UUID]] = []

    async def deployed(*_args: object) -> frozenset[uuid.UUID]:
        """返回已部署运行 ID 集合。Args: _args。"""
        return frozenset({deployed_run})

    async def listed(*_args: object, **kwargs: object) -> list[uuid.UUID]:
        """记录排除集合并返回待回收运行 ID 列表。Args: _args, kwargs。"""
        seen_exclude.append(cast("frozenset[uuid.UUID]", kwargs["exclude"]))
        return [superseded_run]

    async def delete_rows(*_args: object) -> int:
        """返回模拟删除的节点运行记录数。Args: _args。"""
        return 4

    monkeypatch.setattr(
        retention.model_version_crud, "deployed_run_ids", deployed
    )
    monkeypatch.setattr(retention.run_crud, "ids_beyond_keep", listed)
    monkeypatch.setattr(retention.node_run_crud, "delete_by_run", delete_rows)
    store = RecordingStore()
    removed = await retention.converge_pipeline(
        cast("Sessions", BareSessions()),
        pipeline_id=uuid.uuid4(),
        keep=1,
        store=cast("ObjectStore", store),
    )
    assert removed == 4
    assert seen_exclude == [frozenset({deployed_run})]
    assert store.deleted == [run_prefix(str(superseded_run))]


def _text_pipeline() -> tuple[PipelineGraph, Frame]:
    """构造含文本转换节点的回归流水线与输入数据帧。"""
    original = linear_frame(120)
    source = replace(
        original,
        columns=(
            *original.columns,
            FrameColumn(
                key="shift_name",
                name="班次",
                dtype=DTYPE_STRING,
                role=ROLE_IGNORED,
            ),
        ),
        rows=tuple((*row, " Day ") for row in original.rows),
    )
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node("t", "text_transform", columns=["shift_name"]),
            node("f", "fill_missing"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("st", "s", "frame", "t", "frame"),
            edge("tf", "t", "frame", "f", "frame"),
            edge("fp", "f", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    return graph, source


async def test_text_transform_pipeline_publishes_v23_and_serves_strings() -> (
    None
):
    """验证文本转换流水线发布 2.3 服务产物并按字符串输入推理。"""
    graph, source = _text_pipeline()
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": source}),
    )
    assert outcome.status == "succeeded", outcome.error_text
    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable, verdict.reason
    assert verdict.serving["format_version"] == "2.3"
    compiled = compile_model(verdict.serving)
    assert compiled.predict([25.0, 430.0, " Day "]) == pytest.approx(1345.0)
    with pytest.raises(Exception, match="文本"):
        compiled.predict([25.0, 430.0, 1.0])


def _post_split_outcome(raw: Frame) -> tuple[PipelineGraph, RunOutcome]:
    """构造切分后执行预处理的流水线与运行结果。Args: raw。"""
    assert raw.index is not None
    train_frame = replace(raw, rows=raw.rows[:30], index=raw.index[:30])
    test_frame = replace(raw, rows=raw.rows[30:], index=raw.index[30:])
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node("p", "split_dataset", target_column="能耗"),
            node("f", "fill_missing"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sp", "s", "frame", "p", "frame"),
            edge("pf", "p", "train", "f", "frame"),
            edge("fm", "f", "frame", "m", "train"),
            edge("pm_test", "p", "test", "m", "test"),
        ],
    )
    nodes = [
        NodeOutcome(
            "s", "ledger_source", None, 0, "succeeded", 1, frames={"frame": raw}
        ),
        NodeOutcome(
            "p",
            "split_dataset",
            None,
            1,
            "succeeded",
            1,
            frames={"train": train_frame, "test": test_frame},
        ),
        NodeOutcome(
            "m",
            "linear_regression",
            None,
            3,
            "succeeded",
            1,
            preview={"model": {"algo": "linear_regression"}},
        ),
    ]
    return graph, RunOutcome(status="succeeded", nodes=nodes)


def test_make_holdout_supports_post_split_preprocessing() -> None:
    """验证构建留出集支持切分后预处理拓扑。"""
    raw = linear_frame(40)
    graph, outcome = _post_split_outcome(raw)
    holdout = promotion_validation.make_holdout(graph, outcome, raw)
    assert holdout is not None
    assert holdout.target == "能耗"
    assert len(holdout.rows) == 10


def _sample_stub_frame() -> Frame:
    """构造用于摘要截断测试的示例数据帧。"""
    return Frame(
        columns=(
            FrameColumn(
                key="mode", name="模式", dtype=DTYPE_STRING, role=ROLE_FEATURE
            ),
            FrameColumn(
                key="energy",
                name="能耗",
                dtype=DTYPE_NUMBER,
                role=ROLE_TARGET,
                unit="kWh",
            ),
        ),
        rows=(("auto", 100.0), ("manual", 110.0)),
        index=(1_700_000_000_000, 1_700_000_060_000),
        provenance=Provenance(
            table_codes=("energy_h",), since=datetime(2026, 1, 1, tzinfo=UTC)
        ),
    )


def test_stubbed_preview_recovers_entry_meta_and_moment_from_io() -> None:
    """验证摘要截断后可从节点 IO 元数据恢复入口列信息与冒烟时刻。"""
    budget = run_executor._Budget()
    budget._used = preview.RUN_PREVIEW_MAX_BYTES - 10
    frame = _sample_stub_frame()
    kept, truncated = budget.take(
        {"frame": preview.prepare_preview(preview.summarize(frame))}
    )
    assert truncated is True
    assert set(kept["frame"]) == {"kind", "note", "data_period"}
    graph = PipelineGraph(
        nodes=[node("s", "ledger_source"), node("m", "linear_regression")],
        edges=[edge("e1", "s", "frame", "m", "train")],
    )
    records = {
        "s": NodeRecord(
            preview=kept,
            fitted=None,
            io={
                "inputs": {},
                "outputs": {"frame": ["mode", "energy"]},
                "output_meta": node_task._meta_by_port({"frame": frame}),
            },
        ),
        "m": NodeRecord(
            preview={},
            fitted=None,
            io={"inputs": {"train": ["mode", "energy"]}, "outputs": {}},
        ),
    }
    cols = entry_contract.entry_of(graph, records, ["m"], "energy")
    assert cols is not None
    assert [(c.key, c.dtype, c.label) for c in cols] == [
        ("mode", DTYPE_STRING, "模式")
    ]
    assert entry_contract.smoke_moment(graph, records, ["m"]) == datetime(
        2023, 11, 14, 22, 13, 20, tzinfo=UTC
    )


async def test_open_stream_reads_chunks_and_cleans_temp_file(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证打开导出流可完整读取分块并清理临时文件。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    object_key = frame_export.frame_key("run-s", "node-1", "frame")
    payload = b"ts,temperature\n2026-01-01,22.5\n"
    await store.put_bytes(object_key, payload, content_type="text/csv")

    class FakeRow:
        """模拟节点运行记录对象。"""

        def __init__(self) -> None:
            """初始化节点输出帧的对象键映射。"""
            self.frames_json = {"frame": {"object_key": object_key}}

    async def get_node(*_args: object, **_kwargs: object) -> FakeRow:
        """返回模拟节点记录。Args: _args, _kwargs。"""
        return FakeRow()

    monkeypatch.setattr(frame_export.node_run_crud, "get_node", get_node)
    downloaded_paths: list[Path] = []
    original_download = store.download_to

    async def record_download(key: str, path: Path) -> None:
        """记录临时下载路径并执行下载。Args: key, path。"""
        downloaded_paths.append(path)
        await original_download(key, path)

    class FakeSession:
        """模拟数据库会话对象。"""

        def in_transaction(self) -> bool:
            """返回当前未处于事务中。"""
            return False

        async def commit(self) -> None:
            """模拟空提交操作。"""
            return None  # noqa: RET501

    monkeypatch.setattr(store, "download_to", record_download)
    stream = await frame_export.open_stream(
        cast("Any", FakeSession()),
        store,
        frame_export.Wanted(uuid.uuid4(), "node-1", "frame"),
    )
    chunks = [chunk async for chunk in stream.chunks()]
    assert b"".join(chunks) == payload
    assert len(downloaded_paths) == 1
    assert not downloaded_paths[0].exists()


async def test_node_pool_runs_multiple_workers_and_isolates_timeout() -> None:
    """验证节点池并发执行多任务且单任务超时不影响其他工作器。"""
    created: list[PendingExecutor] = []

    def factory() -> PendingExecutor:
        """创建并记录待定执行器实例。"""
        executor = PendingExecutor()
        created.append(executor)
        return executor

    pool = NodePool(factory=factory, max_workers=2)
    try:
        first = asyncio.create_task(pool.run(lambda: "a", timeout_s=0.05))
        second = asyncio.create_task(pool.run(lambda: "b", timeout_s=5.0))
        await asyncio.wait_for(created[0].entered.wait(), timeout=2)
        await asyncio.wait_for(created[1].entered.wait(), timeout=2)
        with pytest.raises(TimeoutError):
            await first
        assert created[0].closed is True
        assert created[1].closed is False
        created[1].pending[0].set_result("b")
        assert await second == "b"
    finally:
        pool.shutdown()


def test_operator_results_projects_diagnostic_and_alert_metrics() -> None:
    """验证算子结果指标投影包含空值率、诊断指标、报告明细与告警计数。"""
    sample_preview = {
        "frame": {
            "shape": {"rows": 100, "cols": 3},
            "columns": [
                {"key": "a", "null_ratio": 0.05},
                {"key": "b", "null_ratio": 0.42},
            ],
        },
        "metrics": {
            "metrics": {
                "residual_mean": 0.12,
                "residual_std": 1.35,
                "cluster_count": 4.0,
                "noise_ratio": 0.08,
                "cv_mean": 0.87,
                "cv_std": 0.03,
            }
        },
    }
    sample_report = {
        "blocks": [
            {
                "kind": "breakdown",
                "payload": {
                    "items": [
                        {"key": "train_rmse", "value": 1.1},
                        {"key": "test_rmse", "value": 2.4},
                    ],
                    "notes": [
                        {"level": "alert", "text": "存在过拟合风险"},
                        {"level": "hint", "text": "说明"},
                    ],
                },
            }
        ]
    }
    metrics, _ = operator_results._collect_metrics(
        sample_preview, sample_report
    )
    assert metrics["metrics.residual_mean"] == pytest.approx(0.12)
    assert metrics["metrics.cluster_count"] == pytest.approx(4.0)
    assert metrics["metrics.cv_mean"] == pytest.approx(0.87)
    assert metrics["frame.max_null_ratio"] == pytest.approx(0.42)
    assert metrics["report.train_rmse"] == pytest.approx(1.1)
    assert metrics["report.test_rmse"] == pytest.approx(2.4)
    assert metrics["report.alert_count"] == 1
