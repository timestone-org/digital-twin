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


def _available_relational_targets() -> list[tuple[str, str]]:
    """收集当前环境实际可达的关系型数据库测试目标列表。"""
    targets: list[tuple[str, str]] = []
    pg_url = os.environ.get("LIB_TEST_POSTGRES_DSN", "")
    if pg_url and _reachable(pg_url, 5432):
        targets.append(("postgresql", pg_url))
    mysql_url = os.environ.get("LIB_TEST_MYSQL_DSN", "")
    if mysql_url and _reachable(mysql_url, 3306):
        targets.append(("mysql", mysql_url))
    return targets


def pytest_generate_tests(metafunc: pytest.Metafunc) -> None:
    """按可达数据库动态参数化多方言契约测试目标。

    Args: metafunc。
    """
    if "relational_target_spec" not in metafunc.fixturenames:
        return
    targets = _available_relational_targets()
    if not targets:
        targets = [("postgresql", "")]
    metafunc.parametrize(
        "relational_target_spec",
        targets,
        ids=[name for name, _ in targets],
    )


@pytest.fixture
def relational_target(
    relational_target_spec: tuple[str, str],
) -> tuple[str, str]:
    """返回可用的关系型数据库测试目标，不可达时跳过。

    Args: relational_target_spec。
    """
    dialect_name, dsn = relational_target_spec
    if not dsn:
        pytest.skip(f"本机连不到 {dialect_name}")
    return dialect_name, dsn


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
