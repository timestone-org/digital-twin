"""提供 lib 测试套件共用的全局 fixture 与外部依赖可达性探测。"""

import os
import socket
from urllib.parse import urlsplit

import pytest

from lib.logging import configure_logging


@pytest.fixture(autouse=True)
def _quiet_logging() -> None:
    """将测试期间日志级别设为 ERROR 以减少输出噪声。"""
    configure_logging(
        service="lib-test",
        role="test",
        instance="test",
        level="ERROR",
        log_format="json",
    )


def _reachable(url: str, default_port: int) -> bool:
    """检测目标地址对应端口当前是否可连通。

    Args: url, default_port。
    """
    parts = urlsplit(url)
    if parts.hostname is None:
        return False
    try:
        with socket.create_connection(
            (parts.hostname, parts.port or default_port), timeout=2
        ):
            return True
    except OSError:
        return False


@pytest.fixture(scope="session")
def postgres_dsn() -> str:
    """提供可用的 Postgres 测试连接串，不可达时跳过。"""
    url = os.environ.get("LIB_TEST_POSTGRES_DSN", "")
    if not url or not _reachable(url, 5432):
        pytest.skip("本机连不到 Postgres")
    return url


@pytest.fixture(scope="session")
def redis_url() -> str:
    """提供可用的 Redis 测试连接串，不可达时跳过。"""
    url = os.environ.get("LIB_TEST_REDIS_URL", "")
    if not url or not _reachable(url, 6379):
        pytest.skip("本机连不到 Redis")
    return url
