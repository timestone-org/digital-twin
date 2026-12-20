"""补齐 Modbus TCP 驱动边界与 OPC UA 公开证书发现的异常路径单测。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, cast

import pytest
from asyncua import ua
from pymodbus.exceptions import ModbusException

from collector_server.apps.collect.drivers.base import (
    BrowseNotSupported,
    DriverConnection,
    DriverNotConnected,
    DriverTimeouts,
    PointSpec,
)
from collector_server.apps.collect.drivers.modbus_tcp.address import (
    AddressInvalid,
)
from collector_server.apps.collect.drivers.modbus_tcp.driver import (
    ModbusClient,
    ModbusTcpDriver,
    is_client_connected,
)
from collector_server.apps.collect.drivers.opcua import discovery
from collector_server.apps.collect.drivers.opcua.discovery import (
    CertificateDiscoveryFailed,
    _DiscoveryClient,
    _leaf_certificate,
    discover_certificate,
)
from collectwire import DataType
from collectwire.opcua import CertificateDiscoveryIn


def _spec(code: str, address: str, data_type: str = "float") -> PointSpec:
    """构造测试用点位规格。Args: code, address, data_type。"""
    return PointSpec(
        point_code=code,
        address=address,
        sampling_interval_ms=1000,
        data_type=cast(DataType, data_type),
    )


class _FakeResponse:
    """模拟 Modbus 响应对象的测试替身。"""

    def __init__(
        self,
        *,
        registers: Any = None,
        bits: Any = None,
        is_error: bool = False,
    ) -> None:
        """初始化模拟响应寄存器、位与错误标志。

        Args: registers, bits, is_error。
        """
        self.registers = [] if registers is None else registers
        self.bits = [] if bits is None else bits
        self._is_error = is_error

    def is_error(self) -> bool:
        """返回响应是否标记为错误。"""
        return self._is_error

    def __getattr__(self, name: str) -> object:
        """兼容 pymodbus 旧版属性名访问。Args: name。"""
        if name == "isError":
            return self.is_error
        raise AttributeError(name)


class _StubClient:
    """模拟 Modbus 客户端调用与预设响应。"""

    def __init__(
        self,
        *,
        is_connect_ok: bool = True,
        responses: dict[str, list[Any]] | None = None,
    ) -> None:
        """初始化客户端连接结果与区域响应队列。

        Args: is_connect_ok, responses。
        """
        self.connected = False
        self.is_connect_ok = is_connect_ok
        self.closed = 0
        self.responses = {k: list(v) for k, v in (responses or {}).items()}
        self.areas: list[str] = []

    async def connect(self) -> bool:
        """模拟建立 Modbus 连接。"""
        self.connected = self.is_connect_ok
        return self.is_connect_ok

    def close(self) -> None:
        """模拟关闭连接并累计关闭次数。"""
        self.connected = False
        self.closed += 1

    async def _pop(self, area: str) -> Any:
        """记录读取区域并返回或抛出预设结果。Args: area。"""
        self.areas.append(area)
        item = self.responses[area].pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    def read_coils(self, _address: int, **_kwargs: object) -> Any:
        """模拟读取线圈区。Args: _address, **_kwargs。"""
        return self._pop("coil")

    def read_discrete_inputs(self, _address: int, **_kwargs: object) -> Any:
        """模拟读取离散输入区。Args: _address, **_kwargs。"""
        return self._pop("discrete")

    def read_holding_registers(self, _address: int, **_kwargs: object) -> Any:
        """模拟读取保持寄存器区。Args: _address, **_kwargs。"""
        return self._pop("holding")

    def read_input_registers(self, _address: int, **_kwargs: object) -> Any:
        """模拟读取输入寄存器区。Args: _address, **_kwargs。"""
        return self._pop("input")


def _conn(
    *,
    endpoint: str = "modbus.tcp://127.0.0.1:1502",
    options: dict[str, str] | None = None,
    allowed: frozenset[str] = frozenset({"127.0.0.1:1502"}),
    net_enabled: bool = True,
    username: str | None = None,
) -> DriverConnection:
    """构造测试用 Modbus 连接配置。

    Args: endpoint, options, allowed, net_enabled, username。
    """
    return DriverConnection(
        endpoint=endpoint,
        options=options or {},
        timeouts=DriverTimeouts(connect_s=1, request_s=1),
        is_network_access_enabled=net_enabled,
        allowed_endpoints=allowed,
        username=username,
    )


@pytest.mark.parametrize(
    ("endpoint", "net_enabled", "allowed"),
    [
        ("http://127.0.0.1:1502", True, frozenset({"127.0.0.1:1502"})),
        ("modbus.tcp://user@127.0.0.1:1502", True, frozenset()),
        ("modbus.tcp://127.0.0.1:1502/path", True, frozenset()),
        ("modbus.tcp://127.0.0.1:1502?x=1", True, frozenset()),
        ("modbus.tcp://127.0.0.1:99999", True, frozenset()),
        ("modbus.tcp://127.0.0.1", True, frozenset()),
        ("modbus.tcp://plc.local:1502", True, frozenset({"plc.local:1502"})),
        ("modbus.tcp://127.0.0.1:1502", False, frozenset({"127.0.0.1:1502"})),
        ("modbus.tcp://127.0.0.1:1502", True, frozenset({"10.0.0.1:502"})),
    ],
)
async def test_modbus_connect_rejects_invalid_or_disallowed_targets(
    endpoint: str, net_enabled: bool, allowed: frozenset[str]
) -> None:
    """验证非法或未授权目标地址会被拒绝。

    Args: endpoint, net_enabled, allowed。
    """
    driver = ModbusTcpDriver(
        connection=_conn(
            endpoint=endpoint, net_enabled=net_enabled, allowed=allowed
        ),
        client=cast(ModbusClient, _StubClient()),
    )
    with pytest.raises(AddressInvalid):
        await driver.connect()


@pytest.mark.parametrize(
    "options",
    [
        {"device_id": "abc"},
        {"device_id": "300"},
        {"byte_order": "middle"},
        {"word_order": "swap"},
    ],
)
async def test_modbus_options_validation_and_little_order(
    options: dict[str, str],
) -> None:
    """验证非法选项被拒绝且错误分类正确。Args: options。"""
    invalid = ModbusTcpDriver(connection=_conn(options=options))
    with pytest.raises(AddressInvalid):
        await invalid.connect()
    valid = ModbusTcpDriver(
        connection=_conn(
            options={"byte_order": "little", "word_order": "little"}
        ),
        client=cast(ModbusClient, _StubClient()),
    )
    assert valid.classify_error(AddressInvalid("bad")) == "config"
    assert valid.classify_error(ValueError("bad")) == "config"
    assert valid.classify_error(OSError("net")) == "transient"


async def test_modbus_connect_errors_revoke_and_healthcheck() -> None:
    """验证建连凭据拒绝、吊销、连接失败与心跳检查。"""
    with_cred = ModbusTcpDriver(
        connection=_conn(username="u"),
        client=cast(ModbusClient, _StubClient()),
    )
    with pytest.raises(AddressInvalid):
        await with_cred.connect()

    revoked = ModbusTcpDriver(
        connection=_conn(),
        client=cast(ModbusClient, _StubClient()),
    )
    revoked.revoke()
    with pytest.raises(DriverNotConnected):
        await revoked.connect()

    stub = _StubClient(is_connect_ok=False)
    driver = ModbusTcpDriver(
        connection=_conn(),
        client=cast(ModbusClient, stub),
    )
    with pytest.raises(ConnectionError):
        await driver.connect()
    assert stub.closed == 1
    await driver.disconnect()
    with pytest.raises(DriverNotConnected):
        await driver.healthcheck()
    assert is_client_connected(object()) is False


async def test_modbus_areas_decode_errors_and_unsupported_ops() -> None:
    """验证四类寄存器区读取、宽点位拒收与异常样本处理。"""
    stub = _StubClient(
        responses={
            "coil": [_FakeResponse(bits=[True])],
            "discrete": [_FakeResponse(bits=[])],
            "input": [_FakeResponse(registers=[42])],
            "holding": [
                _FakeResponse(registers="not-a-list"),
                ModbusException("bus down"),
            ],
        }
    )
    driver = ModbusTcpDriver(
        connection=_conn(
            options={
                "max_registers_per_request": "1",
                "max_requests_per_cycle": "8",
            }
        ),
        client=cast(ModbusClient, stub),
    )
    await driver.connect()
    await driver.healthcheck()
    loaded = driver.load_points(
        [
            _spec("wide", "holding:0:float32", "float"),
            _spec("c0", "coil:0:bool", "bool"),
            _spec("d0", "discrete:0:bool", "bool"),
            _spec("i0", "input:0:uint16", "int"),
            _spec("h0", "holding:0:uint16", "int"),
            _spec("h9", "holding:9:uint16", "int"),
        ]
    )
    assert loaded == 5
    assert (await driver.read_many(["unknown"]))[0][2] == "bad"
    samples = await driver.read_many(["c0", "d0", "i0", "h0", "h9"])
    assert (samples[0][0], samples[0][2]) == (True, "good")
    assert (samples[2][0], samples[2][2]) == (42, "good")
    assert [samples[i][2] for i in (1, 3, 4)] == ["bad", "bad", "bad"]
    assert set(stub.areas) == {"coil", "discrete", "holding", "input"}
    with pytest.raises(ModbusException):
        await driver.healthcheck()


async def test_modbus_unsupported_subscribe_and_unsubscribe() -> None:
    """验证 Modbus 驱动不支持订阅且退订返回零。"""
    driver = ModbusTcpDriver(
        connection=_conn(),
        client=cast(ModbusClient, _StubClient()),
    )
    assert await driver.unsubscribe(["c0"]) == 0
    with pytest.raises(BrowseNotSupported):
        await driver.subscribe([], lambda *_args: None)


async def test_modbus_read_without_client_records_disconnect() -> None:
    """验证未建连读取会抛出 DriverNotConnected。"""
    driver = ModbusTcpDriver(connection=_conn(), client=None)
    driver.load_points([_spec("h0", "holding:0:uint16", "int")])
    with pytest.raises(DriverNotConnected):
        await driver.read_many(["h0"])


def test_leaf_certificate_parses_short_long_and_rejects_malformed() -> None:
    """验证叶子证书解析支持短长长度并拒绝畸形输入。"""
    assert _leaf_certificate(b"\x30\x02\xaa\xbb\xcc") == b"\x30\x02\xaa\xbb"
    payload = b"\x01" * 130
    long_der = b"\x30\x81\x82" + payload + b"\xff"
    assert _leaf_certificate(long_der) == b"\x30\x81\x82" + payload

    for bad in (
        b"\x30",
        b"\x31\x02\x00\x00",
        b"\x30\x80\x01\x02",
        b"\x30\x84\x00\x00\x00\x01\xaa",
        b"\x30\x00",
        b"\x30\x05\x01\x02",
    ):
        with pytest.raises(CertificateDiscoveryFailed):
            _leaf_certificate(bad)


async def test_discovery_client_socket_rejects_missing_port_or_dns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发现客户端拒绝缺少端口或 DNS 无结果的目标。Args: monkeypatch。"""
    client = _DiscoveryClient("opc.tcp://example.com")
    monkeypatch.setattr(
        _DiscoveryClient,
        "server_url",
        property(
            lambda _self: SimpleNamespace(hostname="example.com", port=None)
        ),
    )
    with pytest.raises(CertificateDiscoveryFailed):
        await client.connect_socket()

    client2 = _DiscoveryClient("opc.tcp://example.com:4840")
    monkeypatch.setattr(
        _DiscoveryClient,
        "server_url",
        property(
            lambda _self: SimpleNamespace(hostname="example.com", port=4840)
        ),
    )

    async def empty_getaddrinfo(*_args: object, **_kwargs: object) -> list[Any]:
        """返回空地址列表以模拟 DNS 解析失败。Args: *_args, **_kwargs。"""
        return []

    monkeypatch.setattr(
        asyncio.get_running_loop(), "getaddrinfo", empty_getaddrinfo
    )
    with pytest.raises(CertificateDiscoveryFailed):
        await client2.connect_socket()


async def test_discover_certificate_handles_empty_candidates_and_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证证书发现在空候选或传输异常时断开并报错。Args: monkeypatch。"""
    disconnected: list[bool] = []

    async def no_endpoints(
        _self: _DiscoveryClient,
    ) -> list[ua.EndpointDescription]:
        """返回空端点列表。Args: _self。"""
        return []

    def mark_disconnect(_self: _DiscoveryClient) -> None:
        """记录断开连接调用。Args: _self。"""
        disconnected.append(True)

    monkeypatch.setattr(
        discovery._DiscoveryClient,
        "connect_and_get_server_endpoints",
        no_endpoints,
    )
    monkeypatch.setattr(
        discovery._DiscoveryClient, "disconnect_socket", mark_disconnect
    )
    request = CertificateDiscoveryIn(endpoint="opc.tcp://198.51.100.10:4840")
    with pytest.raises(CertificateDiscoveryFailed):
        await discover_certificate(request)
    assert disconnected == [True]

    async def raise_os_error(
        _self: _DiscoveryClient,
    ) -> list[ua.EndpointDescription]:
        """抛出模拟网络错误。Args: _self。"""
        raise OSError("refused")

    monkeypatch.setattr(
        discovery._DiscoveryClient,
        "connect_and_get_server_endpoints",
        raise_os_error,
    )
    with pytest.raises(CertificateDiscoveryFailed):
        await discover_certificate(request)
    assert len(disconnected) == 2
