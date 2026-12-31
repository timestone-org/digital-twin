"""验证内部批量节点接口的鉴权、逐项回执及实例级失败契约。"""

from collections.abc import Callable
from typing import Any
from uuid import uuid4

import httpx
import pytest

from opcua_server.apps.instance.deps import PERM_MANAGE, PERM_OPERATE
from opcua_server.settings import API_PREFIX, INTERNAL_PREFIX, Settings

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
RESOLVE = f"{INTERNAL_PREFIX}/opcua/nodes:resolve"  # 内部节点解析路径
WRITE = f"{INTERNAL_PREFIX}/opcua/nodes:write"  # 内部批量写入路径
OK = 200  # 成功状态码
CREATED = 201  # 创建成功状态码
BAD_REQUEST = 400  # 参数错误状态码
UNAUTHORIZED = 401  # 未授权状态码
NOT_FOUND = 404  # 资源不存在状态码
CONFLICT = 409  # 状态冲突状态码

Headers = Callable[..., dict[str, str]]


def _service_headers(settings: Settings) -> dict[str, str]:
    """构造携带服务级密钥的请求头。Args: settings。"""
    return {"X-Service-Key": settings.edge_service_key.get_secret_value()}


async def _instance(
    client: httpx.AsyncClient, headers: Headers, *, name: str
) -> str:
    """创建用于内部接口测试的实例。Args: client, headers, name。"""
    response = await client.post(
        INSTANCES,
        json={
            "name": name,
            "namespace_uri": f"urn:test:{name}",
            "security_policies": ["NoSecurity"],
            "is_anonymous_allowed": True,
        },
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED, response.text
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
        "identifier": "Recommend",
        "browse_name": "Recommend",
        "data_type": "string",
        "initial_value": "",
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


async def _start(
    client: httpx.AsyncClient, headers: Headers, instance_id: str
) -> None:
    """启动指定测试实例。Args: client, headers, instance_id。"""
    started = await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=headers(PERM_OPERATE)
    )
    assert started.status_code == OK, started.text


@pytest.mark.usefixtures("clean_tables")
async def test_internal_endpoints_reject_a_caller_without_the_service_key(
    client: httpx.AsyncClient,
) -> None:
    """验证缺少服务级密钥的内部调用被拒绝。Args: client。"""
    response = await client.post(
        RESOLVE, json={"instance_id": str(uuid4()), "ids": [str(uuid4())]}
    )
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_internal_endpoints_reject_a_wrong_service_key(
    client: httpx.AsyncClient,
) -> None:
    """验证携带错误服务级密钥的内部调用被拒绝。Args: client。"""
    response = await client.post(
        RESOLVE,
        json={"instance_id": str(uuid4()), "ids": [str(uuid4())]},
        headers={"X-Service-Key": "x" * 48},
    )
    assert response.status_code == UNAUTHORIZED


@pytest.mark.usefixtures("clean_tables")
async def test_resolve_reports_data_type_and_writability(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证节点解析接口返回类型、标识与可写属性。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="resolve-host")
    node = await _node(client, sign_headers, instance_id)
    response = await client.post(
        RESOLVE,
        json={"instance_id": instance_id, "ids": [node["id"]]},
        headers=_service_headers(settings),
    )
    assert response.status_code == OK, response.text
    item = response.json()["data"]["items"][0]
    assert item["is_found"] is True
    assert item["data_type"] == "string"
    assert item["node_id"] == "ns=2;s=Recommend"
    assert item["is_writable"] is True


@pytest.mark.usefixtures("clean_tables")
async def test_resolve_reports_a_missing_node_instead_of_failing(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证解析请求中缺失的节点按顺序逐项标记未找到。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="gone-host")
    node = await _node(client, sign_headers, instance_id)
    gone = str(uuid4())
    response = await client.post(
        RESOLVE,
        json={"instance_id": instance_id, "ids": [node["id"], gone]},
        headers=_service_headers(settings),
    )
    assert response.status_code == OK, response.text
    items = response.json()["data"]["items"]
    assert [item["id"] for item in items] == [node["id"], gone]
    assert [item["is_found"] for item in items] == [True, False]


@pytest.mark.usefixtures("clean_tables")
async def test_resolve_rejects_an_unknown_instance(
    client: httpx.AsyncClient, settings: Settings
) -> None:
    """验证解析不存在实例时返回未找到错误。Args: client, settings。"""
    response = await client.post(
        RESOLVE,
        json={"instance_id": str(uuid4()), "ids": [str(uuid4())]},
        headers=_service_headers(settings),
    )
    assert response.status_code == NOT_FOUND


@pytest.mark.usefixtures("clean_tables")
async def test_batch_write_lands_every_item(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证批量写入接口能同时更新多个节点值。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="write-host")
    text_node = await _node(client, sign_headers, instance_id)
    number_node = await _node(
        client,
        sign_headers,
        instance_id,
        identifier="SetA",
        browse_name="SetA",
        data_type="double",
        initial_value=0.0,
    )
    await _start(client, sign_headers, instance_id)
    response = await client.post(
        WRITE,
        json={
            "instance_id": instance_id,
            "items": [
                {"id": text_node["id"], "value": "K11+K12+K14"},
                {"id": number_node["id"], "value": 12.4},
            ],
        },
        headers=_service_headers(settings),
    )
    assert response.status_code == OK, response.text
    data = response.json()["data"]
    assert data["written_count"] == 2
    assert [item["value"] for item in data["items"]] == ["K11+K12+K14", 12.4]


@pytest.mark.usefixtures("clean_tables")
async def test_batch_write_keeps_going_past_a_failing_item(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证批量写入中单项缺失不阻塞其余项写入并返回原因。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="partial-host")
    good = await _node(client, sign_headers, instance_id)
    await _start(client, sign_headers, instance_id)
    response = await client.post(
        WRITE,
        json={
            "instance_id": instance_id,
            "items": [
                {"id": str(uuid4()), "value": "先来一个已经不在的"},
                {"id": good["id"], "value": "K11+K12"},
            ],
        },
        headers=_service_headers(settings),
    )
    assert response.status_code == OK, response.text
    data = response.json()["data"]
    assert data["written_count"] == 1
    missing, written = data["items"]
    assert missing["is_written"] is False
    assert missing["error"]
    assert written["is_written"] is True


@pytest.mark.usefixtures("clean_tables")
async def test_batch_write_reports_a_type_mismatch_on_that_item_only(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证批量写入中类型不符仅标记当前项失败。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="mismatch-host")
    number_node = await _node(
        client,
        sign_headers,
        instance_id,
        identifier="SetB",
        browse_name="SetB",
        data_type="double",
        initial_value=0.0,
    )
    text_node = await _node(client, sign_headers, instance_id)
    await _start(client, sign_headers, instance_id)
    response = await client.post(
        WRITE,
        json={
            "instance_id": instance_id,
            "items": [
                {"id": number_node["id"], "value": "不是一个数"},
                {"id": text_node["id"], "value": "K11"},
            ],
        },
        headers=_service_headers(settings),
    )
    assert response.status_code == OK, response.text
    data = response.json()["data"]
    assert data["written_count"] == 1
    assert data["items"][0]["is_written"] is False
    assert data["items"][1]["is_written"] is True


@pytest.mark.usefixtures("clean_tables")
async def test_batch_write_fails_whole_when_the_instance_is_stopped(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证目标实例停止时整批写入返回冲突错误。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="stopped-host")
    node = await _node(client, sign_headers, instance_id)
    response = await client.post(
        WRITE,
        json={
            "instance_id": instance_id,
            "items": [{"id": node["id"], "value": "K11"}],
        },
        headers=_service_headers(settings),
    )
    assert response.status_code == CONFLICT, response.text


@pytest.mark.usefixtures("clean_tables")
async def test_batch_write_replays_the_same_idempotency_key(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证同一实例重复使用幂等键时重放首次结果。

    Args: client, sign_headers, settings。
    """
    instance_id = await _instance(client, sign_headers, name="idem-host")
    node = await _node(client, sign_headers, instance_id)
    await _start(client, sign_headers, instance_id)
    body = {
        "instance_id": instance_id,
        "items": [{"id": node["id"], "value": "K11+K12"}],
    }
    headers = {**_service_headers(settings), "Idempotency-Key": "tick-1"}
    first = await client.post(WRITE, json=body, headers=headers)
    assert first.status_code == OK, first.text
    replay = await client.post(
        WRITE,
        json={
            "instance_id": instance_id,
            "items": [{"id": node["id"], "value": "换成别的"}],
        },
        headers=headers,
    )
    assert replay.status_code == OK, replay.text
    assert replay.json()["data"] == first.json()["data"]


@pytest.mark.usefixtures("clean_tables")
async def test_batch_write_isolates_same_idempotency_key_across_instances(
    client: httpx.AsyncClient, sign_headers: Headers, settings: Settings
) -> None:
    """验证不同实例复用同一幂等键时互不干扰。

    Args: client, sign_headers, settings。
    """
    first_id = await _instance(client, sign_headers, name="idem-inst-a")
    second_id = await _instance(client, sign_headers, name="idem-inst-b")
    node_a = await _node(client, sign_headers, first_id)
    node_b = await _node(client, sign_headers, second_id)
    await _start(client, sign_headers, first_id)
    await _start(client, sign_headers, second_id)
    headers = {**_service_headers(settings), "Idempotency-Key": "shared-tick"}

    res_a = await client.post(
        WRITE,
        json={
            "instance_id": first_id,
            "items": [{"id": node_a["id"], "value": "A-val"}],
        },
        headers=headers,
    )
    res_b = await client.post(
        WRITE,
        json={
            "instance_id": second_id,
            "items": [{"id": node_b["id"], "value": "B-val"}],
        },
        headers=headers,
    )
    assert res_a.status_code == OK, res_a.text
    assert res_b.status_code == OK, res_b.text
    assert res_a.json()["data"]["instance_id"] == first_id
    assert res_b.json()["data"]["instance_id"] == second_id
    assert res_b.json()["data"]["items"][0]["value"] == "B-val"


@pytest.mark.usefixtures("clean_tables")
async def test_batch_rejects_an_empty_item_list(
    client: httpx.AsyncClient, settings: Settings
) -> None:
    """验证空批量写入请求返回参数错误。Args: client, settings。"""
    response = await client.post(
        WRITE,
        json={"instance_id": str(uuid4()), "items": []},
        headers=_service_headers(settings),
    )
    assert response.status_code == BAD_REQUEST
