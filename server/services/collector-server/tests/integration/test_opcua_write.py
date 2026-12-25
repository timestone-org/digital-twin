"""验证真实 OPC UA 服务端下各声明变体类型的写值类型对齐与拒绝边界。"""

from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import AsyncIterator

import pytest

from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    PointSpec,
    WriteRejected,
)
from collector_server.apps.collect.drivers.opcua.driver import OpcuaDriver

# 本地可写多类型 OPC UA 测试服务脚本
WRITABLE_SERVER_SOURCE = """
import asyncio
import signal
import sys
from asyncua import Server, ua

async def main():
    server = Server()
    await server.init()
    server.set_endpoint(sys.argv[1])
    namespace = await server.register_namespace('opcua-write-test')
    specs = [
        ('f32', ua.Variant(0.0, ua.VariantType.Float)),
        ('f64', ua.Variant(0.0, ua.VariantType.Double)),
        ('sbyte', ua.Variant(0, ua.VariantType.SByte)),
        ('byte', ua.Variant(0, ua.VariantType.Byte)),
        ('i16', ua.Variant(0, ua.VariantType.Int16)),
        ('u16', ua.Variant(0, ua.VariantType.UInt16)),
        ('i32', ua.Variant(0, ua.VariantType.Int32)),
        ('u32', ua.Variant(0, ua.VariantType.UInt32)),
        ('i64', ua.Variant(0, ua.VariantType.Int64)),
        ('u64', ua.Variant(0, ua.VariantType.UInt64)),
        ('flag', ua.Variant(False, ua.VariantType.Boolean)),
        ('text', ua.Variant('', ua.VariantType.String)),
        ('f32_arr', ua.Variant([1.0, 2.0], ua.VariantType.Float)),
    ]
    for name, initial in specs:
        node = await server.nodes.objects.add_variable(
            ua.NodeId(name, namespace), name, initial
        )
        await node.set_writable()
    abstract_node = await server.nodes.objects.add_variable(
        ua.NodeId('num', namespace),
        'num',
        0.0,
        datatype=ua.NodeId(ua.ObjectIds.Number, 0),
    )
    await abstract_node.set_writable()
    await server.nodes.objects.add_variable(
        ua.NodeId('ro_f32', namespace),
        'ro_f32',
        ua.Variant(1.25, ua.VariantType.Float),
    )
    stopped = asyncio.Event()
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stopped.set)
    async with server:
        print('READY', flush=True)
        await stopped.wait()

asyncio.run(main())
"""

WRITABLE_POINT_CODES = (  # 测试服务端全部节点编码
    "f32",
    "f64",
    "sbyte",
    "byte",
    "i16",
    "u16",
    "i32",
    "u32",
    "i64",
    "u64",
    "flag",
    "text",
    "f32_arr",
    "num",
    "ro_f32",
)


@pytest.fixture
async def writable_opcua_endpoint(unused_tcp_port: int) -> AsyncIterator[str]:
    """启动包含多种声明变体类型节点的本地 OPC UA 测试服务。

    Args: unused_tcp_port。
    """
    endpoint = f"opc.tcp://127.0.0.1:{unused_tcp_port}/opcua-write-test"
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        WRITABLE_SERVER_SOURCE,
        endpoint,
        env={
            name: value
            for name, value in os.environ.items()
            if not name.startswith(("COVERAGE_", "COV_CORE_"))
        },
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        assert process.stdout is not None
        assert (
            await asyncio.wait_for(process.stdout.readline(), 60) == b"READY\n"
        )
        yield endpoint
    finally:
        if process.returncode is None:
            process.terminate()
            await asyncio.wait_for(process.wait(), 10)


def _make_loaded_driver(endpoint: str) -> OpcuaDriver:
    """构造并预加载全部测试节点的 OPC UA 驱动。

    Args: endpoint。
    """
    driver = OpcuaDriver(connection=DriverConnection(endpoint=endpoint))
    driver.load_points(
        [
            PointSpec(code, f"ns=2;s={code}", 1000)
            for code in WRITABLE_POINT_CODES
        ]
    )
    return driver


async def test_write_matches_declared_float_and_integer_variant_types(
    writable_opcua_endpoint: str,
) -> None:
    """验证写值按节点声明类型编码 Float、各宽度整数、布尔与字符串。

    Args: writable_opcua_endpoint。
    """
    driver = _make_loaded_driver(writable_opcua_endpoint)
    try:
        await driver.connect()
        await driver.write("f32", 2.5)
        assert (await driver.read_many(["f32"]))[0][0] == pytest.approx(2.5)
        await driver.write("f32", 2)
        assert (await driver.read_many(["f32"]))[0][0] == pytest.approx(2.0)
        expected_values: list[tuple[str, object]] = [
            ("sbyte", -5),
            ("byte", 250),
            ("i16", -12),
            ("u16", 65535),
            ("i32", 42),
            ("u32", 100_000),
            ("i64", -999_999),
            ("u64", 999_999),
            ("flag", True),
            ("text", "ok"),
        ]
        for code, value in expected_values:
            await driver.write(code, value)
        samples = await driver.read_many([code for code, _ in expected_values])
        assert [sample[0] for sample in samples] == [
            value for _, value in expected_values
        ]
    finally:
        await driver.disconnect()


async def test_write_coerces_json_integer_for_double_and_float_arrays(
    writable_opcua_endpoint: str,
) -> None:
    """验证向 Double 与 Float 数组节点写入整数或混合数组能正常收敛。

    Args: writable_opcua_endpoint。
    """
    driver = _make_loaded_driver(writable_opcua_endpoint)
    try:
        await driver.connect()
        await driver.write("f64", 20)
        double_sample = (await driver.read_many(["f64"]))[0]
        assert double_sample[0] == 20.0
        assert isinstance(double_sample[0], float)

        await driver.write("f32_arr", [1.5, 2])
        array_sample = (await driver.read_many(["f32_arr"]))[0]
        assert array_sample[0] == [1.5, 2.0]
    finally:
        await driver.disconnect()


async def test_write_preserves_type_inference_for_abstract_number_node(
    writable_opcua_endpoint: str,
) -> None:
    """验证抽象 Number 类型节点回退到默认推断并成功写入。

    Args: writable_opcua_endpoint。
    """
    driver = _make_loaded_driver(writable_opcua_endpoint)
    try:
        await driver.connect()
        await driver.write("num", 3.5)
        assert (await driver.read_many(["num"]))[0][0] == 3.5
    finally:
        await driver.disconnect()


async def test_write_rejects_invalid_or_out_of_range_values_cleanly(
    writable_opcua_endpoint: str,
) -> None:
    """验证越界、类型不匹配或只读写入统一抛出 WriteRejected 且不改原值。

    Args: writable_opcua_endpoint。
    """
    invalid_cases: list[tuple[str, object]] = [
        ("i32", 2**40),
        ("i32", True),
        ("f32", float("nan")),
        ("f32", 1e39),
        ("f32", None),
        ("f32", "abc"),
        ("flag", 1),
        ("ro_f32", 1.5),
    ]
    driver = _make_loaded_driver(writable_opcua_endpoint)
    try:
        await driver.connect()
        for point_code, bad_value in invalid_cases:
            before = (await driver.read_many([point_code]))[0][0]
            with pytest.raises(WriteRejected) as error:
                await driver.write(point_code, bad_value)
            assert error.value.reason == "write_rejected"
            after = (await driver.read_many([point_code]))[0][0]
            assert after == before
    finally:
        await driver.disconnect()
