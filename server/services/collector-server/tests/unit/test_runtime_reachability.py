"""验证工控网可达性自检的端点解析与探测行为。"""

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import pytest

from collector_server.apps.collect.runtime.reachability import (
    endpoint_target,
    is_reachable,
    unreachable_codes,
)

CLOSED_PORT = 1  # 未监听且连接必拒的测试端口


@pytest.mark.parametrize(
    ("endpoint", "expected"),
    [
        ("opc.tcp://10.0.0.9:4840/line-1", ("10.0.0.9", 4840)),
        ("opc.tcp://plc-1:4840", ("plc-1", 4840)),
        ("http://example:8080/api", ("example", 8080)),
        ("opc.tcp://plc-1", None),
        ("opc.tcp://[10.0.0.1:4840", None),
        ("opc.tcp://10.0.0.1:abc", None),
        ("opc.tcp://10.0.0.1:484000", None),
        ("", None),
    ],
    ids=[
        "ip",
        "hostname",
        "http",
        "no-port",
        "bad-ipv6",
        "non-int-port",
        "out-of-range-port",
        "empty",
    ],
)
def test_endpoint_target(
    endpoint: str, expected: tuple[str, int] | None
) -> None:
    """验证端点字符串解析出主机与端口或 None。Args: endpoint, expected。"""
    assert endpoint_target(endpoint) == expected


@pytest.fixture
async def listener() -> AsyncIterator[int]:
    """启动本地临时监听端口并返回端口号。"""

    async def handle(
        _reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        """立即关闭接受的连接。Args: _reader, writer。"""
        writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    async with server:
        yield int(port)


async def test_a_listening_port_is_reachable(listener: int) -> None:
    """验证监听中的端口被判定为可达。Args: listener。"""
    assert await is_reachable("127.0.0.1", listener, timeout_s=2.0) is True


async def test_a_closed_port_is_not_reachable() -> None:
    """验证关闭端口被判定为不可达。"""
    assert await is_reachable("127.0.0.1", CLOSED_PORT, timeout_s=2.0) is False


async def test_unreachable_sources_are_named(
    build_source: Any, listener: int
) -> None:
    """验证返回所有不可达数据源编码。Args: build_source, listener。"""
    unreachable = await unreachable_codes(
        [
            build_source(code="up", endpoint=f"opc.tcp://127.0.0.1:{listener}"),
            build_source(
                code="down", endpoint=f"opc.tcp://127.0.0.1:{CLOSED_PORT}"
            ),
        ],
        timeout_s=2.0,
    )
    assert unreachable == ["down"]


async def test_a_source_without_a_port_is_not_probed(build_source: Any) -> None:
    """验证缺少端口的数据源不会被探测为不可达。Args: build_source。"""
    unreachable = await unreachable_codes(
        [build_source(code="mystery", endpoint="opc.tcp://plc-1")],
        timeout_s=2.0,
    )
    assert unreachable == []
