"""验证配置校验、值封装、幂等存储、节点同步补偿与广播主机规范化契约。"""

import asyncio
import logging
import uuid
from typing import Any, cast

import pytest
from pydantic import BaseModel, SecretStr, ValidationError

from lib.errors import Conflict
from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from opcua_server.apps.instance.endpoint import endpoint_url
from opcua_server.apps.instance.errors import NodeNotFound
from opcua_server.apps.instance.services.node_service import (
    NodeRuntimeSync,
)
from opcua_server.apps.instance.services.presenter import (
    unwrap_value,
    wrap_value,
)
from opcua_server.settings import Settings

SECRET = SecretStr("x" * 32)  # 测试用共享密钥


class _Payload(BaseModel):
    """幂等测试使用的载荷模型。"""

    value: int


def _store() -> IdempotencyStore:
    """构造基于内存缓存的幂等存储测试实例。"""
    return IdempotencyStore(cache=InMemoryCache(), namespace="opcua")


def _settings(**overrides: object) -> Settings:
    """构造服务配置测试实例。Args: overrides。"""
    base: dict[str, object] = {
        "postgres_host": "h",
        "postgres_user": "u",
        "postgres_password": SecretStr("p"),
        "postgres_db": "d",
        "redis_host": "r",
        "edge_signing_secret": SECRET,
        "edge_service_key": SECRET,
    }
    base.update(overrides)
    return Settings(**base)


def test_port_pool_must_be_a_range() -> None:
    """端口池格式不对时构造即失败，而不是运行到分配端口那一刻才炸。"""
    with pytest.raises(ValidationError):
        _settings(port_pool="4840")


def test_port_pool_bounds_must_be_integers() -> None:
    """池的两端必须是整数。"""
    with pytest.raises(ValidationError):
        _settings(port_pool="a-b")


def test_port_pool_must_be_ascending_and_in_range() -> None:
    """起点不能大于终点，也不能越出端口范围。"""
    with pytest.raises(ValidationError):
        _settings(port_pool="5000-4000")
    with pytest.raises(ValidationError):
        _settings(port_pool="0-100")


def test_pool_must_cover_max_instances() -> None:
    """验证端口池容量小于实例上限时校验失败。"""
    with pytest.raises(ValidationError):
        _settings(port_pool="4840-4841", max_instances=16)


def test_port_pool_expands_to_every_port() -> None:
    """池是闭区间，两端都算。"""
    assert _settings(port_pool="4840-4843", max_instances=4).ports() == (
        4840,
        4841,
        4842,
        4843,
    )


def test_value_wrapping_round_trips() -> None:
    """初值的封装与拆封互为逆运算，None 原样穿过。"""
    assert unwrap_value(wrap_value(20.5)) == 20.5
    assert wrap_value(None) is None
    assert unwrap_value(None) is None


async def test_idempotency_without_a_key_just_runs() -> None:
    """没给幂等键就照常执行——键是可选的。"""
    store = _store()
    calls: list[int] = []

    async def action() -> _Payload:
        """累计调用次数并返回测试载荷。"""
        calls.append(1)
        return _Payload(value=len(calls))

    first = await store.run_once(
        endpoint="e",
        key=None,
        caller=uuid.uuid4(),
        model=_Payload,
        action=action,
    )
    second = await store.run_once(
        endpoint="e",
        key=None,
        caller=uuid.uuid4(),
        model=_Payload,
        action=action,
    )
    assert (first.value, second.value) == (1, 2)


async def test_concurrent_same_key_is_a_conflict() -> None:
    """同键请求还在处理中时冲突，而不是并发执行两次。"""
    store = _store()
    caller = uuid.uuid4()
    started = asyncio.Event()
    release = asyncio.Event()

    async def slow() -> _Payload:
        """等待外部放行后返回固定载荷。"""
        started.set()
        await release.wait()
        return _Payload(value=1)

    async def quick() -> _Payload:  # pragma: no cover - 冲突时不该跑到
        """返回冲突路径占位载荷。"""
        return _Payload(value=2)

    first = asyncio.create_task(
        store.run_once(
            endpoint="e", key="k", caller=caller, model=_Payload, action=slow
        )
    )
    await started.wait()
    with pytest.raises(Conflict):
        await store.run_once(
            endpoint="e", key="k", caller=caller, model=_Payload, action=quick
        )
    release.set()
    assert (await first).value == 1


async def test_failed_action_releases_the_claim() -> None:
    """验证动作失败后释放幂等占位以允许同键重试。"""
    store = _store()
    caller = uuid.uuid4()

    async def failing() -> _Payload:
        """模拟首次执行失败。"""
        raise RuntimeError("下游抖了一下")

    async def succeeding() -> _Payload:
        """模拟重试执行成功并返回载荷。"""
        return _Payload(value=7)

    with pytest.raises(RuntimeError):
        await store.run_once(
            endpoint="e",
            key="k",
            caller=caller,
            model=_Payload,
            action=failing,
        )
    retried = await store.run_once(
        endpoint="e",
        key="k",
        caller=caller,
        model=_Payload,
        action=succeeding,
    )
    assert retried.value == 7


class _BrokenDatabase:
    """模拟会话创建失败的数据库测试替身。"""

    def session(self) -> object:
        """抛出数据库不可达异常。"""
        raise RuntimeError("数据库不可达")


class _EmptySupervisor:
    """始终返回无运行中实例的监管器测试替身。"""

    def find(self, _instance_id: object) -> None:
        """返回 None 表示未找到实例。Args: _instance_id。"""
        return None  # noqa: RET501


def _sync(supervisor: object) -> NodeRuntimeSync:
    """构造绑定异常数据库的节点同步器。Args: supervisor。"""
    return NodeRuntimeSync(
        database=cast(Any, _BrokenDatabase()),
        supervisor=cast(Any, supervisor),
    )


async def test_compensation_failure_is_logged_not_raised(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证节点补偿失败记录错误日志而不向外抛出。Args: caplog。"""
    with caplog.at_level(logging.ERROR):
        await _sync(_EmptySupervisor()).discard(uuid.uuid4())
    assert "opcua_node_compensation_failed" in caplog.text


async def test_deactivate_tolerates_a_node_absent_from_the_runtime(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证运行时缺失目标节点时记录告警并继续停用。Args: caplog。"""

    class _Running:
        """模拟节点不存在异常的运行中实例替身。"""

        async def remove_node(self, _identifier: str) -> None:
            """抛出节点未找到异常。Args: _identifier。"""
            raise NodeNotFound("不在")

    class _Supervisor:
        """返回预设运行中实例的监管器替身。"""

        def find(self, _instance_id: object) -> object:
            """返回模拟运行中实例。Args: _instance_id。"""
            return _Running()

    with caplog.at_level(logging.WARNING):
        await _sync(_Supervisor()).deactivate(uuid.uuid4(), "ghost")
    assert "opcua_node_absent_in_runtime" in caplog.text


@pytest.mark.parametrize(
    "raw",
    [
        "opc.tcp://plant:4840",
        "label:4840",
        "*",
        "a..b",
        "host/path",
        "300.10.20.30",
        "0.0.0.0",  # noqa: S104  # 仅为待拒绝的配置值。
        "::",
        "[plant]",
        "admin@host",
        "fe80::1%eth0",
    ],
)
def test_advertised_host_rejects_unusable_authorities(raw: str) -> None:
    """验证非法广播主机配置被拒绝。Args: raw。"""
    with pytest.raises(ValueError, match="advertised_host"):
        _settings(advertised_host=raw)


@pytest.mark.parametrize(
    ("raw", "canonical"),
    [
        ("", None),
        ("Station.Example", "station.example"),
        ("192.0.2.40", "192.0.2.40"),
        ("[2001:db8::20]", "2001:db8::20"),
    ],
)
def test_advertised_host_is_normalized(raw: str, canonical: str | None) -> None:
    """验证合法广播主机配置被规范化。Args: raw, canonical。"""
    assert _settings(advertised_host=raw).advertised_host == canonical


def test_configured_ipv6_host_produces_a_bracketed_native_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 IPv6 广播主机生成带方括号的原生端点 URL。Args: monkeypatch。"""
    monkeypatch.setenv("OPCUA_ADVERTISED_HOST", "[2001:db8::45]")
    configured = _settings().advertised_host
    assert configured == "2001:db8::45"
    assert (
        endpoint_url(configured, 4840, "/station")
        == "opc.tcp://[2001:db8::45]:4840/station"
    )
