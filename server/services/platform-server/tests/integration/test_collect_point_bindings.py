"""验证删除点位前的大屏与台账引用检查及强制删除契约。"""

from dataclasses import dataclass

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.collect_helpers import (
    POINTS,
    create_points,
    create_source,
    envelope,
    payload,
    point_item,
)
from integration.dashboard_helpers import (
    HTTP_CREATED,
    NODES_URL,
    make_dashboard,
    make_node,
    make_project,
    node_body,
)
from integration.dataset_helpers import columns_url, create_column, create_table
from platform_server.apps.dashboard.services import dashboards_binding

pytestmark = pytest.mark.requires_postgres

BINDING_SLOT = "anchorValues[0].value"  # 默认大屏绑定字段槽位
BATCH_DELETE = f"{POINTS}:batch-delete"  # 批量删除接口路径


@dataclass(frozen=True)
class AnyPointCatalog:
    """视所有传入点位键为已知的测试点位目录。"""

    async def known_node_keys(
        self, node_keys: frozenset[str]
    ) -> frozenset[str]:
        """原样返回传入的全部点位键集合。

        Args: node_keys。
        """
        return node_keys


@pytest.fixture
def point_catalog() -> AnyPointCatalog:
    """提供接受任意点位键的测试点位目录夹具。"""
    return AnyPointCatalog()


async def bind_point(
    client: httpx.AsyncClient,
    *,
    node_key: str,
    name: str,
    source_kind: str = "opcua",
) -> tuple[str, str]:
    """创建绑定指定点位的大屏与节点并返回其 ID 对。

    Args: client, node_key, name, source_kind。
    """
    project_id = await make_project(client, name=f"{name} 项目")
    dashboard = await make_dashboard(client, project_id=project_id, name=name)
    node = await make_node(
        client,
        dashboard_id=dashboard["id"],
        body=node_body(module_type="twin-view"),
    )
    body: dict[str, object] = {
        "field_key": BINDING_SLOT,
        "source_kind": source_kind,
        "node_key": node_key,
    }
    if source_kind == "archive":
        body["node_key"] = None
        body["detail_json"] = {
            "node_key": node_key,
            "range": {"last_window": "1h"},
        }
    response = await client.post(
        f"{NODES_URL}/{node['id']}/bindings", json=body
    )
    assert response.status_code == HTTP_CREATED, response.text
    return str(dashboard["id"]), str(node["id"])


async def test_a_bound_point_cannot_be_deleted(
    app_client: httpx.AsyncClient,
) -> None:
    """验证已被大屏实时绑定的点位无法直接删除并返回 409。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    dashboard_id, _ = await bind_point(
        app_client, node_key=point["node_key"], name="一号大屏"
    )
    response = await app_client.delete(f"{POINTS}/{point['id']}")
    assert response.status_code == 409
    body = envelope(response)
    assert body["code"] == 41105
    assert body["details"][0]["field"] == f"dashboards[{dashboard_id}]"
    assert "一号大屏" in body["details"][0]["message"]


async def test_a_point_bound_only_by_history_cannot_be_deleted(
    app_client: httpx.AsyncClient,
) -> None:
    """验证仅被历史绑定引用的点位同样不能直接删除。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    dashboard_id, _ = await bind_point(
        app_client,
        node_key=point["node_key"],
        name="历史大屏",
        source_kind="archive",
    )
    response = await app_client.delete(f"{POINTS}/{point['id']}")
    assert response.status_code == 409
    body = envelope(response)
    assert body["details"][0]["field"] == f"dashboards[{dashboard_id}]"
    assert "历史大屏" in body["details"][0]["message"]


async def test_a_history_binding_blocks_the_batch_delete(
    app_client: httpx.AsyncClient,
) -> None:
    """验证历史绑定引用会阻断批量删除并返回冲突详情。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    await bind_point(
        app_client,
        node_key=point["node_key"],
        name="历史大屏",
        source_kind="archive",
    )
    response = await app_client.post(
        BATCH_DELETE, json={"point_ids": [point["id"]]}
    )
    assert response.status_code == 409
    assert envelope(response)["details"][0]["field"] == (
        f"points[{point['id']}]"
    )


async def test_import_preserves_existing_dashboard_bindings(
    app_client: httpx.AsyncClient,
) -> None:
    """验证覆盖导入已有编码的点位不会破坏既有大屏绑定。

    Args: app_client。
    """
    source = await create_source(app_client)
    original = (await create_points(app_client, source["id"]))["items"][0]
    _, node_id = await bind_point(
        app_client, node_key=original["node_key"], name="绑定保留"
    )
    url = f"{NODES_URL}/{node_id}"
    before = await app_client.get(url)
    assert before.status_code == 200
    assert payload(before)["bindings"]
    response = await app_client.post(
        f"{POINTS}:import",
        json={
            "source_id": source["id"],
            "items": [
                {
                    "code": original["code"],
                    "name": "新名称",
                    "address": "ns=3;s=updated",
                }
            ],
        },
    )
    assert response.status_code == 200
    updated = payload(response)["items"][0]
    assert updated["id"] == original["id"]
    assert updated["node_key"] == original["node_key"]
    after = await app_client.get(url)
    assert after.status_code == 200
    assert payload(after) == payload(before)


async def test_the_conflict_lists_every_dashboard_that_binds_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单点删除冲突响应列出所有引用该点位的大屏。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    await bind_point(app_client, node_key=point["node_key"], name="一号大屏")
    await bind_point(app_client, node_key=point["node_key"], name="二号大屏")
    response = await app_client.delete(f"{POINTS}/{point['id']}")
    assert response.status_code == 409
    messages = [item["message"] for item in envelope(response)["details"]]
    assert len(messages) == 2
    assert "一号大屏" in messages[0]
    assert "二号大屏" in messages[1]


async def test_a_point_nobody_binds_deletes_cleanly(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未被任何大屏引用的点位可以正常删除。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(
        app_client,
        source["id"],
        point_item("outlet_temp"),
        point_item("inlet_temp"),
    )
    free, bound = batch["items"][0], batch["items"][1]
    await bind_point(app_client, node_key=bound["node_key"], name="一号大屏")
    response = await app_client.delete(f"{POINTS}/{free['id']}")
    assert response.status_code == 204


async def test_removing_the_binding_frees_the_point(
    app_client: httpx.AsyncClient,
) -> None:
    """验证移除大屏节点绑定后关联点位允许被删除。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    _, node_id = await bind_point(
        app_client, node_key=point["node_key"], name="一号大屏"
    )
    await app_client.delete(f"{NODES_URL}/{node_id}")
    response = await app_client.delete(f"{POINTS}/{point['id']}")
    assert response.status_code == 204


async def test_a_bound_point_survives_the_refused_delete(
    app_client: httpx.AsyncClient,
) -> None:
    """验证被拒绝删除的已绑定点位仍然保留在配置列表中。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    await bind_point(app_client, node_key=point["node_key"], name="一号大屏")
    await app_client.delete(f"{POINTS}/{point['id']}")
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert [item["id"] for item in payload(listed)["items"]] == [point["id"]]


async def test_asking_about_no_points_costs_no_query(
    db_session: AsyncSession,
) -> None:
    """验证传入空点位列表时大屏引用查询直接返回空字典。

    Args: db_session。
    """
    assert await dashboards_binding(db_session, []) == {}


async def test_force_delete_removes_a_bound_point(
    app_client: httpx.AsyncClient,
) -> None:
    """验证启用强制删除选项时可以删除仍被大屏引用的点位。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(app_client, source["id"])
    point = batch["items"][0]
    await bind_point(app_client, node_key=point["node_key"], name="一号大屏")
    response = await app_client.delete(
        f"{POINTS}/{point['id']}", params={"force": "true"}
    )
    assert response.status_code == 204
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    ids = [item["id"] for item in payload(listed)["items"]]
    assert point["id"] not in ids


async def test_one_bound_point_blocks_the_whole_batch(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量删除中存在任一已绑定点位时整批取消删除。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(
        app_client,
        source["id"],
        point_item("outlet_temp"),
        point_item("inlet_temp"),
    )
    free, bound = batch["items"][0], batch["items"][1]
    await bind_point(app_client, node_key=bound["node_key"], name="一号大屏")
    response = await app_client.post(
        BATCH_DELETE, json={"point_ids": [free["id"], bound["id"]]}
    )
    assert response.status_code == 409
    body = envelope(response)
    assert body["code"] == 41105
    assert body["details"][0]["field"] == f"points[{bound['id']}]"
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert len(payload(listed)["items"]) == 2


async def test_the_batch_conflict_names_the_points_not_the_dashboards(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量删除冲突信息按点位汇总受阻原因与引用大屏数。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(
        app_client, source["id"], point_item("outlet_temp", name="出口温度")
    )
    point = batch["items"][0]
    await bind_point(app_client, node_key=point["node_key"], name="一号大屏")
    await bind_point(app_client, node_key=point["node_key"], name="二号大屏")
    response = await app_client.post(
        BATCH_DELETE, json={"point_ids": [point["id"]]}
    )
    body = envelope(response)
    assert "出口温度" in body["message"]
    assert body["details"][0]["message"] == "出口温度 被 2 张大屏绑着"


async def test_a_forced_batch_removes_bound_points_too(
    app_client: httpx.AsyncClient,
) -> None:
    """验证强制批量删除会移除含已绑定项在内的全部目标点位。

    Args: app_client。
    """
    source = await create_source(app_client)
    batch = await create_points(
        app_client,
        source["id"],
        point_item("outlet_temp"),
        point_item("inlet_temp"),
    )
    bound = batch["items"][1]
    await bind_point(app_client, node_key=bound["node_key"], name="一号大屏")
    response = await app_client.post(
        BATCH_DELETE,
        json={
            "point_ids": [item["id"] for item in batch["items"]],
            "is_forced": True,
        },
    )
    assert response.status_code == 204
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(listed)["items"] == []


async def test_a_ledger_column_blocks_single_delete_until_forced(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账列引用会阻断单点删除且强制删除不回显台账内部名称。

    Args: app_client。
    """
    source = await create_source(app_client)
    point = (await create_points(app_client, source["id"]))["items"][0]
    table = await create_table(app_client, name="内部台账")
    column = await create_column(
        app_client,
        table["id"],
        key="内部均温",
        source="point",
        node_key=point["node_key"],
        agg="avg",
    )

    response = await app_client.delete(f"{POINTS}/{point['id']}")
    assert response.status_code == 409, response.text
    body = envelope(response)
    assert body["code"] == 41105
    assert "1 个台账列" in body["message"]
    assert "内部台账" not in response.text
    assert "内部均温" not in response.text
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert [item["id"] for item in payload(listed)["items"]] == [point["id"]]

    forced = await app_client.delete(
        f"{POINTS}/{point['id']}", params={"force": "true"}
    )
    assert forced.status_code == 204, forced.text
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(listed)["items"] == []
    columns = await app_client.get(columns_url(table["id"]))
    assert any(
        item["id"] == column["id"] and item["node_key"] == point["node_key"]
        for item in payload(columns)
    )


async def _bind_mixed_references(
    client: httpx.AsyncClient, ledger_key: str, screen_key: str
) -> None:
    """建立台账独占引用以及大屏与台账重叠引用的测试数据。

    Args: client, ledger_key, screen_key。
    """
    table = await create_table(client)
    for key, point_key in (
        ("均温", ledger_key),
        ("峰值", ledger_key),
        ("看板均温", screen_key),
    ):
        await create_column(
            client,
            table["id"],
            key=key,
            source="point",
            node_key=point_key,
            agg="avg",
        )
    await bind_point(client, node_key=screen_key, name="测试大屏")


async def test_a_mixed_batch_reports_each_bound_point_and_keeps_all_points(
    app_client: httpx.AsyncClient,
) -> None:
    """验证混合引用批量删除分别报告各受阻点位并支持强制整批删除。

    Args: app_client。
    """
    source = await create_source(app_client)
    ledger, screen, free = (
        await create_points(
            app_client,
            source["id"],
            point_item("ledger_temp", name="只绑台账"),
            point_item("screen_temp", name="大屏台账共用"),
            point_item("free_temp", name="无引用"),
        )
    )["items"]
    await _bind_mixed_references(
        app_client, ledger["node_key"], screen["node_key"]
    )
    request = {"point_ids": [ledger["id"], screen["id"], free["id"]]}

    response = await app_client.post(BATCH_DELETE, json=request)
    assert response.status_code == 409, response.text
    body = envelope(response)
    assert body["code"] == 41105
    details = {item["field"]: item["message"] for item in body["details"]}
    assert set(details) == {
        f"points[{ledger['id']}]",
        f"points[{screen['id']}]",
    }
    assert "2 个台账列" in details[f"points[{ledger['id']}]"]
    assert "1 张大屏" in details[f"points[{screen['id']}]"]
    assert "1 个台账列" in details[f"points[{screen['id']}]"]
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert {item["id"] for item in payload(listed)["items"]} == set(
        request["point_ids"]
    )

    forced = await app_client.post(
        BATCH_DELETE, json={**request, "is_forced": True}
    )
    assert forced.status_code == 204, forced.text
    listed = await app_client.get(POINTS, params={"source_id": source["id"]})
    assert payload(listed)["items"] == []
