"""验证实例开机自启行为及单实例故障隔离契约。"""

import socket
from collections.abc import Callable
from typing import Any, cast

import httpx
import pytest

from opcua_server.apps.instance.deps import PERM_MANAGE, PERM_VIEW
from opcua_server.container import Container
from opcua_server.settings import API_PREFIX

pytestmark = pytest.mark.requires_postgres

INSTANCES = f"{API_PREFIX}/instances"  # 实例管理接口路径
CREATED = 201  # 创建成功状态码

Headers = Callable[..., dict[str, str]]


def _container(transport: httpx.ASGITransport) -> Container:
    """从 ASGI 传输层获取应用服务容器。Args: transport。"""
    state = cast(Any, transport.app).state
    return cast(Container, state.container)


async def _create(
    client: httpx.AsyncClient,
    headers: Headers,
    name: str,
    *,
    is_autostart: bool,
) -> str:
    """创建指定自启标志的测试实例。

    Args: client, headers, name, is_autostart。
    """
    response = await client.post(
        INSTANCES,
        json={
            "name": name,
            "namespace_uri": f"urn:test:{name}",
            "security_policies": ["NoSecurity"],
            "is_autostart": is_autostart,
        },
        headers=headers(PERM_MANAGE),
    )
    assert response.status_code == CREATED
    return str(response.json()["data"]["id"])


@pytest.mark.usefixtures("clean_tables")
async def test_autostart_only_starts_flagged_instances(
    client: httpx.AsyncClient,
    app: httpx.ASGITransport,
    sign_headers: Headers,
) -> None:
    """验证自启流程仅启动标记为自启的实例。Args: client, app, sign_headers。"""
    wanted = await _create(client, sign_headers, "auto-on", is_autostart=True)
    skipped = await _create(
        client, sign_headers, "auto-off", is_autostart=False
    )

    await _container(app).instances.autostart()

    running = await client.get(
        f"{INSTANCES}/{wanted}", headers=sign_headers(PERM_VIEW)
    )
    stopped = await client.get(
        f"{INSTANCES}/{skipped}", headers=sign_headers(PERM_VIEW)
    )
    assert running.json()["data"]["is_running"] is True
    assert stopped.json()["data"]["is_running"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_autostart_applies_pending_configuration(
    client: httpx.AsyncClient,
    app: httpx.ASGITransport,
    sign_headers: Headers,
) -> None:
    """验证自启流程在实例停止后能应用待重启配置。

    Args: client, app, sign_headers。
    """
    instance_id = await _create(client, sign_headers, "auto", is_autostart=True)
    path = f"{INSTANCES}/{instance_id}"
    container = _container(app)
    await container.instances.autostart()
    updated = await client.put(
        path,
        json={"namespace_uri": "urn:test:updated"},
        headers=sign_headers(PERM_MANAGE),
    )
    assert updated.json()["data"]["has_pending_restart"] is True

    await container.instances.autostart()
    detail = await client.get(path, headers=sign_headers(PERM_VIEW))
    assert detail.json()["data"]["has_pending_restart"] is True

    await container.supervisor.stop_all()
    stopped = await client.get(path, headers=sign_headers(PERM_VIEW))
    assert stopped.json()["data"]["has_pending_restart"] is False

    await container.instances.autostart()
    detail = await client.get(path, headers=sign_headers(PERM_VIEW))
    assert detail.json()["data"]["is_running"] is True
    assert detail.json()["data"]["has_pending_restart"] is False


@pytest.mark.usefixtures("clean_tables")
async def test_autostart_survives_a_port_conflict(
    client: httpx.AsyncClient,
    app: httpx.ASGITransport,
    sign_headers: Headers,
) -> None:
    """验证单个实例端口冲突不阻塞其余自启实例启动。

    Args: client, app, sign_headers。
    """
    container = _container(app)
    first = await _create(client, sign_headers, "auto-a", is_autostart=True)
    second = await _create(client, sign_headers, "auto-b", is_autostart=True)

    detail = await client.get(
        f"{INSTANCES}/{first}", headers=sign_headers(PERM_VIEW)
    )
    blocker = socket.socket()
    blocker.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    blocker.bind(("0.0.0.0", int(detail.json()["data"]["port"])))  # noqa: S104
    blocker.listen(1)
    try:
        await container.instances.autostart()
    finally:
        blocker.close()

    survivor = await client.get(
        f"{INSTANCES}/{second}", headers=sign_headers(PERM_VIEW)
    )
    assert survivor.json()["data"]["is_running"] is True
