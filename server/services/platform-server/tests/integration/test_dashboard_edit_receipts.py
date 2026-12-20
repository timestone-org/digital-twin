"""验证批量节点编辑的版本推进、原子回滚与命令回执幂等契约。"""

import asyncio
import uuid

import httpx
import pytest

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    data_of,
    make_dashboard,
    make_node,
    make_project,
    node_body,
)
from lib.db import Database
from lib.errors import NotFound
from platform_server.apps.dashboard.schemas import (
    DashboardCreateIn,
    NodeCreateIn,
    ProjectCreateIn,
)
from platform_server.apps.dashboard.services import (
    StaticPointCatalog,
    ValidationContext,
    dashboard_service,
    node_service,
    project_service,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.node_edits import (
    EditBatch,
    EditIdentity,
    apply_edits,
    read_receipt,
)

pytestmark = pytest.mark.requires_postgres


async def test_replayed_batch_preserves_version_and_payload(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复提交相同编辑命令保留版本与回执摘要。Args: app_client。"""
    dash = await make_dashboard(
        app_client, project_id=await make_project(app_client)
    )
    target = await make_node(
        app_client,
        dashboard_id=dash["id"],
        body=node_body(module_type="text-block"),
    )
    url = f"{DASHBOARDS_URL}/{dash['id']}"
    outline = data_of(await app_client.get(url + "/node-outlines"))
    assert "config_json" not in outline["nodes"][0]
    version = outline["row_version"]
    batch = {
        "expected_version": version,
        "edits": [
            {"node_id": target["id"], "set_config": {"text": "首次写入"}}
        ],
    }
    key = str(uuid.uuid4())
    headers = {"Idempotency-Key": key}
    first = await app_client.post(
        url + ":apply-node-edits", json=batch, headers=headers
    )
    assert first.status_code == 200, first.text
    receipt = data_of(first)
    assert receipt["saved_version"] == version + 1
    assert not receipt["is_replay"]
    query = data_of(await app_client.get(url + "/edit-receipts/" + key))
    assert query["digest"] == receipt["digest"]
    repeat = data_of(
        await app_client.post(
            url + ":apply-node-edits", json=batch, headers=headers
        )
    )
    assert repeat["is_replay"]
    assert repeat["digest"] == receipt["digest"]
    await _assert_conflicts(app_client, url, batch, headers, version)


async def _assert_conflicts(
    app_client: httpx.AsyncClient,
    url: str,
    batch: dict,
    headers: dict,
    version: int,
) -> None:
    """断言同键异参与过期版本编辑均返回冲突。

    Args: app_client, url, batch, headers, version。
    """
    batch["edits"][0]["set_config"]["text"] = "异参"
    conflict = await app_client.post(
        url + ":apply-node-edits", json=batch, headers=headers
    )
    assert conflict.status_code == 409
    stale = await app_client.post(
        url + ":apply-node-edits",
        json=batch,
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert stale.status_code == 409
    assert (
        data_of(await app_client.get(url + "/node-outlines"))["row_version"]
        == version + 1
    )


async def test_invalid_second_edit_rolls_back_entire_batch(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批次中后续编辑非法时回滚全部修改且不留回执。Args: app_client。"""
    dash = await make_dashboard(
        app_client, project_id=await make_project(app_client)
    )
    ids = [
        (
            await make_node(
                app_client,
                dashboard_id=dash["id"],
                body=node_body(module_type="text-block"),
            )
        )["id"]
        for _ in range(2)
    ]
    url = f"{DASHBOARDS_URL}/{dash['id']}"
    version = data_of(await app_client.get(url + "/node-outlines"))[
        "row_version"
    ]
    key = str(uuid.uuid4())
    batch = {
        "expected_version": version,
        "edits": [
            {"node_id": ids[0], "set_config": {"text": "未提交"}},
            {"node_id": ids[1], "set_config": {"fontSize": 999999}},
        ],
    }
    response = await app_client.post(
        url + ":apply-node-edits", json=batch, headers={"Idempotency-Key": key}
    )
    assert response.status_code == 400
    assert (
        await app_client.get(url + "/edit-receipts/" + key)
    ).status_code == 404
    actual = data_of(await app_client.get(url))
    assert actual["row_version"] == version
    assert all(
        n["config_json"].get("text") != "未提交" for n in actual["nodes"]
    )


async def test_patch_config_updates_info_card_item_without_replacing_siblings(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部配置补丁仅更新目标项而不覆盖兄弟项。Args: app_client。"""
    dash = await make_dashboard(
        app_client, project_id=await make_project(app_client)
    )
    node = await make_node(
        app_client,
        dashboard_id=dash["id"],
        body={
            **node_body(module_type="info-card", client_key="pump-1"),
            "config_json": {
                "items": [
                    {
                        "label": "",
                        "valueKind": "boolean",
                        "trueText": "▶ 运行",
                        "falseText": "■ 停机",
                        "color": "#edfaff",
                    },
                    {
                        "label": "压力",
                        "valueKind": "number",
                        "unit": "MPa",
                        "precision": 2,
                    },
                ]
            },
        },
    )
    url = f"{DASHBOARDS_URL}/{dash['id']}"
    version = data_of(await app_client.get(url + "/node-outlines"))[
        "row_version"
    ]
    response = await app_client.post(
        url + ":apply-node-edits",
        json={
            "expected_version": version,
            "edits": [
                {
                    "node_id": node["id"],
                    "patch_config": {
                        "items[0].color": "var(--state-success)",
                        "items[0].falseText": "已停止",
                    },
                }
            ],
        },
        headers={"Idempotency-Key": str(uuid.uuid4())},
    )
    assert response.status_code == 200, response.text
    saved = data_of(await app_client.get(url))["nodes"][0]["config_json"]
    assert saved["items"][0]["color"] == "var(--state-success)"
    assert saved["items"][0]["falseText"] == "已停止"
    assert saved["items"][0]["trueText"] == "▶ 运行"
    assert saved["items"][1] == {
        "label": "压力",
        "valueKind": "number",
        "unit": "MPa",
        "precision": 2,
    }


@pytest.mark.usefixtures("_require_postgres")
async def test_concurrent_retries_share_one_committed_version(settings) -> None:
    """验证并发重试同一编辑命令只提交一次并共享版本。Args: settings。"""
    database = Database(
        dsn=settings.dsn(), search_path=settings.postgres_schema
    )
    catalog = load_module_catalog()
    try:
        project, screen, node, version = await _seed_concurrent_dashboard(
            database, catalog
        )
        identity = EditIdentity(screen.id, uuid.uuid4(), uuid.uuid4())
        batch = EditBatch.model_validate(
            {
                "expected_version": version,
                "edits": [
                    {
                        "node_id": str(node.id),
                        "set_config": {"text": "同一命令"},
                    }
                ],
            }
        )

        async def submit():
            """提交单次节点编辑批次并返回回执。"""
            async with database.session() as session:
                return await apply_edits(session, identity, batch, catalog)

        receipts = await asyncio.gather(submit(), submit())
        assert sorted(r.is_replay for r in receipts) == [False, True]
        assert {r.saved_version for r in receipts} == {version + 1}
        async with database.session() as session:
            with pytest.raises(NotFound):
                await read_receipt(
                    session,
                    EditIdentity(screen.id, uuid.uuid4(), identity.command),
                )
        async with database.session() as session:
            await dashboard_service.delete_dashboard(
                session, dashboard_id=screen.id
            )
            await project_service.delete_project(session, project_id=project.id)
    finally:
        await database.dispose()


async def _seed_concurrent_dashboard(database, catalog):
    """创建用于并发编辑回执测试的大屏与节点。Args: database, catalog。"""
    async with database.session() as session:
        project = await project_service.create_project(
            session,
            payload=ProjectCreateIn(name="回执-" + str(uuid.uuid4())),
        )
        screen = await dashboard_service.create_dashboard(
            session,
            payload=DashboardCreateIn(project_id=project.id, name="并发"),
        )
        node = await node_service.create_node(
            session,
            dashboard_id=screen.id,
            context=ValidationContext(catalog, StaticPointCatalog()),
            payload=NodeCreateIn.model_validate(
                node_body(module_type="text-block")
            ),
        )
        version = (
            await dashboard_service.get_dashboard(session, screen.id)
        ).row_version
    return project, screen, node, version
