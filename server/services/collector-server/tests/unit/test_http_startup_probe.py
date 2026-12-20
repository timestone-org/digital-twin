"""启动自检不绕过 HTTP 和 PLC 驱动的出站授权。"""

import asyncio
from dataclasses import dataclass
from typing import cast

import pytest

from collector_server.app import _probe_plant
from collector_server.container import Container
from collector_server.settings import Settings
from collectwire import CollectPlan, PlanSource


@dataclass(frozen=True)
class ProbePlan:
    """提供当前采集计划的测试替身。"""

    current: CollectPlan | None


@dataclass(frozen=True)
class ProbeContainer:
    """仅携带计划与配置的自检容器替身。"""

    plan: ProbePlan
    settings: Settings


def _source(protocol: str) -> PlanSource:
    """按协议构造测试数据源配置。Args: protocol。"""
    endpoint = {
        "http": "http://127.0.0.1:18080/data",
        "modbus_tcp": "modbus.tcp://127.0.0.1:502",
        "opcua": "opc.tcp://127.0.0.1:4840",
        "s7": "s7://127.0.0.1:102",
    }[protocol]
    return PlanSource(
        source_id="0192f000-0000-7000-8000-000000000001",
        code=protocol,
        protocol=protocol,
        endpoint=endpoint,
    )


def _container(
    settings: Settings, sources: tuple[PlanSource, ...]
) -> Container:
    """构造仅包含计划与配置的容器替身。Args: settings, sources。"""
    return cast(
        Container,
        ProbeContainer(
            ProbePlan(CollectPlan(version="startup", sources=sources)), settings
        ),
    )


@pytest.mark.parametrize("protocol", ["http", "modbus_tcp", "s7"])
@pytest.mark.parametrize("is_enabled", [False, True])
async def test_http_and_plc_startup_do_not_bypass_driver_network_policy(
    protocol: str,
    is_enabled: bool,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 HTTP 与 PLC 启动自检不绕过驱动出站策略。

    Args: protocol, is_enabled, settings, monkeypatch。
    """
    calls: list[tuple[str, int]] = []

    async def connect(host: str, port: int) -> None:
        """记录被触发的连接目标并抛出受控异常。Args: host, port。"""
        calls.append((host, port))
        raise OSError("受控探针")

    monkeypatch.setattr(asyncio, "open_connection", connect)
    configured = settings.model_copy(
        update={"http_read_enabled": is_enabled, "plc_read_enabled": is_enabled}
    )
    await _probe_plant(_container(configured, (_source(protocol),)))
    assert calls == []


async def test_startup_tcp_probe_is_only_used_for_the_existing_opcua_source(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证启动 TCP 自检仅探测 OPC UA 数据源。Args: settings, monkeypatch。"""
    calls: list[tuple[str, int]] = []

    async def connect(host: str, port: int) -> None:
        """记录被触发的连接目标并抛出受控异常。Args: host, port。"""
        calls.append((host, port))
        raise OSError("受控探针")

    monkeypatch.setattr(asyncio, "open_connection", connect)
    await _probe_plant(
        _container(
            settings,
            (
                _source("http"),
                _source("modbus_tcp"),
                _source("opcua"),
                _source("s7"),
            ),
        )
    )
    assert calls == [("127.0.0.1", 4840)]
