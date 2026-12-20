"""提供建模集成测试共用的路径常量、请求构造与运行驱动辅助能力。"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx
from unit.database_fakes import MakerSessions
from unit.modeling_fakes import DirectRunner

from lib.objectstore import ObjectStore
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.modeling.services.run_dispatch import (
    DispatchOptions,
    DispatchReport,
    execute_run,
)
from platform_server.apps.modeling.services.run_pool import NodePool
from platform_server.apps.modeling.services.workflow_publication import (
    complete_training,
)

PIPELINES = "/api/v1/platform/modeling-pipelines"  # 建模流水线接口路径
RUNS = "/api/v1/platform/modeling-runs"  # 建模运行记录接口路径
OPERATORS = "/api/v1/platform/modeling-operators"  # 建模算子目录接口路径

HTTP_OK = 200  # 请求成功状态码
HTTP_CREATED = 201  # 资源创建成功状态码
HTTP_ACCEPTED = 202  # 异步任务已受理状态码
HTTP_NO_CONTENT = 204  # 无内容响应状态码
HTTP_BAD_REQUEST = 400  # 请求参数错误状态码
HTTP_NOT_FOUND = 404  # 资源不存在状态码
HTTP_CONFLICT = 409  # 资源冲突状态码

TEMPERATURE = "温度"  # 测试数据温度列名
LOAD = "负荷"  # 测试数据负荷列名
ENERGY = "能耗"  # 测试数据能耗列名


def data_of(response: httpx.Response) -> Any:
    """提取响应信封中的数据载荷。

    Args: response。
    """
    return response.json()["data"]


def code_of(response: httpx.Response) -> int:
    """提取响应信封中的业务状态码。

    Args: response。
    """
    return int(response.json()["code"])


def node(node_id: str, operator: str, **config: object) -> dict[str, Any]:
    """造一个节点。

    Args: node_id, operator, config。
    """
    return {
        "id": node_id,
        "operator": operator,
        "alias": "",
        "config": dict(config),
        "position": {"left": 0.0, "top": 0.0},
    }


def edge(
    edge_id: str, source: str, out_port: str, target: str, in_port: str
) -> dict[str, Any]:
    """造一条带端口的边。

    Args: edge_id, source, out_port, target, in_port。
    """
    return {
        "id": edge_id,
        "from_node": source,
        "from_port": out_port,
        "to_node": target,
        "to_port": in_port,
    }


def linear_graph(table_code: str) -> dict[str, Any]:
    """五类算子各一个的最小闭环。

    Args: table_code。
    """
    return {
        "format_version": "1.0",
        "nodes": [
            node(
                "s",
                "ledger_source",
                table_code=table_code,
                columns=[TEMPERATURE, LOAD, ENERGY],
                since="",
                until="",
            ),
            node("f", "fill_missing"),
            node("z", "standardize"),
            node("p", "split_dataset", target_column=ENERGY),
            node("m", "linear_regression"),
            node("e", "regression_metrics"),
        ],
        "edges": [
            edge("e1", "s", "frame", "f", "frame"),
            edge("e2", "f", "frame", "z", "frame"),
            edge("e3", "z", "frame", "p", "frame"),
            edge("e4", "p", "train", "m", "train"),
            edge("e5", "p", "test", "m", "test"),
            edge("e6", "m", "scored", "e", "scored"),
        ],
    }


def pipeline_body(
    code: str, graph: dict[str, Any] | None = None
) -> dict[str, Any]:
    """建流水线的请求体。

    Args: code, graph。
    """
    body: dict[str, Any] = {"code": code, "name": f"流水线 {code}"}
    if graph is not None:
        body["graph"] = graph
    return body


async def create_pipeline(
    client: httpx.AsyncClient, code: str, graph: dict[str, Any] | None = None
) -> dict[str, Any]:
    """建一条流水线并回它的详情。

    Args: client, code, graph。
    """
    response = await client.post(PIPELINES, json=pipeline_body(code, graph))
    assert response.status_code == HTTP_CREATED, response.text
    return dict(data_of(response))


async def drive_run(
    sessions: MakerSessions,
    run_id: uuid.UUID,
    store: ObjectStore | None = None,
    *,
    is_publication_enabled: bool = True,
    hvac_reader: AcSourceReader | None = None,
) -> DispatchReport:
    """执行指定建模运行并按配置完成训练结果发布。

    Args: sessions, run_id, store, is_publication_enabled, hvac_reader。
    """
    pool = NodePool(factory=lambda: ThreadPoolExecutor(max_workers=1))
    try:
        report = await execute_run(
            sessions,
            run_id=run_id,
            options=DispatchOptions(
                runner=DirectRunner(),
                tz_offset_minutes=480,
                hvac_reader=hvac_reader,
                store=store,
                pool=pool,
            ),
        )
        if is_publication_enabled:
            await complete_training(sessions, run_id, store, pool=pool)
    finally:
        pool.shutdown()
    return report
