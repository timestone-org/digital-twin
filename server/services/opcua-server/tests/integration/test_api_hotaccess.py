"""验证节点访问级别热更新及其失败降级为待重启的契约。"""

import logging
import uuid
from collections.abc import Callable
from typing import Any, cast

import httpx
import pytest
from asyncua import Client, ua

from lib.db import Database
from opcua_server.apps.instance.deps import PERM_MANAGE, PERM_OPERATE, PERM_VIEW
from opcua_server.apps.instance.services.node_service import NodeRuntimeSync
from opcua_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
LOOPBACK = "127.0.0.1"  # 本机回环测试地址
OK = 200  # 成功状态码
CREATED = 201  # 创建成功状态码
CONFLICT = 409  # 状态冲突状态码
READ_ONLY = 1  # 只读访问级别掩码
READ_WRITE = 3  # 读写访问级别掩码

Headers = Callable[..., dict[str, str]]


async def _instance(
    client: httpx.AsyncClient, headers: Headers, *, should_start: bool
) -> tuple[str, str]:
    """创建测试实例并按需启动。Args: client, headers, should_start。"""
    created = await client.post(
        INSTANCES,
        json={
            "name": "hot-access-host",
            "namespace_uri": "urn:test:hotaccess",
            "security_policies": ["NoSecurity"],
            "is_anonymous_allowed": True,
        },
        headers=headers(PERM_MANAGE),
    )
    assert created.status_code == CREATED, created.text
    data = created.json()["data"]
    if should_start:
        started = await client.post(
            f"{INSTANCES}/{data['id']}:start", headers=headers(PERM_OPERATE)
        )
        assert started.status_code == OK, started.text
    path = str(data["endpoint_path"]).lstrip("/")
    return str(data["id"]), f"opc.tcp://{LOOPBACK}:{data['port']}/{path}"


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
        "identifier": "Valve01",
        "browse_name": "Valve",
        "data_type": "int32",
        "initial_value": 7,
        "access_level": READ_WRITE,
    }
    body.update(overrides)
    response = await client.post(
        f"{INSTANCES}/{instance_id}/nodes",
        json=body,
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED, response.text
    return dict(response.json()["data"]["node"])


async def _set_access(
    client: httpx.AsyncClient,
    headers: Headers,
    target: tuple[str, str],
    level: int,
) -> httpx.Response:
    """更新指定节点的访问级别。Args: client, headers, target, level。"""
    instance_id, node_id = target
    return await client.put(
        f"{INSTANCES}/{instance_id}/nodes/{node_id}",
        json={"access_level": level},
        headers=headers(PERM_MANAGE),
    )


@pytest.mark.usefixtures("clean_tables")
async def test_lowering_access_level_blocks_a_live_client_write_at_once(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证收回可写位后即时拒绝在线客户端写入。Args: client, sign_headers。"""
    instance_id, endpoint = await _instance(
        client, sign_headers, should_start=True
    )
    node = await _node(client, sign_headers, instance_id)
    async with Client(url=endpoint) as upstream:
        handle = upstream.get_node(str(node["node_id"]))
        await handle.write_value(ua.Variant(11, ua.VariantType.Int32))
        saved = await _set_access(
            client, sign_headers, (instance_id, str(node["id"])), READ_ONLY
        )
        assert saved.status_code == OK, saved.text
        assert saved.json()["data"]["pending_fields"] == []
        with pytest.raises(ua.UaStatusCodeError, match="BadUserAccessDenied"):
            await handle.write_value(ua.Variant(22, ua.VariantType.Int32))


@pytest.mark.usefixtures("clean_tables")
async def test_a_failed_hot_apply_degrades_to_pending_restart(
    client: httpx.AsyncClient,
    sign_headers: Headers,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证热更新失败时降级为待重启并记录告警。

    Args: client, sign_headers, monkeypatch, caplog。
    """
    instance_id, _ = await _instance(client, sign_headers, should_start=True)
    node = await _node(client, sign_headers, instance_id)

    async def _refuse(*_args: object, **_kwargs: object) -> None:
        """模拟运行时拒绝改写节点可写属性。Args: _args, _kwargs。"""
        raise RuntimeError("模拟地址空间拒绝改写")

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance."
        "RunningInstance.set_node_writable",
        _refuse,
    )
    with caplog.at_level(logging.WARNING):
        saved = await _set_access(
            client, sign_headers, (instance_id, str(node["id"])), READ_ONLY
        )
    assert saved.status_code == OK, saved.text
    assert saved.json()["data"]["pending_fields"] == ["access_level"]
    assert "opcua_access_rewrite_degraded" in caplog.text
    detail = await client.get(
        f"{INSTANCES}/{instance_id}", headers=sign_headers(PERM_VIEW)
    )
    assert detail.json()["data"]["has_pending_restart"] is True


@pytest.mark.usefixtures("clean_tables")
async def test_access_level_saved_while_stopped_reports_nothing_pending(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证停机实例保存访问级别时不标记待重启字段。

    Args: client, sign_headers。
    """
    instance_id, _ = await _instance(client, sign_headers, should_start=False)
    node = await _node(
        client, sign_headers, instance_id, access_level=READ_ONLY
    )
    saved = await _set_access(
        client, sign_headers, (instance_id, str(node["id"])), READ_WRITE
    )
    assert saved.status_code == OK, saved.text
    assert saved.json()["data"]["pending_fields"] == []


@pytest.mark.usefixtures("clean_tables")
async def test_raising_access_level_frees_a_live_client_write_at_once(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证开放可写位后允许在线客户端立即写入。Args: client, sign_headers。"""
    instance_id, endpoint = await _instance(
        client, sign_headers, should_start=True
    )
    node = await _node(
        client, sign_headers, instance_id, access_level=READ_ONLY
    )
    async with Client(url=endpoint) as upstream:
        handle = upstream.get_node(str(node["node_id"]))
        with pytest.raises(ua.UaStatusCodeError, match="BadUserAccessDenied"):
            await handle.write_value(ua.Variant(11, ua.VariantType.Int32))
        saved = await _set_access(
            client, sign_headers, (instance_id, str(node["id"])), READ_WRITE
        )
        assert saved.json()["data"]["pending_fields"] == []
        await handle.write_value(ua.Variant(22, ua.VariantType.Int32))
        assert await handle.read_value() == 22


@pytest.mark.usefixtures("clean_tables")
async def test_hot_applied_access_level_governs_the_management_write_too(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证热更新后的访问级别同步约束管理面写操作。

    Args: client, sign_headers。
    """
    instance_id, _ = await _instance(client, sign_headers, should_start=True)
    node = await _node(client, sign_headers, instance_id)
    await _set_access(
        client, sign_headers, (instance_id, str(node["id"])), READ_ONLY
    )
    refused = await client.post(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}:write",
        json={"value": 33},
        headers=sign_headers(PERM_OPERATE),
    )
    assert refused.status_code == CONFLICT
    assert refused.json()["code"] == 42109


@pytest.mark.usefixtures("clean_tables")
async def test_a_failed_hot_apply_keeps_the_saved_access_level(
    client: httpx.AsyncClient,
    sign_headers: Headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证热更新失败时保留已保存的访问级别配置。

    Args: client, sign_headers, monkeypatch。
    """
    instance_id, _ = await _instance(client, sign_headers, should_start=True)
    node = await _node(client, sign_headers, instance_id)

    async def _refuse(*_args: object, **_kwargs: object) -> None:
        """模拟运行时拒绝改写节点可写属性。Args: _args, _kwargs。"""
        raise RuntimeError("模拟地址空间拒绝改写")

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance."
        "RunningInstance.set_node_writable",
        _refuse,
    )
    await _set_access(
        client, sign_headers, (instance_id, str(node["id"])), READ_ONLY
    )
    stored = await client.get(
        f"{INSTANCES}/{instance_id}/nodes/{node['id']}",
        headers=sign_headers(PERM_VIEW),
    )
    assert stored.json()["data"]["access_level"] == READ_ONLY


@pytest.mark.usefixtures("clean_tables")
async def test_access_level_saved_while_stopped_applies_on_next_start(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证停机期间保存的访问级别在下次启动时生效。

    Args: client, sign_headers。
    """
    instance_id, endpoint = await _instance(
        client, sign_headers, should_start=False
    )
    node = await _node(
        client, sign_headers, instance_id, access_level=READ_ONLY
    )
    await _set_access(
        client, sign_headers, (instance_id, str(node["id"])), READ_WRITE
    )
    started = await client.post(
        f"{INSTANCES}/{instance_id}:start", headers=sign_headers(PERM_OPERATE)
    )
    assert started.status_code == OK, started.text
    async with Client(url=endpoint) as upstream:
        handle = upstream.get_node(str(node["node_id"]))
        await handle.write_value(ua.Variant(44, ua.VariantType.Int32))
        assert await handle.read_value() == 44


@pytest.mark.usefixtures("clean_tables")
async def test_object_node_access_level_change_is_a_quiet_no_op(
    client: httpx.AsyncClient, sign_headers: Headers
) -> None:
    """验证对象节点修改访问级别时不报错且不标记待重启。

    Args: client, sign_headers。
    """
    instance_id, _ = await _instance(client, sign_headers, should_start=True)
    node = await _node(
        client,
        sign_headers,
        instance_id,
        identifier="Plant",
        browse_name="Plant",
        node_class="object",
        data_type=None,
        initial_value=None,
        access_level=READ_ONLY,
    )
    saved = await _set_access(
        client, sign_headers, (instance_id, str(node["id"])), READ_WRITE
    )
    assert saved.status_code == OK, saved.text
    assert saved.json()["data"]["pending_fields"] == []
    detail = await client.get(
        f"{INSTANCES}/{instance_id}", headers=sign_headers(PERM_VIEW)
    )
    assert detail.json()["data"]["has_pending_restart"] is False


class _RefusingRunning:
    """拒绝可写属性热更新的运行实例替身。"""

    async def set_node_writable(
        self, _identifier: str, *, is_writable: bool
    ) -> None:
        """抛出异常以模拟热更新失败。Args: _identifier, is_writable。"""
        raise RuntimeError(f"模拟热改失败 is_writable={is_writable}")


class _RefusingSupervisor:
    """返回拒绝热更新实例替身的管理器替身。"""

    def find(self, _instance_id: object) -> _RefusingRunning:
        """返回拒绝热更新的运行实例替身。Args: _instance_id。"""
        return _RefusingRunning()


async def test_a_degraded_rewrite_tolerates_a_vanished_instance_row(
    database: Database,
) -> None:
    """验证热更新降级时允许目标实例记录已不存在。Args: database。"""
    sync = NodeRuntimeSync(
        database=database, supervisor=cast(Any, _RefusingSupervisor())
    )
    applied = await sync.rewrite_access(uuid.uuid4(), "ghost", is_writable=True)
    assert applied is False
