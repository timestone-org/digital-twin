"""验证只读 Modbus TCP 驱动的地址解析、合批、解码与传输边界契约。"""

import asyncio
import struct
from typing import Any, cast

import pytest

from collector_server.apps.collect.drivers.base import (
    BrowseNotSupported,
    DriverConnection,
    DriverNotConnected,
    DriverTimeouts,
    PointSpec,
    WriteNotSupported,
)
from collector_server.apps.collect.drivers.modbus_tcp import (
    driver as modbus_driver_module,
)
from collector_server.apps.collect.drivers.modbus_tcp.address import (
    AddressInvalid,
    parse_point,
)
from collector_server.apps.collect.drivers.modbus_tcp.batching import (
    build_batches,
)
from collector_server.apps.collect.drivers.modbus_tcp.driver import (
    MAX_BATCH_CACHE_ENTRIES,
    ModbusTcpDriver,
    build_client,
)
from collector_server.apps.collect.drivers.modbus_tcp.mapping import (
    decode_registers,
)
from collector_server.apps.collect.runtime.session import (
    SessionOptions,
    SourceSession,
)
from collectwire import DataType


def _spec(code: str, address: str, data_type: str = "float") -> PointSpec:
    """构造测试用 Modbus 点位规格。

    Args: code, address, data_type。
    """
    return PointSpec(
        point_code=code,
        address=address,
        sampling_interval_ms=1000,
        data_type=cast(DataType, data_type),
    )


class Response:
    """模拟 Modbus 响应对象的测试桩。"""

    def __init__(
        self,
        *,
        registers: list[int] | None = None,
        bits: list[bool] | None = None,
        is_error: bool = False,
    ) -> None:
        """初始化模拟响应的寄存器、位列表与错误标记。

        Args: registers, bits, is_error。
        """
        self.registers = registers or []
        self.bits = bits or []
        self._is_error = is_error

    def is_error(self) -> bool:
        """返回响应是否表示错误。"""
        return self._is_error

    def __getattr__(self, name: str) -> object:
        """兼容 pymodbus 的 isError 方法名访问。

        Args: name。
        """
        if name == "isError":
            return self.is_error
        raise AttributeError(name)


class RecordingClient:
    """记录读取调用并按序返回预设响应的模拟 Modbus 客户端。"""

    connected = False

    def __init__(self, responses: list[Response]) -> None:
        """初始化预设响应队列与调用统计。

        Args: responses。
        """
        self.responses = responses
        self.calls: list[tuple[str, int, dict[str, object]]] = []
        self.active = 0
        self.peak_active = 0

    async def connect(self) -> bool:
        """模拟建立客户端连接。"""
        self.connected = True
        return True

    def close(self) -> None:
        """模拟关闭客户端连接。"""
        self.connected = False

    def read_coils(self, address: int, **kwargs: object) -> Any:
        """模拟读取线圈区。

        Args: address, kwargs。
        """
        return self._read("coil", address, kwargs)

    def read_discrete_inputs(self, address: int, **kwargs: object) -> Any:
        """模拟读取离散输入区。

        Args: address, kwargs。
        """
        return self._read("discrete", address, kwargs)

    def read_holding_registers(self, address: int, **kwargs: object) -> Any:
        """模拟读取保持寄存器区。

        Args: address, kwargs。
        """
        return self._read("holding", address, kwargs)

    def read_input_registers(self, address: int, **kwargs: object) -> Any:
        """模拟读取输入寄存器区。

        Args: address, kwargs。
        """
        return self._read("input", address, kwargs)

    async def _read(
        self, area: str, address: int, kwargs: dict[str, object]
    ) -> Response:
        """记录读取调用、统计并发峰值并弹出一条响应。

        Args: area, address, kwargs。
        """
        self.calls.append((area, address, kwargs))
        self.active += 1
        self.peak_active = max(self.peak_active, self.active)
        await asyncio.sleep(0)
        self.active -= 1
        return self.responses.pop(0)


class TrackingLimiter:
    """记录并发占用的测试用请求限流器。"""

    def __init__(self, limit: int) -> None:
        """初始化指定并发上限的限流器。

        Args: limit。
        """
        self._semaphore = asyncio.Semaphore(limit)
        self.active = 0
        self.peak_active = 0

    async def acquire(self) -> bool:
        """申请一个并发配额并更新峰值统计。"""
        await self._semaphore.acquire()
        self.active += 1
        self.peak_active = max(self.peak_active, self.active)
        return True

    def release(self) -> None:
        """释放一个并发配额。"""
        self.active -= 1
        self._semaphore.release()


def _driver(
    client: RecordingClient,
    limiter: TrackingLimiter | None = None,
    options: dict[str, str] | None = None,
) -> ModbusTcpDriver:
    """构造绑定测试客户端与配置项的 ModbusTcpDriver 实例。

    Args: client, limiter, options。
    """
    return ModbusTcpDriver(
        connection=DriverConnection(
            endpoint="modbus.tcp://127.0.0.1:1502",
            options={"device_id": "7", **(options or {})},
            timeouts=DriverTimeouts(request_s=1),
            request_limiter=limiter,
            is_network_access_enabled=True,
            allowed_endpoints=frozenset({"127.0.0.1:1502"}),
        ),
        client=client,
    )


def test_addresses_are_zero_based_and_type_checked() -> None:
    """验证点位地址按零基偏移解析并校验数据类型兼容性。"""
    parsed = parse_point(_spec("temperature", "holding:10:float32"))
    assert (parsed.offset, parsed.width, parsed.kind) == (10, 2, "float32")
    with pytest.raises(AddressInvalid):
        parse_point(_spec("wrong", "holding:40001:bool", "bool"))


def test_only_adjacent_approved_ranges_are_batched() -> None:
    """验证仅相邻且符合范围限制的点位被合并到同一读取批次。"""
    points = [
        parse_point(_spec("a", "holding:0:uint16", "int")),
        parse_point(_spec("b", "holding:1:float32")),
        parse_point(_spec("c", "holding:4:uint16", "int")),
    ]
    batches = build_batches(points, max_registers=125, max_bits=2000)
    assert [(batch.offset, batch.count) for batch in batches] == [
        (0, 3),
        (4, 1),
    ]


def test_an_overlapping_point_does_not_shorten_the_batch_range() -> None:
    """验证地址重叠的点位不会缩短所在批次的覆盖范围。"""
    points = [
        parse_point(_spec("next", "holding:4:uint16", "int")),
        parse_point(_spec("wide", "holding:0:float64")),
        parse_point(_spec("overlap", "holding:1:uint16", "int")),
    ]
    batches = build_batches(points, max_registers=5, max_bits=2000)

    assert [(batch.offset, batch.count) for batch in batches] == [(0, 5)]
    assert [point.point_code for point in batches[0].points] == [
        "wide",
        "overlap",
        "next",
    ]


def test_a_wide_value_cannot_exceed_the_configured_request_limit() -> None:
    """验证位宽超出单次请求上限的点位在合批时被拒绝。"""
    point = parse_point(_spec("temp", "holding:1:float32"))
    with pytest.raises(AddressInvalid):
        build_batches([point], max_registers=1, max_bits=2000)


def test_register_decoding_honors_word_order() -> None:
    """验证寄存器解码遵循配置的字序规则。"""
    point = parse_point(_spec("temperature", "holding:0:float32"))
    high, low = struct.unpack(">HH", struct.pack(">f", 12.5))
    assert decode_registers(
        point, [low, high], byte_order="big", word_order="little"
    ) == pytest.approx(12.5)


async def test_unknown_connection_option_is_rejected() -> None:
    """验证未知连接配置项在连接时被拒绝。"""
    driver = ModbusTcpDriver(
        connection=DriverConnection(
            endpoint="modbus.tcp://127.0.0.1:502",
            options={"mystery": "on"},
        ),
        client=RecordingClient([]),
    )
    with pytest.raises(AddressInvalid):
        await driver.connect()


async def test_reads_are_batched_aligned_and_read_only() -> None:
    """验证读取按批次执行、按请求顺序对齐且拒绝写与浏览操作。"""
    client = RecordingClient([Response(registers=[7, 0x4148, 0x0000])])
    driver = _driver(client)
    driver.load_points(
        [
            _spec("count", "holding:0:uint16", "int"),
            _spec("temperature", "holding:1:float32"),
            _spec("invalid", "holding:2:bool", "bool"),
        ]
    )
    await driver.connect()
    samples = await driver.read_many(["temperature", "invalid", "count"])
    assert samples[0][0] == pytest.approx(12.5)
    assert samples[0][2] == "good"
    assert samples[1][2] == "bad"
    assert samples[2][0] == 7
    assert client.calls == [("holding", 0, {"count": 3, "device_id": 7})]
    with pytest.raises(WriteNotSupported):
        await driver.write("count", 9)
    with pytest.raises(BrowseNotSupported):
        await driver.browse(None)
    with pytest.raises(BrowseNotSupported):
        await driver.browse_page(None)
    await driver.release_browse("unused")


async def test_failed_read_is_bad_and_next_read_recovers() -> None:
    """验证读取失败返回 bad 质量且后续成功读取可恢复。"""
    client = RecordingClient([Response(is_error=True), Response(registers=[7])])
    driver = _driver(client)
    driver.load_points([_spec("count", "holding:0:uint16", "int")])
    await driver.connect()
    failed = await driver.read_many(["count"])
    recovered = await driver.read_many(["count"])
    assert failed[0][0] is None
    assert failed[0][2] == "bad"
    assert recovered[0][0] == 7
    assert recovered[0][2] == "good"


async def test_overloaded_batches_rotate_across_cycles() -> None:
    """验证超过单周期请求预算的批次在多轮读取间轮转调度。"""
    client = RecordingClient(
        [
            Response(registers=[1]),
            Response(registers=[2]),
            Response(registers=[3]),
        ]
    )
    driver = _driver(client, options={"max_requests_per_cycle": "1"})
    specs = [
        _spec(f"p{index}", f"holding:{index * 2}:uint16", "int")
        for index in range(3)
    ]
    driver.load_points(specs)
    await driver.connect()
    results = [await driver.read_many(["p0", "p1", "p2"]) for _ in range(3)]
    assert [
        [None if item is None else item[2] for item in samples]
        for samples in results
    ] == [
        ["good", None, None],
        [None, "good", None],
        [None, None, "good"],
    ]
    assert [call[1] for call in client.calls] == [0, 2, 4]


async def test_overloaded_cycle_marks_only_actually_failed_batch_bad() -> None:
    """验证超额轮转周期仅将实际失败的批次标记为 bad。"""
    client = RecordingClient(
        [
            Response(is_error=True),
            Response(registers=[2]),
            Response(registers=[3]),
        ]
    )
    driver = _driver(client, options={"max_requests_per_cycle": "1"})
    specs = [
        _spec(f"p{index}", f"holding:{index * 2}:uint16", "int")
        for index in range(3)
    ]
    driver.load_points(specs)
    await driver.connect()
    first = await driver.read_many(["p0", "p1", "p2"])
    second = await driver.read_many(["p0", "p1", "p2"])
    assert [None if item is None else item[2] for item in first] == [
        "bad",
        None,
        None,
    ]
    assert [None if item is None else item[2] for item in second] == [
        None,
        "good",
        None,
    ]
    assert [call[1] for call in client.calls] == [0, 2]


async def test_mixed_period_batches_rotate_without_starving_slow_point() -> (
    None
):
    """验证混合周期轮询时慢点位不会被快点位长期饿死。"""
    client = RecordingClient(
        [Response(registers=[value]) for value in range(12)]
    )
    driver = _driver(client, options={"max_requests_per_cycle": "2"})
    specs = [
        _spec(f"p{index}", f"holding:{index * 2}:uint16", "int")
        for index in range(4)
    ]
    driver.load_points(specs)
    await driver.connect()
    await driver.read_many(["p0", "p1", "p2", "p3"])
    for _ in range(4):
        await driver.read_many(["p0", "p1", "p2"])
    fifth = await driver.read_many(["p0", "p1", "p2", "p3"])
    assert fifth[3] is not None
    assert fifth[3][2] == "good"


async def test_one_invalid_decoding_does_not_discard_neighbor() -> None:
    """验证单个点位解码失败不影响同批邻近点位正常返回。"""
    client = RecordingClient([Response(registers=[7, 0x7F80, 0x0000])])
    driver = _driver(client)
    driver.load_points(
        [
            _spec("count", "holding:0:uint16", "int"),
            _spec("invalid_float", "holding:1:float32"),
        ]
    )
    await driver.connect()
    samples = await driver.read_many(["invalid_float", "count"])
    assert samples[0][2] == "bad"
    assert samples[1][0] == 7
    assert samples[1][2] == "good"


async def test_one_client_never_has_two_inflight_requests() -> None:
    """验证同一客户端同时最多存在一个在途请求。"""
    client = RecordingClient([Response(registers=[1]), Response(registers=[1])])
    driver = _driver(client)
    driver.load_points([_spec("count", "holding:0:uint16", "int")])
    await driver.connect()
    await asyncio.gather(
        driver.read_many(["count"]), driver.read_many(["count"])
    )
    assert client.peak_active == 1


async def test_multiple_plcs_share_the_global_request_budget() -> None:
    """验证多个设备驱动共享全局并发请求配额。"""
    limiter = TrackingLimiter(1)
    first = _driver(RecordingClient([Response(registers=[1])]), limiter)
    second = _driver(RecordingClient([Response(registers=[2])]), limiter)
    for driver in (first, second):
        driver.load_points([_spec("count", "holding:0:uint16", "int")])
        await driver.connect()
    await asyncio.gather(
        first.read_many(["count"]), second.read_many(["count"])
    )
    assert limiter.peak_active == 1


async def test_sixteen_plcs_progress_under_eight_request_slots() -> None:
    """验证设备数量大于全局配额时所有设备均能完成读取。"""
    limiter = TrackingLimiter(8)
    drivers = [
        _driver(RecordingClient([Response(registers=[index])]), limiter)
        for index in range(16)
    ]
    for driver in drivers:
        driver.load_points([_spec("count", "holding:0:uint16", "int")])
        await driver.connect()
    results = await asyncio.gather(
        *(driver.read_many(["count"]) for driver in drivers)
    )
    assert [samples[0][0] for samples in results] == list(range(16))
    assert 1 < limiter.peak_active <= 8


async def test_default_policy_blocks_connect_before_network_io() -> None:
    """验证默认策略下未授权目标在发起网络 IO 前阻止连接。"""
    client = RecordingClient([])
    driver = ModbusTcpDriver(
        connection=DriverConnection(endpoint="modbus.tcp://127.0.0.1:1502"),
        client=client,
    )
    with pytest.raises(AddressInvalid):
        await driver.connect()
    assert client.connected is False


async def test_all_invalid_points_do_not_open_a_plc_connection(
    build_source: Any, build_point: Any, reporter: Any
) -> None:
    """验证全部点位非法时不会打开设备连接。

    Args: build_source, build_point, reporter。
    """
    client = RecordingClient([])
    session = SourceSession(
        source=build_source(
            protocol="modbus_tcp",
            points=(
                build_point(
                    "invalid", address="holding:0:bool", data_type="bool"
                ),
            ),
        ),
        driver=_driver(client),
        sink=lambda *_: None,
        options=SessionOptions(heartbeat_interval_s=10, max_backoff_s=60),
        reporter=reporter,
    )
    with pytest.raises(ValueError, match="没有可读取的有效点位"):
        await session._open()
    assert client.connected is False


async def test_revoked_driver_sends_no_further_requests() -> None:
    """验证驱动被撤销后不再发出任何后续读取请求。"""
    client = RecordingClient([Response(registers=[1])])
    driver = _driver(client)
    driver.load_points([_spec("count", "holding:0:uint16", "int")])
    await driver.connect()
    driver.revoke()
    with pytest.raises(DriverNotConnected):
        await driver.read_many(["count"])
    assert client.calls == []


async def test_revocation_while_waiting_for_capacity_blocks_connect() -> None:
    """验证等待并发配额期间被撤销时会中止连接。"""
    limiter = TrackingLimiter(1)
    await limiter.acquire()
    client = RecordingClient([])
    driver = _driver(client, limiter)
    pending = asyncio.create_task(driver.connect())
    await asyncio.sleep(0)
    driver.revoke()
    limiter.release()
    with pytest.raises(DriverNotConnected):
        await pending
    assert client.connected is False


async def test_empty_read_many_probe_checks_connection_and_live_plc() -> None:
    """验证空点位读取探测检查连接状态、近期错误并主动探测设备。"""
    client = RecordingClient([Response(registers=[7])])
    driver = _driver(client)
    driver.load_points([_spec("count", "holding:0:uint16", "int")])

    with pytest.raises(DriverNotConnected):
        await driver.read_many([])

    await driver.connect()
    assert await driver.read_many([]) == []
    assert len(client.calls) == 1

    client.connected = False
    with pytest.raises(DriverNotConnected):
        await driver.read_many([])

    client.connected = True
    driver._last_transport_error = TimeoutError("plc timeout")
    with pytest.raises(TimeoutError):
        await driver.read_many([])
    with pytest.raises(TimeoutError):
        await driver.healthcheck()

    class _FailingClient(RecordingClient):
        """在读取时总是抛出超时的测试客户端。"""

        async def _read(
            self, area: str, address: int, kwargs: dict[str, object]
        ) -> Response:
            """直接抛出超时异常以模拟探测失败。

            Args: area, address, kwargs。
            """
            del area, address, kwargs
            raise TimeoutError("probe timeout")

    failing_driver = _driver(_FailingClient([]))
    failing_driver.load_points([_spec("count", "holding:0:uint16", "int")])
    await failing_driver.connect()
    with pytest.raises(TimeoutError):
        await failing_driver.read_many([])
    with pytest.raises(TimeoutError):
        await failing_driver.healthcheck()


async def test_connect_authorizes_once_and_caches_read_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证默认建连仅校验一次端点白名单且重复轮询与探测复用有界批次缓存。

    Args: monkeypatch。
    """
    connection = DriverConnection(
        endpoint="modbus.tcp://127.0.0.1:1502",
        timeouts=DriverTimeouts(request_s=1),
        is_network_access_enabled=True,
        allowed_endpoints=frozenset({"127.0.0.1:1502"}),
    )
    direct = build_client(connection)
    direct.close()

    auth_calls = 0
    original_auth = modbus_driver_module._authorized_target

    def counting_auth(conn: DriverConnection) -> tuple[str, int]:
        """统计端点白名单校验次数并委托原函数。Args: conn。"""
        nonlocal auth_calls
        auth_calls += 1
        return original_auth(conn)

    fake_client = RecordingClient(
        [Response(registers=[11])] * 30,
    )
    monkeypatch.setattr(
        modbus_driver_module, "_authorized_target", counting_auth
    )
    monkeypatch.setattr(
        modbus_driver_module,
        "_client_for_target",
        lambda _host, _port, _conn: fake_client,
    )
    driver = ModbusTcpDriver(connection=connection)
    specs = [
        _spec(f"p{index}", f"holding:{index * 2}:uint16", "int")
        for index in range(MAX_BATCH_CACHE_ENTRIES + 2)
    ]
    driver.load_points(specs)
    await driver.connect()
    assert auth_calls == 1

    batch_calls = 0
    original_build = modbus_driver_module.build_batches

    def counting_build(
        points: list[modbus_driver_module.ModbusPoint],
        *,
        max_registers: int,
        max_bits: int,
    ) -> tuple[modbus_driver_module.ReadBatch, ...]:
        """统计合批计算次数并委托原函数。

        Args: points, max_registers, max_bits。
        """
        nonlocal batch_calls
        batch_calls += 1
        return original_build(
            points, max_registers=max_registers, max_bits=max_bits
        )

    monkeypatch.setattr(modbus_driver_module, "build_batches", counting_build)
    all_codes = [spec.point_code for spec in specs]
    await driver.read_many(all_codes)
    await driver.read_many(all_codes)
    await driver.read_many([])
    assert batch_calls == 1

    for index in range(MAX_BATCH_CACHE_ENTRIES + 2):
        await driver.read_many([f"p{index}"])
    assert len(driver._batch_cache) == MAX_BATCH_CACHE_ENTRIES

    driver.load_points(specs[:1])
    assert driver._batch_cache == {}
