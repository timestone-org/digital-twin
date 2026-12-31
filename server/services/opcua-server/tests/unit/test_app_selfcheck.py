"""验证服务启动自检、停机钩子顺序及推送参数上限校验契约。"""

from types import SimpleNamespace
from typing import cast

import pytest
from pydantic import SecretStr, ValidationError

from opcua_server.app import _hooks, _selfcheck
from opcua_server.container import Container
from opcua_server.settings import (
    PUBLISH_MAX_NODES_CEILING,
    PUBLISH_WINDOW_CEILING_MS,
    Settings,
)

SECRET = SecretStr("x" * 32)  # 测试用签名与服务密钥


def _settings() -> Settings:
    """构造最小有效测试配置。"""
    return Settings(
        postgres_host="h",
        postgres_user="u",
        postgres_password=SecretStr("p"),
        postgres_db="d",
        redis_host="r",
        edge_signing_secret=SECRET,
        edge_service_key=SECRET,
    )


def _container(
    *, is_database_ok: bool, is_cache_ok: bool, probed: list[str]
) -> Container:
    """构造仅包含自检依赖探测方法的容器替身。

    Args: is_database_ok, is_cache_ok, probed。
    """

    async def _database_ping() -> bool:
        """记录并模拟数据库连通性探测结果。"""
        probed.append("postgres")
        return is_database_ok

    async def _cache_ping() -> bool:
        """记录并模拟缓存连通性探测结果。"""
        probed.append("redis")
        return is_cache_ok

    return cast(
        Container,
        SimpleNamespace(
            settings=_settings(),
            database=SimpleNamespace(ping=_database_ping),
            cache=SimpleNamespace(ping=_cache_ping),
        ),
    )


async def test_selfcheck_probes_every_dependency() -> None:
    """验证启动自检会探测全部关键依赖。"""
    probed: list[str] = []
    await _selfcheck(
        _container(is_database_ok=True, is_cache_ok=True, probed=probed)
    )
    assert probed == ["postgres", "redis"]


async def test_selfcheck_does_not_raise_when_database_is_down() -> None:
    """验证数据库不可用时启动自检不抛出异常。"""
    probed: list[str] = []
    await _selfcheck(
        _container(is_database_ok=False, is_cache_ok=True, probed=probed)
    )
    assert probed == ["postgres", "redis"]


async def test_selfcheck_does_not_raise_when_cache_is_down() -> None:
    """验证缓存不可用时启动自检不抛出异常。"""
    probed: list[str] = []
    await _selfcheck(
        _container(is_database_ok=True, is_cache_ok=False, probed=probed)
    )
    assert probed == ["postgres", "redis"]


def test_shutdown_order_stops_instances_before_publisher_and_realtime() -> None:
    """验证停机钩子按实例、发布器、实时通道、缓存、数据库的顺序执行。"""

    async def _noop() -> None:
        """提供异步生命周期空操作替身。"""
        return None  # noqa: RET501

    fake = cast(
        Container,
        SimpleNamespace(
            settings=_settings(),
            instances=SimpleNamespace(autostart=_noop),
            reconciler=SimpleNamespace(reconcile=_noop),
            values=SimpleNamespace(start=_noop, stop=_noop),
            supervisor=SimpleNamespace(stop_all=_noop),
            realtime=SimpleNamespace(close=_noop),
            cache=SimpleNamespace(close=_noop, ping=_noop),
            database=SimpleNamespace(dispose=_noop, ping=_noop),
        ),
    )
    hooks = _hooks(fake)
    shutdown_names = [
        hook.name
        for hook in sorted(hooks, key=lambda item: item.shutdown_order)
        if hook.shutdown is not None
    ]
    assert shutdown_names == [
        "opcua_instances",
        "value_publisher",
        "realtime",
        "cache",
        "database",
    ]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("publish_window_ms", PUBLISH_WINDOW_CEILING_MS + 1),
        ("publish_max_nodes", PUBLISH_MAX_NODES_CEILING + 1),
    ],
)
def test_settings_reject_publish_values_above_ceilings(
    field: str, value: int
) -> None:
    """验证推送参数超出上限时配置校验直接拒绝。Args: field, value。"""
    kwargs: dict[str, object] = {
        "postgres_host": "h",
        "postgres_user": "u",
        "postgres_password": SecretStr("p"),
        "postgres_db": "d",
        "redis_host": "r",
        "edge_signing_secret": SECRET,
        "edge_service_key": SECRET,
        field: value,
    }
    with pytest.raises(ValidationError):
        Settings(**kwargs)  # type: ignore[arg-type]  # 测试动态传参
