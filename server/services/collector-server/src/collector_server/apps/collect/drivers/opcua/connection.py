"""提供 OPC UA 客户端创建、建连与会话关闭能力。"""

import asyncio
from collections.abc import Awaitable, Callable
from typing import cast

from asyncua import Client
from asyncua.client.ua_client import UASocketProtocol

from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    DriverTimeouts,
)
from lib.logging import get_logger

_logger = get_logger("collect.driver.opcua")


def build_client(connection: DriverConnection) -> Client:
    """按连接参数创建客户端实例。

    Args: connection。
    """
    client = Client(
        url=connection.endpoint, timeout=connection.timeouts.request_s
    )
    if connection.username is not None:
        client.set_user(connection.username)
    if connection.password is not None:
        client.set_password(connection.password)
    return client


async def open_session(
    client: Client,
    timeouts: DriverTimeouts,
    *,
    prepare: Callable[[Client], Awaitable[None]] | None = None,
) -> None:
    """在超时控制下建立会话并清理异常半连接。

    Args: client, timeouts, prepare。
    """
    try:
        async with asyncio.timeout(timeouts.connect_s):
            if prepare is not None:
                await prepare(client)
            await client.connect()
    except (TimeoutError, asyncio.CancelledError):
        await _abandon(client, timeouts)
        raise
    except BaseException:
        client.disconnect_socket()
        raise


async def close_session(client: Client, timeouts: DriverTimeouts) -> None:
    """在超时控制下断开当前会话。

    Args: client, timeouts。
    """
    try:
        async with asyncio.timeout(timeouts.request_s):
            await client.disconnect()
    except Exception as error:
        _logger.warning(
            "driver_disconnect_failed", "断开会话时出错", error=error
        )


async def _abandon(client: Client, timeouts: DriverTimeouts) -> None:
    """回收超时或取消产生的未完成连接。

    Args: client, timeouts。
    """
    if _has_server_session(client):
        await close_session(client, timeouts)
    else:
        client.disconnect_socket()


def _has_server_session(client: Client) -> bool:
    """判断服务端是否已分配有效会话令牌。

    Args: client。
    """
    protocol = cast("UASocketProtocol | None", client.uaclient.protocol)
    return protocol is not None and not protocol.authentication_token.is_null()
