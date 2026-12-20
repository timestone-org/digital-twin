"""验证运行中实例热增删节点及父子层级契约。"""

from collections.abc import Callable
from typing import Any

import httpx
import pytest
from asyncua import Client, ua

from opcua_server.apps.instance.deps import PERM_MANAGE, PERM_OPERATE, PERM_VIEW
from opcua_server.apps.instance.errors import NodeIdentifierTaken
from opcua_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
LOOPBACK = "127.0.0.1"  # 本机回环测试地址
OK = 200  # 成功状态码
CREATED = 201  # 创建成功状态码
NO_CONTENT = 204  # 无内容响应状态码
BAD_REQUEST = 400  # 参数错误状态码
NOT_FOUND = 404  # 资源不存在状态码

Headers = Callable[..., dict[str, str]]


async def _running(
    client: httpx.AsyncClient, headers: Headers
) -> tuple[str, str]:
    """创建并启动测试实例，返回实例标识与本地连接地址。

    Args: client, headers。
    """
    created = await client.post(
        INSTANCES,
        json={
            "name": "hot-host",
            "namespace_uri": "urn:test:hot",
            "security_policies": ["NoSecurity"],
            "is_anonymous_allowed": True,
        },
        headers=headers(PERM_MANAGE),
    )
    assert created.status_code == CREATED, created.text
    data = created.json()["data"]
    started = await client.post(
        f"{INSTANCES}/{data['id']}:start", headers=headers(PERM_OPERATE)
    )
    assert started.status_code == OK, started.text
    path = str(data["endpoint_path"]).lstrip("/")
    return str(data["id"]), f"opc.tcp://{LOOPBACK}:{data['port']}/{path}"


async def _create(
    client: httpx.AsyncClient,
    headers: Headers,
    instance_id: str,
    **overrides: Any,
) -> httpx.Response:
    """在指定实例下创建节点。Args: client, headers, instance_id, overrides。"""
    body: dict[str, Any] = {
        "identifier": "Hot01",
        "browse_name": "HotPoint",
        "data_type": "int32",
        "initial_value": 7,
        "access_level": 3,
    }
    body.update(overrides)
    return await client.post(
        f"{INSTANCES}/{instance_id}/nodes",
        json=body,
        headers=headers(PERM_MANAGE),
    )


@pytest.mark.usefixtures("clean_tables")
async def test_node_added_through_the_api_is_visible_to_a_real_client(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证通过管理接口新增的节点对在线客户端立即可见。

    Args: client, sign_headers。
    """
    instance_id, endpoint = await _running(client, sign_headers)
    async with Client(url=endpoint) as upstream:
        response = await _create(client, sign_headers, instance_id)
        assert response.status_code == CREATED, response.text
        node_id = str(response.json()["data"]["node"]["node_id"])
        assert await upstream.get_node(node_id).read_value() == 7


@pytest.mark.usefixtures("clean_tables")
async def test_a_hot_added_node_reports_nothing_pending(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证热新增节点不返回待重启字段。Args: client, sign_headers。"""
    instance_id, _ = await _running(client, sign_headers)
    response = await _create(client, sign_headers, instance_id)
    assert response.json()["data"]["pending_fields"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_deleting_a_node_removes_it_for_a_real_client_at_once(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证删除节点后在线客户端立即无法读取该节点。

    Args: client, sign_headers。
    """
    instance_id, endpoint = await _running(client, sign_headers)
    created = await _create(client, sign_headers, instance_id)
    node = created.json()["data"]["node"]
    async with Client(url=endpoint) as upstream:
        assert await upstream.get_node(str(node["node_id"])).read_value() == 7
        removed = await client.delete(
            f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
            headers=sign_headers(PERM_MANAGE),
        )
        assert removed.status_code == NO_CONTENT
        with pytest.raises(ua.UaStatusCodeError):
            await upstream.get_node(str(node["node_id"])).read_value()


@pytest.mark.usefixtures("clean_tables")
async def test_a_failed_hot_add_leaves_no_row_behind(
    client: httpx.AsyncClient,
    sign_headers: Headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证热新增节点失败后不会在库中残留记录。

    Args: client, sign_headers, monkeypatch。
    """
    instance_id, _ = await _running(client, sign_headers)

    async def _refuse(*_args: object, **_kwargs: object) -> None:
        """模拟运行时拒绝新增节点。Args: _args, _kwargs。"""
        raise NodeIdentifierTaken("模拟地址空间拒绝加入")

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.RunningInstance.add_node",
        _refuse,
    )
    failed = await _create(client, sign_headers, instance_id)
    assert failed.status_code >= BAD_REQUEST
    listed = await client.get(
        f"{INSTANCES}/{instance_id}/nodes", headers=sign_headers(PERM_VIEW)
    )
    assert listed.json()["data"]["items"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_method_node_class_is_refused_with_a_reason(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证创建方法类型节点时返回错误及原因。Args: client, sign_headers。"""
    instance_id, _ = await _running(client, sign_headers)
    response = await _create(
        client, sign_headers, instance_id, node_class="method"
    )
    assert response.status_code == BAD_REQUEST
    assert "method" in response.json()["message"]


@pytest.mark.usefixtures("clean_tables")
async def test_a_refused_method_node_is_not_stored(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证被拒绝的方法节点不会写入存储。Args: client, sign_headers。"""
    instance_id, _ = await _running(client, sign_headers)
    await _create(client, sign_headers, instance_id, node_class="method")
    listed = await client.get(
        f"{INSTANCES}/{instance_id}/nodes", headers=sign_headers(PERM_VIEW)
    )
    assert listed.json()["data"]["items"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_an_unknown_parent_is_rejected(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证引用不存在的父节点时返回未找到错误。Args: client, sign_headers。"""
    instance_id, _ = await _running(client, sign_headers)
    response = await _create(
        client,
        sign_headers,
        instance_id,
        parent_id="00000000-0000-0000-0000-0000000000ff",
    )
    assert response.status_code == NOT_FOUND


@pytest.mark.usefixtures("clean_tables")
async def test_a_child_is_reachable_by_browse_path_from_the_client(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证热新增的子节点可通过浏览路径被客户端访问。

    Args: client, sign_headers。
    """
    instance_id, endpoint = await _running(client, sign_headers)
    parent = await _create(
        client,
        sign_headers,
        instance_id,
        identifier="Plant",
        browse_name="Plant",
        node_class="object",
        data_type=None,
        initial_value=None,
    )
    assert parent.status_code == CREATED, parent.text
    child = await _create(
        client,
        sign_headers,
        instance_id,
        identifier="Plant.Temp",
        browse_name="Temperature",
        parent_id=parent.json()["data"]["node"]["id"],
    )
    assert child.status_code == CREATED, child.text
    async with Client(url=endpoint) as upstream:
        found = await upstream.get_objects_node().get_child(
            ["2:Plant", "2:Temperature"]
        )
        assert found.nodeid.to_string() == str(
            child.json()["data"]["node"]["node_id"]
        )
