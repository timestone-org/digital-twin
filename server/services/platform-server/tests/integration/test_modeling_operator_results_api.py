"""逐算子运行证据沿用图快照、真实状态与结果权限。"""

import uuid

import httpx
import pytest
from conftest import SignHeaders
from sqlalchemy.ext.asyncio import AsyncSession

from integration.modeling_helpers import data_of
from platform_server.apps.modeling.models import (
    ModelingNodeRun,
    ModelingPipeline,
    ModelingRun,
)
from platform_server.apps.modeling.operators.hvac_source import STARTUP_SOURCE

pytestmark = pytest.mark.requires_postgres

PREFIX = "/api/v1/platform/modeling-runs"  # 运行接口路径前缀
SAMPLE_KEY = "a" * 64  # 评测样本哈希标识
DATA_MARKER = "fixture-raw-row"  # 原始数据防泄露标记
ERROR_MARKER = "fixture-traceback"  # 错误栈防泄露标记


def _graph(*codes: str) -> dict[str, object]:
    """按给定算子编码列表构建最小测试图。Args: codes。"""
    return {
        "format_version": "1.0",
        "nodes": [
            {"id": f"step-{i}", "operator": code}
            for i, code in enumerate(codes)
        ],
        "edges": [],
    }


async def _seed_run(
    session: AsyncSession, graph: dict[str, object], *, status: str
) -> ModelingRun:
    """写入包含指定图快照与状态的测试运行记录。Args: session, graph, status。"""
    pipeline = ModelingPipeline(
        code="research-opt",
        name="测试工作流",
        graph_json=_graph("ledger_source"),
    )
    session.add(pipeline)
    await session.flush()
    run = ModelingRun(
        pipeline_id=pipeline.id,
        status=status,
        graph_snapshot=graph,
        trigger="manual",
        row_count=30,
    )
    session.add(run)
    await session.flush()
    return run


def _sample_steps(run_id: uuid.UUID) -> tuple[ModelingNodeRun, ...]:
    """构造覆盖成功、失败与跳过状态的节点运行记录。Args: run_id。"""
    return (
        ModelingNodeRun(
            run_id=run_id,
            node_id="step-0",
            operator="ledger_source",
            ordinal=0,
            status="succeeded",
            preview_json={
                "frame": {
                    "shape": {"rows": 30, "cols": 4},
                    "head": [[DATA_MARKER]],
                }
            },
        ),
        ModelingNodeRun(
            run_id=run_id,
            node_id="step-1",
            operator="regression_metrics",
            ordinal=1,
            status="succeeded",
            preview_truncated=True,
            preview_json={
                "metrics": {
                    "metrics": {"mae": 0.92, "raw_score": 123.45},
                    "evaluation_sample_key": SAMPLE_KEY,
                    "evaluation_sample_rows": 7,
                }
            },
        ),
        ModelingNodeRun(
            run_id=run_id,
            node_id="step-2",
            operator="describe_stats",
            ordinal=2,
            status="failed",
            error_text=f"找不到数据列。{ERROR_MARKER}",
        ),
        ModelingNodeRun(
            run_id=run_id,
            node_id="step-3",
            operator="describe_stats",
            ordinal=3,
            status="skipped",
        ),
    )


async def test_all_snapshot_steps_are_present_without_raw_rows(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证结果接口返回全量快照步骤且不泄露原始行与堆栈。

    Args: app_client, db_session。
    """
    run = await _seed_run(
        db_session,
        _graph("ledger_source", "regression_metrics", *("describe_stats",) * 6),
        status="failed",
    )
    db_session.add_all(_sample_steps(run.id))
    await db_session.commit()
    response = await app_client.get(f"{PREFIX}/{run.id}/operator-results")
    assert response.status_code == 200, response.text
    payload = data_of(response)
    assert payload["pipeline_id"] == str(run.pipeline_id)
    assert payload["row_count"] == 30
    steps = payload["steps"]
    assert [step["node_id"] for step in steps] == [
        f"step-{i}" for i in range(8)
    ]
    assert [step["status"] for step in steps] == [
        "succeeded",
        "succeeded",
        "failed",
        "skipped",
        *("unavailable",) * 4,
    ]
    assert steps[0]["metrics"] == {"frame.rows": 30, "frame.cols": 4}
    assert steps[1]["metrics"] == {"metrics.mae": 0.92, "metrics.test_rows": 7}
    assert steps[1]["is_preview_truncated"] is True
    assert steps[1]["is_metrics_truncated"] is False
    assert steps[1]["evaluation_sample_key"] == SAMPLE_KEY
    assert steps[2]["failure_category"] == "columns"
    assert all(step["has_preview"] is False for step in steps[2:])
    assert DATA_MARKER not in response.text
    assert ERROR_MARKER not in response.text


async def test_pending_steps_still_require_hvac_result_permission(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证待执行运行仍校验空调数据结果权限。

    Args: app_client, db_session, sign。
    """
    run = await _seed_run(
        db_session, _graph(STARTUP_SOURCE, "describe_stats"), status="pending"
    )
    await db_session.commit()
    path = f"{PREFIX}/{run.id}/operator-results"
    denied = await app_client.get(path, headers=sign(codes=("modeling:view",)))
    assert denied.status_code == 403
    accepted = await app_client.get(
        path, headers=sign(codes=("modeling:view", "ac:view"))
    )
    assert accepted.status_code == 200, accepted.text
    steps = data_of(accepted)["steps"]
    assert [step["status"] for step in steps] == ["pending", "pending"]
    assert all(step["metrics"] == {} for step in steps)
