"""西门子 S7 只读驱动的单元测试：合包、解码、白名单、故障隔离与预算轮转。"""

import asyncio
import math
import struct

import pytest

from collector_server.apps.collect.drivers.base import (
    BrowseNotSupported,
    DriverConnection,
    DriverNotConnected,
    PointSpec,
    WriteNotSupported,
)
from collector_server.apps.collect.drivers.s7 import (
    driver as s7_driver_module,
)
from collector_server.apps.collect.drivers.s7.address import (
    S7AddressInvalid,
    parse_point,
)
from collector_server.apps.collect.drivers.s7.batching import build_batches
from collector_server.apps.collect.drivers.s7.client import (
    S7AreaAccessRejected,
    S7AuthRejected,
    S7TransportFailure,
    _tsap_to_rack_slot,
)
from collector_server.apps.collect.drivers.s7.driver import (
    MAX_BATCH_CACHE_ENTRIES,
    S7Driver,
    build_client,
)
from collector_server.apps.collect.drivers.s7.mapping import decode_value
from collectwire.datatypes import DataType
from collectwire.s7 import S7ConfigInvalid, S7Options, S7ProtocolArea


class _FakeS7Client:
    """模拟西门子 S7 客户端的测试替身。"""

    def __init__(
        self,
        *,
        memory: dict[tuple[S7ProtocolArea, int], bytes] | None = None,
        pdu: int = 240,
        fail_connect: Exception | None = None,
        fail_areas: dict[tuple[S7ProtocolArea, int], Exception] | None = None,
    ) -> None:
        """初始化模拟 S7 客户端配置。

        Args: memory, pdu, fail_connect, fail_areas。
        """
        self.memory = memory or {}
        self._pdu = pdu
        self._fail_connect = fail_connect
        self._fail_areas = fail_areas or {}
        self.connected = False
        self.reads: list[tuple[S7ProtocolArea, int, int, int]] = []
        self.disconnect_calls = 0

    async def connect(self) -> None:
        """模拟建立 S7 连接或在预设错误时抛错。"""
        if self._fail_connect is not None:
            raise self._fail_connect
        self.connected = True

    async def disconnect(self) -> None:
        """模拟断开 S7 连接并记录调用次数。"""
        self.disconnect_calls += 1
        self.connected = False

    def is_connected(self) -> bool:
        """返回模拟客户端当前连接状态。"""
        return self.connected

    def pdu_length(self) -> int:
        """返回模拟客户端协商的 PDU 长度。"""
        return self._pdu

    async def read_area(
        self, area: S7ProtocolArea, db_number: int, start: int, size: int
    ) -> bytes:
        """读取指定内存区域切片。Args: area, db_number, start, size。"""
        self.reads.append((area, db_number, start, size))
        if (area, db_number) in self._fail_areas:
            raise self._fail_areas[(area, db_number)]
        buf = self.memory.get((area, db_number))
        if buf is None or start + size > len(buf):
            raise S7AreaAccessRejected("目标 DB 不存在或越界")
        return buf[start : start + size]


def _conn(
    *,
    endpoint: str = "s7://192.168.10.20:102",
    options: dict[str, str] | None = None,
    is_enabled: bool = True,
    allowed: frozenset[str] | None = None,
    username: str | None = None,
    password: str | None = None,
    limiter: asyncio.Semaphore | None = None,
) -> DriverConnection:
    """构造测试用 S7 驱动连接配置。

    Args: endpoint, options, is_enabled, allowed, username, password, limiter。
    """
    return DriverConnection(
        endpoint=endpoint,
        options=options or {},
        username=username,
        password=password,
        request_limiter=limiter,
        is_network_access_enabled=is_enabled,
        allowed_endpoints=(
            allowed if allowed is not None else frozenset({"192.168.10.20:102"})
        ),
    )


def test_parse_point_and_tsap_decomposition() -> None:
    """验证 S7 点位解析及 TSAP 机架槽位分解。"""
    point = parse_point(PointSpec("temp", "DB10:0:float32", 1000, "float"))
    assert point.db_number == 10
    assert point.byte_size == 4
    with pytest.raises(S7AddressInvalid):
        parse_point(PointSpec("temp", "DB10:0:float32", 1000, "int"))
    for tsap in (0x0100, 0x0200, 0x0201, 0x1002, 0x0325, 0xFFFF):
        conn_type, rack, slot = _tsap_to_rack_slot(tsap)
        assert ((conn_type << 8) | (rack << 5) | slot) == tsap


def test_decode_all_supported_s7_types() -> None:
    """验证全部受支持的 S7 数据类型解码结果。"""
    buf = bytearray(128)
    buf[0] = 0b0010_0100
    struct.pack_into(">bB", buf, 1, -5, 250)
    struct.pack_into(">hH", buf, 4, -1234, 54321)
    struct.pack_into(">iI", buf, 8, -90000, 123456)
    struct.pack_into(">f", buf, 16, 23.5)
    struct.pack_into(">d", buf, 20, 1024.25)
    struct.pack_into(">i", buf, 28, 15000)
    buf[32] = 16
    buf[33] = 5
    buf[34:39] = b"LINE1"
    buf[52:60] = b"ABC\x00\x00\x00\x00\x00"

    cases: list[tuple[str, DataType, int, object]] = [
        ("DB1:0.2:bool", "bool", 0, True),
        ("DB1:0.0:bool", "bool", 0, False),
        ("DB1:1:int8", "int", 1, -5),
        ("DB1:2:uint8", "int", 2, 250),
        ("DB1:4:int16", "int", 4, -1234),
        ("DB1:6:uint16", "int", 6, 54321),
        ("DB1:8:int32", "int", 8, -90000),
        ("DB1:12:uint32", "int", 12, 123456),
        ("DB1:16:float32", "float", 16, 23.5),
        ("DB1:20:float64", "float", 20, 1024.25),
        ("DB1:28:time", "int", 28, 15000),
        ("DB1:32:string[16]", "string", 32, "LINE1"),
        ("DB1:52:char[8]", "string", 52, "ABC"),
    ]
    for address, dtype, start, expected in cases:
        point = parse_point(PointSpec("p", address, 1000, dtype))
        assert decode_value(point, buf, start) == expected


def test_decode_rejects_malformed_values() -> None:
    """验证异常数值、长度不足与非法编码会被解码器拒绝。"""
    nan_buf = struct.pack(">f", math.nan)
    with pytest.raises(ValueError, match="有限数"):
        decode_value(
            parse_point(PointSpec("f", "DB1:0:float32", 1000, "float")),
            nan_buf,
            0,
        )
    with pytest.raises(ValueError, match="长度不足"):
        decode_value(
            parse_point(PointSpec("f", "DB1:0:float32", 1000, "float")),
            b"\x00\x01",
            0,
        )
    bad_string_header = bytearray([10, 12]) + bytearray(10)
    with pytest.raises(ValueError, match="越界"):
        decode_value(
            parse_point(PointSpec("s", "DB1:0:string[10]", 1000, "string")),
            bad_string_header,
            0,
        )
    bad_utf8 = bytearray([4, 2, 0xFF, 0xFE, 0, 0])
    with pytest.raises(ValueError, match="UTF-8"):
        decode_value(
            parse_point(PointSpec("s", "DB1:0:string[4]", 1000, "string")),
            bad_utf8,
            0,
        )
    with pytest.raises(ValueError, match="UTF-8"):
        decode_value(
            parse_point(PointSpec("c", "DB1:0:char[2]", 1000, "string")),
            b"\xff\xfe",
            0,
        )


def test_batching_merges_contiguous_bits_and_respects_gap_and_pdu() -> None:
    """验证合包合并连续位并遵守间隙与 PDU 上限。"""
    points = [
        parse_point(PointSpec("b0", "DB10:0.0:bool", 1000, "bool")),
        parse_point(PointSpec("b7", "DB10:0.7:bool", 1000, "bool")),
        parse_point(PointSpec("i8", "DB10:1:uint8", 1000, "int")),
        parse_point(PointSpec("far", "DB10:4:int16", 1000, "int")),
        parse_point(PointSpec("v0", "V:0:int16", 1000, "int")),
    ]
    tight = build_batches(points, max_bytes=222, max_gap_bytes=0)
    assert len(tight) == 3
    assert [(b.area, b.db_number, b.offset, b.size) for b in tight] == [
        ("db", 1, 0, 2),
        ("db", 10, 0, 2),
        ("db", 10, 4, 2),
    ]
    relaxed = build_batches(points, max_bytes=222, max_gap_bytes=2)
    assert len(relaxed) == 2
    assert relaxed[1].offset == 0
    assert relaxed[1].size == 6

    with pytest.raises(S7AddressInvalid):
        build_batches(
            [parse_point(PointSpec("s", "DB10:0:string[20]", 1000, "string"))],
            max_bytes=10,
        )


async def test_driver_access_controls_and_read_only_guards() -> None:
    """验证 S7 驱动访问控制、错误分类与只读约束。"""
    disabled = S7Driver(connection=_conn(is_enabled=False))
    with pytest.raises(S7ConfigInvalid):
        await disabled.connect()
    assert disabled.classify_error(S7ConfigInvalid("x")) == "config"
    assert disabled.classify_error(S7AuthRejected("x")) == "auth"
    assert disabled.classify_error(S7TransportFailure("x")) == "transient"

    not_allowed = S7Driver(connection=_conn(allowed=frozenset()))
    with pytest.raises(S7ConfigInvalid):
        await not_allowed.connect()

    with_creds = S7Driver(connection=_conn(username="admin"))
    with pytest.raises(S7ConfigInvalid):
        await with_creds.connect()

    with pytest.raises(WriteNotSupported):
        await disabled.write("p", 1)
    with pytest.raises(BrowseNotSupported):
        await disabled.browse(None)
    with pytest.raises(BrowseNotSupported):
        await disabled.browse_page(None)
    with pytest.raises(BrowseNotSupported):
        await disabled.subscribe([], lambda *_: None)
    assert await disabled.unsubscribe(["p"]) == 0
    await disabled.release_browse("tok")


async def test_driver_isolates_missing_db_and_rotates_batches() -> None:
    """验证 S7 驱动隔离缺失 DB、按预算轮转批次并响应吊销。"""
    db10 = bytearray(16)
    struct.pack_into(">f", db10, 0, 42.25)
    struct.pack_into(">f", db10, 4, math.nan)
    db20 = struct.pack(">h", 99)
    fake = _FakeS7Client(
        memory={("db", 10): bytes(db10), ("db", 20): db20},
        fail_areas={("db", 99): S7AreaAccessRejected("DB99 不存在")},
    )
    driver = S7Driver(
        connection=_conn(
            options={"max_requests_per_cycle": "2"},
            limiter=asyncio.Semaphore(2),
        ),
        client=fake,
    )
    loaded = driver.load_points(
        [
            PointSpec("ok_f", "DB10:0:float32", 1000, "float"),
            PointSpec("nan_f", "DB10:4:float32", 1000, "float"),
            PointSpec("db20_v", "DB20:0:int16", 1000, "int"),
            PointSpec("missing_db", "DB99:0:int16", 1000, "int"),
            PointSpec("bad_addr", "DB0:0:int16", 1000, "int"),
        ]
    )
    assert loaded == 4
    await driver.connect()
    await driver.healthcheck()

    first = await driver.read_many(
        ["ok_f", "nan_f", "db20_v", "missing_db", "bad_addr"]
    )
    assert first[0] is not None
    assert first[0][0] == 42.25
    assert first[0][2] == "good"
    assert first[1] is not None
    assert first[1][2] == "bad"
    assert first[2] is not None
    assert first[2][0] == 99
    assert first[2][2] == "good"
    assert first[3] is None
    assert first[4] is not None
    assert first[4][2] == "bad"

    second = await driver.read_many(["ok_f", "db20_v", "missing_db"])
    assert second[2] is not None
    assert second[2][2] == "bad"
    await driver.healthcheck()

    fake._fail_areas[("db", 20)] = S7TransportFailure("连接重置")
    third = await driver.read_many(["db20_v"])
    assert third[0] is not None
    assert third[0][2] == "bad"
    with pytest.raises(S7TransportFailure):
        await driver.healthcheck()

    driver.revoke()
    with pytest.raises(DriverNotConnected):
        await driver.connect()
    await driver.disconnect()
    assert fake.disconnect_calls == 1


async def test_driver_connect_failure_and_unconnected_edges() -> None:
    """验证 S7 驱动空点位、建连失败与未连接读取边界。"""
    empty = S7Driver(connection=_conn(), client=_FakeS7Client())
    assert empty.load_points([]) == 0
    assert await empty.read_many([]) == []
    with pytest.raises(DriverNotConnected):
        await empty.healthcheck()

    failing = _FakeS7Client(fail_connect=S7TransportFailure("连接拒绝"))
    broken = S7Driver(
        connection=_conn(limiter=asyncio.Semaphore(1)),
        client=failing,
    )
    with pytest.raises(S7TransportFailure):
        await broken.connect()
    assert failing.disconnect_calls == 1
    assert (
        broken.load_points(
            [PointSpec("big", "DB10:0:string[200]", 1000, "string")]
        )
        == 1
    )
    broken._points = {
        "p": parse_point(PointSpec("p", "DB10:0:int16", 1000, "int"))
    }
    with pytest.raises(DriverNotConnected):
        await broken._bounded_read(
            build_batches(
                [broken._points["p"]], max_bytes=222, max_gap_bytes=0
            )[0]
        )


async def test_connect_authorizes_once_and_caches_s7_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 S7 建连单次授权、自定义工厂与有界合批缓存及 PDU 失效逻辑。

    Args: monkeypatch。
    """
    connection = _conn(options={"max_pdu_bytes": "480"})
    direct = build_client(connection, S7Options())
    assert direct.is_connected() is False

    custom_calls = 0

    def custom_factory(
        _conn_in: DriverConnection, _opts: S7Options
    ) -> _FakeS7Client:
        """记录自定义客户端工厂调用并返回模拟客户端。

        Args: _conn_in, _opts。
        """
        nonlocal custom_calls
        custom_calls += 1
        return _FakeS7Client()

    custom_driver = S7Driver(
        connection=connection, client_factory=custom_factory
    )
    await custom_driver.connect()
    assert custom_calls == 1

    auth_calls = 0
    original_auth = s7_driver_module._authorized_target

    def counting_auth(conn: DriverConnection) -> tuple[str, int]:
        """统计端点白名单校验次数并委托原函数。Args: conn。"""
        nonlocal auth_calls
        auth_calls += 1
        return original_auth(conn)

    db10 = bytes(256)
    fake_client = _FakeS7Client(memory={("db", 10): db10}, pdu=480)
    monkeypatch.setattr(s7_driver_module, "_authorized_target", counting_auth)
    monkeypatch.setattr(
        s7_driver_module,
        "_client_for_target",
        lambda _host, _port, _conn, _opts: fake_client,
    )
    driver = S7Driver(connection=connection)
    specs = [
        PointSpec(f"p{index}", f"DB10:{index * 4}:int16", 1000, "int")
        for index in range(MAX_BATCH_CACHE_ENTRIES + 2)
    ]
    driver.load_points(specs)
    await driver.connect()
    assert auth_calls == 1

    batch_calls = 0
    original_build = s7_driver_module.build_batches

    def counting_build(
        points: list[s7_driver_module.S7Point],
        *,
        max_bytes: int,
        max_gap_bytes: int = 0,
    ) -> tuple[s7_driver_module.ReadBatch, ...]:
        """统计合批计算次数并委托原函数。

        Args: points, max_bytes, max_gap_bytes。
        """
        nonlocal batch_calls
        batch_calls += 1
        return original_build(
            points, max_bytes=max_bytes, max_gap_bytes=max_gap_bytes
        )

    monkeypatch.setattr(s7_driver_module, "build_batches", counting_build)
    await driver.read_many(["p0", "p1"])
    await driver.read_many(["p0", "p1"])
    assert batch_calls == 1

    fake_client._pdu = 240
    await driver.read_many(["p0", "p1"])
    assert batch_calls == 2

    for index in range(MAX_BATCH_CACHE_ENTRIES + 2):
        await driver.read_many([f"p{index}"])
    assert len(driver._batch_cache) == MAX_BATCH_CACHE_ENTRIES

    driver.load_points(specs[:1])
    assert driver._batch_cache == {}
