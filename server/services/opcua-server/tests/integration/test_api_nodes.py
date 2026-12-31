"""验证节点管理接口的标识规则、读写权限、幂等与修订号契约。"""

from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from sqlalchemy import text

from lib.db import Database
from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
)
from opcua_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
OK = 200  # 成功状态码
CREATED = 201  # 创建成功状态码
BAD_REQUEST = 400  # 参数错误状态码
FORBIDDEN = 403  # 权限不足状态码
NOT_FOUND = 404  # 资源不存在状态码
CONFLICT = 409  # 状态冲突状态码

Headers = Callable[..., dict[str, str]]


async def _instance(client: httpx.AsyncClient, headers: Headers) -> str:
    """创建测试实例并返回实例标识。Args: client, headers。"""
    response = await client.post(
        INSTANCES,
        json={
            "name": "nodes-host",
            "namespace_uri": "urn:test:nodes",
            "security_policies": ["NoSecurity"],
        },
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED
    return str(response.json()["data"]["id"])


async def _node(
    client: httpx.AsyncClient,
    headers: Headers,
    instance_id: str,
    **overrides: Any,
) -> dict[str, Any]:
    """在指定实例下创建测试节点。

    Args: client, headers, instance_id, overrides。
    """
    body: dict[str, Any] = {
        "identifier": "Temp01",
        "browse_name": "Temperature",
        "data_type": "double",
        "initial_value": 20.5,
        "access_level": 3,
    }
    body.update(overrides)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/nodes",
        json=body,
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED, response.text
    return dict(response.json()["data"]["node"])


@pytest.mark.usefixtures("clean_tables")
async def test_cleanup_allows_recreating_an_instance_while_a_reader_is_open(
    client: httpx.AsyncClient,
    sign_headers: Headers,
    database: Database,
    clear_instances: Callable[[], Awaitable[None]],
) -> None:
    """验证并发读事务存在时清理后仍可重建同名实例。

    Args: client, sign_headers, database, clear_instances。
    """
    instance_id = await _instance(client, sign_headers)
    await _node(client, sign_headers, instance_id)

    async with database.session() as reader:
        await reader.execute(text("SELECT id FROM opcua_nodes"))
        await clear_instances()
        assert await _instance(client, sign_headers) != instance_id


@pytest.mark.usefixtures("clean_tables")
async def test_node_id_uses_the_pinned_namespace_index(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证节点标识使用固定命名空间索引。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    assert node["node_id"] == "ns=2;s=Temp01"


@pytest.mark.usefixtures("clean_tables")
async def test_numeric_identifier_uses_the_i_form(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证数字型节点标识使用 i= 格式拼装。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(
        client,
        sign_headers,
        instance_id,
        identifier="1001",
        identifier_kind="numeric",
    )
    assert node["node_id"] == "ns=2;i=1001"


@pytest.mark.usefixtures("clean_tables")
async def test_duplicate_identifier_is_rejected_not_renamed(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证重复节点标识直接返回冲突而不自动改名。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    await _node(client, sign_headers, instance_id)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/nodes",
        json={
            "identifier": "Temp01",
            "browse_name": "Another",
            "data_type": "double",
        },
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == CONFLICT
    assert response.json()["code"] == 42107


@pytest.mark.usefixtures("clean_tables")
async def test_identifier_cannot_be_changed(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证更新节点接口拒绝修改标识字段。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    response = await client.put(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        json={"identifier": "Renamed"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == BAD_REQUEST


@pytest.mark.usefixtures("clean_tables")
async def test_value_read_is_not_live_when_stopped(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证停止态实例读取节点返回非实时初值。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    response = await client.get(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}/value",
        headers=sign_headers(PERM_VIEW),
    )
    body = response.json()["data"]
    assert body["is_live"] is False
    assert body["value"] == 20.5


@pytest.mark.usefixtures("clean_tables")
async def test_node_configuration_preserves_the_live_type_until_restart(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证节点配置修改在重启前保留运行态类型与数值。

    Args: client, sign_headers。
    """
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    instance = f"{INSTANCES}/{instance_id}"
    path = f"{instance}/nodes/{node['id']}"
    operator = sign_headers(PERM_OPERATE)
    viewer = sign_headers(PERM_VIEW)
    started = await client.post(f"{instance}:start", headers=operator)
    assert started.status_code == OK, started.text

    updated = await client.put(
        path,
        json={
            "browse_name": "Alarm",
            "data_type": "boolean",
            "initial_value": False,
        },
        headers=sign_headers(PERM_MANAGE),
    )
    assert updated.status_code == OK, updated.text
    saved = updated.json()["data"]
    assert saved["pending_fields"] == [
        "browse_name",
        "data_type",
        "initial_value",
    ]
    assert saved["node"]["node_id"] == node["node_id"]
    live = (await client.get(f"{path}/value", headers=viewer)).json()["data"]
    assert (live["data_type"], live["value"]) == ("double", 20.5)

    restarted = await client.post(f"{instance}:restart", headers=operator)
    assert restarted.status_code == OK, restarted.text
    live = (await client.get(f"{path}/value", headers=viewer)).json()["data"]
    assert live["data_type"] == "boolean"
    assert live["value"] is False


@pytest.mark.usefixtures("clean_tables")
@pytest.mark.parametrize(
    ("before", "after"),
    [(("double", 1.0), ("int32", 1)), (("int32", 0), ("boolean", False))],
    ids=["float-to-integer", "integer-to-boolean"],
)
async def test_changing_data_type_saves_the_initial_value_with_its_new_type(
    client: httpx.AsyncClient,
    sign_headers: Headers,
    before: tuple[str, object],
    after: tuple[str, object],
) -> None:
    """验证变更数据类型时按新类型保存初始值。

    Args: client, sign_headers, before, after。
    """
    instance = await _instance(client, sign_headers)
    node = await _node(
        client,
        sign_headers,
        instance,
        data_type=before[0],
        initial_value=before[1],
    )
    response = await client.put(
        f"{INSTANCES}/{instance}/nodes/{node['id']}",
        json={"data_type": after[0], "initial_value": after[1]},
        headers=sign_headers(PERM_MANAGE),
    )
    assert response.status_code == OK, response.text
    saved = response.json()["data"]["node"]["initial_value"]
    assert type(saved) is type(after[1])
    assert saved == after[1]


@pytest.mark.usefixtures("clean_tables")
async def test_write_requires_operate_not_view(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证节点写值接口拒绝仅具查看权限的请求。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
        json={"value": 30.0},
        headers=sign_headers(PERM_VIEW),
    )
    assert response.status_code == FORBIDDEN


@pytest.mark.usefixtures("clean_tables")
async def test_write_to_stopped_instance_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证向停止态实例写入节点值返回冲突错误。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
        json={"value": 30.0},
        headers=sign_headers(PERM_OPERATE),
    )
    assert response.status_code == CONFLICT
    assert response.json()["code"] == 42105


@pytest.mark.usefixtures("clean_tables")
async def test_written_value_does_not_reach_the_database(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证运行态写入值不修改持久化的初始值配置。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    written = await client.post(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
        json={"value": 42.0},
        headers=sign_headers(PERM_OPERATE),
    )
    assert written.status_code == OK
    assert written.json()["data"]["value"] == 42.0

    definition = await client.get(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        headers=sign_headers(PERM_VIEW),
    )
    assert definition.json()["data"]["initial_value"] == 20.5

    await client.post(
        f"{INSTANCES}/{instance_id}:stop", headers=sign_headers(PERM_OPERATE)
    )
    after_stop = await client.get(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}/value",
        headers=sign_headers(PERM_VIEW),
    )
    assert after_stop.json()["data"]["value"] == 20.5


@pytest.mark.usefixtures("clean_tables")
async def test_write_is_idempotent_with_a_key(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证带幂等键重复写值时返回首次结果。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, instance_id)
    await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    headers = sign_headers(PERM_OPERATE)
    headers["Idempotency-Key"] = "write-once"
    first = await client.post(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
        json={"value": 11.0},
        headers=headers,
    )
    second = await client.post(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
        json={"value": 99.0},
        headers=headers,
    )
    assert first.json()["data"]["value"] == 11.0
    assert second.json()["data"]["value"] == 11.0


@pytest.mark.usefixtures("clean_tables")
async def test_one_key_reused_on_another_node_still_writes_that_node(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证同一幂等键作用于不同节点时互不冲突。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    first_node = await _node(client, sign_headers, instance_id)
    second_node = await _node(
        client, sign_headers, instance_id, identifier="Temp02"
    )
    await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    headers = sign_headers(PERM_OPERATE)
    headers["Idempotency-Key"] = "shared-key"
    for node, value in ((first_node, 11.0), (second_node, 22.0)):
        await client.post(
            f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
            json={"value": value},
            headers=headers,
        )
    read = await client.get(
        f"{INSTANCES}/{instance_id}/nodes/{second_node['id']}/value",
        headers=sign_headers(PERM_VIEW),
    )
    assert read.json()["data"]["value"] == 22.0


@pytest.mark.usefixtures("clean_tables")
async def test_node_of_another_instance_is_not_found(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证跨实例访问节点返回未找到错误。Args: client, sign_headers。"""
    first = await _instance(client, sign_headers)
    node = await _node(client, sign_headers, first)
    other = await client.post(
        INSTANCES,
        json={
            "name": "other-host",
            "namespace_uri": "urn:test:other",
            "security_policies": ["NoSecurity"],
        },
        headers=sign_headers(PERM_MANAGE),
    )
    other_id = other.json()["data"]["id"]
    response = await client.get(
        f"{INSTANCES}/{other_id}/nodes/{node['id']}",
        headers=sign_headers(PERM_VIEW),
    )
    assert response.status_code == NOT_FOUND


@pytest.mark.usefixtures("clean_tables")
async def test_live_variable_reports_its_default_string_type(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证未显式指定类型的变量节点在运行态默认报告字符串类型。

    Args: client, sign_headers。
    """
    instance_id = await _instance(client, sign_headers)
    node = await _node(
        client, sign_headers, instance_id, data_type=None, initial_value="idle"
    )
    instance = f"{INSTANCES}/{instance_id}"
    started = await client.post(
        f"{instance}:start", headers=sign_headers(PERM_OPERATE)
    )
    assert started.status_code == OK
    current = await client.get(
        f"{instance}/nodes/{node['id']}/value", headers=sign_headers(PERM_VIEW)
    )
    assert current.status_code == OK
    result = current.json()["data"]
    assert (result["is_live"], result["value"], result["data_type"]) == (
        True,
        "idle",
        "string",
    )


@pytest.mark.usefixtures("clean_tables")
async def test_instance_revision_tracks_node_catalog_mutations(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证节点增改删操作会推进实例目录修订号。Args: client, sign_headers。"""
    instance_id = await _instance(client, sign_headers)
    url = f"{INSTANCES}/{instance_id}"

    async def revision() -> str:
        """读取当前实例节点目录修订号。"""
        response = await client.get(
            f"{url}/nodes", headers=sign_headers(PERM_VIEW)
        )
        assert response.status_code == OK
        return str(response.json()["data"]["revision"])

    before = await revision()
    node = await _node(client, sign_headers, instance_id)
    after_create = await revision()
    assert after_create > before
    path = f"{url}/nodes/{node['id']}"
    updated = await client.put(
        path, json={"browse_name": "Updated"}, headers=sign_headers(PERM_MANAGE)
    )
    assert updated.status_code == OK
    after_update = await revision()
    assert after_update > after_create
    deleted = await client.delete(path, headers=sign_headers(PERM_MANAGE))
    assert deleted.status_code in (200, 204)
    assert await revision() > after_update
