"""建模流水线的创建、校验、运行、结果查询与删除集成测试。"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.dataset_helpers import create_column, create_table
from integration.modeling_helpers import (
    ENERGY,
    HTTP_ACCEPTED,
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    HTTP_OK,
    LOAD,
    OPERATORS,
    PIPELINES,
    RUNS,
    TEMPERATURE,
    code_of,
    create_pipeline,
    data_of,
    drive_run,
    linear_graph,
    pipeline_body,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.modeling.operators import registry

pytestmark = pytest.mark.requires_postgres

VERSIONS = "/api/v1/platform/modeling-model-versions"  # 模型版本接口路径

PIPELINE_CODE_TAKEN = 41402  # 流水线编码冲突错误码
GRAPH_INVALID = 41403  # 流水线图非法错误码
PIPELINE_NOT_FOUND = 41401  # 流水线不存在错误码
RUN_NOT_FOUND = 41405  # 运行记录不存在错误码
RUN_ALREADY_ACTIVE = 41406  # 已有活跃运行错误码
RUN_NOT_CANCELLABLE = 41407  # 运行不可取消错误码
NODE_RUN_NOT_FOUND = 41408  # 节点运行结果不存在错误码

SLOPE_TEMPERATURE = 2.0  # 合成能耗温度系数
SLOPE_LOAD = 3.0  # 合成能耗负荷系数
INTERCEPT = 5.0  # 合成能耗截距
ROWS = 120  # 合成训练样本行数
STEP_MS = 3_600_000  # 样本时间步长毫秒数
LINEAR_GRAPH_NODES = 6  # 示例线性图节点与边数量


async def _seed_ledger(
    client: httpx.AsyncClient, session: AsyncSession, code: str
) -> str:
    """创建三列能耗台账并写入线性样本数据。Args: client, session, code。"""
    table = await create_table(client, code=code, name="能耗小时表")
    table_id = str(table["id"])
    for key in (TEMPERATURE, LOAD, ENERGY):
        await create_column(client, table_id, key=key, name=key)
    base = utcnow().replace(microsecond=0)
    for index in range(ROWS):
        temperature = 20.0 + (index % 13) * 0.7
        load = 400.0 + (index % 7) * 15.0
        session.add(
            DatasetRecord(
                table_id=uuid.UUID(table_id),
                ts=base.fromtimestamp(
                    base.timestamp() - (ROWS - index) * STEP_MS / 1000,
                    tz=base.tzinfo,
                ),
                row_id=uuid7(),
                values_json={
                    TEMPERATURE: temperature,
                    LOAD: load,
                    ENERGY: SLOPE_TEMPERATURE * temperature
                    + SLOPE_LOAD * load
                    + INTERCEPT,
                },
                source="collect",
            )
        )
    await session.commit()
    return table_id


async def _run_pipeline(
    client: httpx.AsyncClient, sessions: MakerSessions, pipeline_id: str
) -> dict[str, Any]:
    """提交运行、驱动执行并返回最终运行详情。

    Args: client, sessions, pipeline_id。
    """
    response = await client.post(
        f"{PIPELINES}/{pipeline_id}:run", json={"trigger": "manual"}
    )
    assert response.status_code == HTTP_ACCEPTED, response.text
    accepted = dict(data_of(response))
    assert accepted["status"] == "pending"
    await drive_run(sessions, uuid.UUID(accepted["id"]))
    return dict(data_of(await client.get(f"{RUNS}/{accepted['id']}")))


async def test_the_operator_catalog_exposes_ports_and_schemas(
    app_client: httpx.AsyncClient,
) -> None:
    """验证算子目录返回完整端口与参数定义。Args: app_client。"""
    response = await app_client.get(OPERATORS)
    assert response.status_code == HTTP_OK
    catalog = data_of(response)
    codes = tuple(sorted(item["code"] for item in catalog))
    assert codes == registry.codes()
    assert "hvac_startup_model" not in codes
    by_code = {item["code"]: item for item in catalog}
    zero = by_code["hvac_compliance_zero"]
    assert {port["name"] for port in zero["inputs"]} == {"scored", "facts"}
    source = by_code["ledger_source"]
    assert [port["name"] for port in source["outputs"]] == ["frame"]
    assert source["config_schema"]["properties"]["table_code"]


async def test_a_pipeline_round_trips_through_the_api(
    app_client: httpx.AsyncClient,
) -> None:
    """验证流水线创建、查询、修改与列表功能。Args: app_client。"""
    created = await create_pipeline(app_client, "rt", linear_graph("any"))
    assert created["node_count"] == LINEAR_GRAPH_NODES
    assert created["source_table_codes"] == ["any"]

    detail = data_of(await app_client.get(f"{PIPELINES}/{created['id']}"))
    assert len(detail["graph"]["edges"]) == LINEAR_GRAPH_NODES

    patched = await app_client.patch(
        f"{PIPELINES}/{created['id']}", json={"name": "改过的名字"}
    )
    assert data_of(patched)["name"] == "改过的名字"

    listed = data_of(await app_client.get(PIPELINES, params={"q": "rt"}))
    assert [item["code"] for item in listed["items"]] == ["rt"]


async def test_a_duplicate_pipeline_code_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复流水线编码返回冲突错误。Args: app_client。"""
    await create_pipeline(app_client, "dup")
    response = await app_client.post(PIPELINES, json=pipeline_body("dup"))
    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == PIPELINE_CODE_TAKEN


async def test_a_missing_pipeline_is_a_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的流水线返回未找到错误。Args: app_client。"""
    response = await app_client.get(f"{PIPELINES}/{uuid7()}")
    assert response.status_code == HTTP_NOT_FOUND
    assert code_of(response) == PIPELINE_NOT_FOUND


async def test_validation_lists_every_problem_at_once(
    app_client: httpx.AsyncClient,
) -> None:
    """验证图校验一次性返回中文问题描述。Args: app_client。"""
    graph = linear_graph("any")
    graph["nodes"][3]["config"] = {"target_column": "没有这一列"}
    created = await create_pipeline(app_client, "bad", graph)
    response = await app_client.post(f"{PIPELINES}/{created['id']}:validate")
    assert response.status_code == HTTP_OK
    result = data_of(response)
    assert result["is_valid"] is False
    assert (
        "参数「目标列」里的列「没有这一列」上游没有，上游现有：温度、能耗、负荷"
        in [issue["message"] for issue in result["issues"]]
    )


async def test_validation_checks_the_graph_in_the_request_body(
    app_client: httpx.AsyncClient,
) -> None:
    """验证校验接口使用请求体中的图定义。Args: app_client。"""
    created = await create_pipeline(app_client, "draft", linear_graph("any"))
    draft = linear_graph("any")
    draft["nodes"][3]["config"] = {"target_column": "没有这一列"}

    response = await app_client.post(
        f"{PIPELINES}/{created['id']}:validate", json={"graph": draft}
    )

    assert response.status_code == HTTP_OK
    assert data_of(response)["is_valid"] is False


async def test_a_source_with_no_table_is_rejected_before_it_runs(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未配置台账的源节点在提交运行时被拒绝。Args: app_client。"""
    graph = linear_graph("any")
    graph["nodes"][0]["config"]["table_code"] = ""
    created = await create_pipeline(app_client, "blank_table", graph)

    response = await app_client.post(
        f"{PIPELINES}/{created['id']}:run", json={"trigger": "manual"}
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert "参数「数据台账」不能留空" in [
        item["message"] for item in response.json()["details"]
    ]


async def test_an_empty_pipeline_cannot_be_run(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空图流水线不能启动运行。Args: app_client。"""
    created = await create_pipeline(app_client, "empty")
    response = await app_client.post(
        f"{PIPELINES}/{created['id']}:run", json={"trigger": "manual"}
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == GRAPH_INVALID
    assert response.json()["details"]


async def test_a_run_recovers_the_true_coefficients(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证线性数据训练后学得的系数与基准一致。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_ok")
    created = await create_pipeline(
        app_client, "ok", _without_standardize("energy_ok")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])
    assert run["status"] == "succeeded"
    assert run["row_count"] == ROWS
    assert run["is_source_truncated"] is False
    assert [item["status"] for item in run["nodes"]] == ["succeeded"] * 5

    model = data_of(await app_client.get(f"{RUNS}/{run['id']}/nodes/m"))[
        "preview"
    ]["model"]
    coefficients = model["fitted"]["coef"]
    assert coefficients[TEMPERATURE] == pytest.approx(SLOPE_TEMPERATURE)
    assert coefficients[LOAD] == pytest.approx(SLOPE_LOAD)
    assert model["fitted"]["intercept"] == pytest.approx(INTERCEPT)


async def test_metrics_are_perfect_on_a_strictly_linear_ledger(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证严格线性台账的评估指标符合预期。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_metrics")
    created = await create_pipeline(
        app_client, "metrics", linear_graph("energy_metrics")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])
    assert run["status"] == "succeeded"
    preview = data_of(await app_client.get(f"{RUNS}/{run['id']}/nodes/e"))
    assert preview["preview"]["metrics"]["kind"] == "metrics"
    assert preview["preview"]["metrics"]["metrics"]["r2"] == pytest.approx(1.0)


async def test_retraining_compares_all_steps_on_the_same_evaluation_sample(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证重训后各步骤使用相同评估样本进行比较。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_review")
    graph = linear_graph("energy_review")
    pipeline = await create_pipeline(app_client, "review", graph)
    baseline = await _run_pipeline(app_client, worker_sessions, pipeline["id"])
    graph["nodes"][4]["config"] = {
        "regularization": "ridge",
        "ridge_alpha": 1000.0,
    }
    changed = await app_client.patch(
        f"{PIPELINES}/{pipeline['id']}", json={"graph": graph}
    )
    assert changed.status_code == HTTP_OK, changed.text
    candidate = await _run_pipeline(app_client, worker_sessions, pipeline["id"])
    cohorts = []
    for run in (baseline, candidate):
        response = await app_client.get(f"{RUNS}/{run['id']}/operator-results")
        assert response.status_code == HTTP_OK, response.text
        steps = data_of(response)["steps"]
        assert [step["node_id"] for step in steps] == [
            "s",
            "f",
            "z",
            "p",
            "m",
            "e",
        ]
        evaluated = steps[-1]
        assert len(evaluated["evaluation_sample_key"]) == 64
        assert evaluated["metrics"]["metrics.test_rows"] == 24
        cohorts.append(evaluated)
    assert (
        cohorts[0]["evaluation_sample_key"]
        == cohorts[1]["evaluation_sample_key"]
    )
    assert (
        cohorts[0]["metrics"]["metrics.mae"]
        < cohorts[1]["metrics"]["metrics.mae"]
    )


async def test_the_run_list_and_detail_carry_the_frozen_graph(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证运行记录保留启动时的图快照。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_snap")
    created = await create_pipeline(
        app_client, "snap", linear_graph("energy_snap")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])

    await app_client.patch(
        f"{PIPELINES}/{created['id']}",
        json={"graph": {"format_version": "1.0", "nodes": [], "edges": []}},
    )
    detail = data_of(await app_client.get(f"{RUNS}/{run['id']}"))
    assert len(detail["graph"]["nodes"]) == LINEAR_GRAPH_NODES

    listed = data_of(
        await app_client.get(RUNS, params={"pipeline_id": created["id"]})
    )
    assert [item["id"] for item in listed["items"]] == [run["id"]]


async def test_a_failed_run_stops_and_skips_the_rest(
    app_client: httpx.AsyncClient, worker_sessions: MakerSessions
) -> None:
    """验证取数失败时记录失败原因并跳过下游节点。

    Args: app_client, worker_sessions。
    """
    created = await create_pipeline(
        app_client, "fail", linear_graph("查无此表")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])
    assert run["status"] == "failed"
    assert [item["status"] for item in run["nodes"]] == ["failed"] + [
        "skipped"
    ] * 5
    assert run["error_text"] == "台账不存在"


async def test_a_missing_node_result_is_a_not_found(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证查询不存在的节点结果返回未找到错误。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_404")
    created = await create_pipeline(
        app_client, "n404", linear_graph("energy_404")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])
    response = await app_client.get(f"{RUNS}/{run['id']}/nodes/没有这个节点")
    assert response.status_code == HTTP_NOT_FOUND
    assert code_of(response) == NODE_RUN_NOT_FOUND


async def test_a_finished_run_cannot_be_cancelled(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证终态运行不能再次取消。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_cancel")
    created = await create_pipeline(
        app_client, "cancel", linear_graph("energy_cancel")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])
    response = await app_client.post(f"{RUNS}/{run['id']}:cancel")
    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == RUN_NOT_CANCELLABLE


async def test_a_missing_run_is_a_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的运行返回未找到错误。Args: app_client。"""
    response = await app_client.get(f"{RUNS}/{uuid7()}")
    assert response.status_code == HTTP_NOT_FOUND
    assert code_of(response) == RUN_NOT_FOUND


async def test_a_pipeline_is_deleted_with_its_runs(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证删除流水线会级联清除关联运行记录。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_del")
    created = await create_pipeline(
        app_client, "del", linear_graph("energy_del")
    )
    run = await _run_pipeline(app_client, worker_sessions, created["id"])
    assert (
        await app_client.delete(f"{VERSIONS}/{run['published_version_id']}")
    ).status_code == HTTP_NO_CONTENT
    response = await app_client.delete(f"{PIPELINES}/{created['id']}")
    assert response.status_code == HTTP_NO_CONTENT
    assert (
        await app_client.get(f"{RUNS}/{run['id']}")
    ).status_code == HTTP_NOT_FOUND


async def test_a_narrowed_source_runs_on_just_those_columns(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证源节点仅选取部分列时整条流水线正常运行。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_narrow")
    graph = _without_standardize("energy_narrow")
    graph["nodes"][0]["config"]["columns"] = [TEMPERATURE, ENERGY]
    created = await create_pipeline(app_client, "narrow", graph)

    run = await _run_pipeline(app_client, worker_sessions, created["id"])

    assert run["status"] == "succeeded", run["error_text"]
    frame = data_of(await app_client.get(f"{RUNS}/{run['id']}/nodes/s"))[
        "preview"
    ]["frame"]
    assert [column["key"] for column in frame["columns"]] == [
        TEMPERATURE,
        ENERGY,
    ]


def _without_standardize(table_code: str) -> dict[str, Any]:
    """构造不含标准化节点的线性图。Args: table_code。"""
    graph = linear_graph(table_code)
    graph["nodes"] = [item for item in graph["nodes"] if item["id"] != "z"]
    graph["edges"] = [
        item for item in graph["edges"] if item["id"] not in {"e2", "e3"}
    ]
    graph["edges"].append(
        {
            "id": "relink",
            "from_node": "f",
            "from_port": "frame",
            "to_node": "p",
            "to_port": "frame",
        }
    )
    return graph
