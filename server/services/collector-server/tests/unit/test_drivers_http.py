"""验证 HTTP 驱动的逐点解析、对齐、错误分档与响应资源限制。"""

import asyncio

import httpx
import pytest

from collector_server.apps.collect.drivers.base import (
    BrowseNotSupported,
    DriverNotConnected,
    WriteNotSupported,
)
from collector_server.apps.collect.drivers.http import (
    mapping as http_mapping,
)
from collector_server.apps.collect.drivers.http import (
    transport as http_transport,
)
from collector_server.apps.collect.drivers.http.errors import (
    HttpAuthenticationRejected,
    HttpConfigurationInvalid,
    HttpRequestFailed,
    HttpResponseInvalid,
)
from collectwire import DataType
from unit.http_driver_fakes import (
    NOW_MS,
    SECRET,
    ChunkedBody,
    GatedHandler,
    HttpSetup,
    RecordingHandler,
    driver_for,
    point,
)


@pytest.mark.parametrize(
    ("value", "kind", "expected"),
    [
        (True, "bool", True),
        (0, "bool", False),
        (1, "bool", True),
        ("0", "bool", False),
        ("1", "bool", True),
        ("TRUE", "bool", True),
        ("false", "bool", False),
        (7, "int", 7),
        ("-7", "int", -7),
        ("+7", "int", 7),
        (21.5, "float", 21.5),
        ("21.5", "float", 21.5),
        (0, "float", 0.0),
        ("运行", "string", "运行"),
        (False, None, False),
        (7, None, 7),
        ("自动", None, "自动"),
        (21.5, None, 21.5),
    ],
)
async def test_declared_scalar_types_are_converted(
    value: object, kind: DataType | None, expected: object
) -> None:
    """验证声明的标量类型按预期完成转换。

    Args: value, kind, expected。
    """
    driver = driver_for(lambda _: httpx.Response(200, json={"value": value}))
    driver.load_points([point(kind=kind)])
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(expected, NOW_MS, "good")]
    finally:
        await driver.disconnect()


@pytest.mark.parametrize(
    ("value", "kind"),
    [
        (None, "float"),
        ({}, "string"),
        ([], "float"),
        (True, "int"),
        (True, "float"),
        (1.5, "int"),
        ("1.5", "int"),
        ("value", "float"),
        ("NaN", "float"),
        ("Infinity", "float"),
        ("1e309", "float"),
        (2, "bool"),
        ("yes", "bool"),
        (21.5, "string"),
    ],
)
async def test_invalid_or_missing_scalar_is_bad_without_stopping_siblings(
    value: object, kind: DataType | None
) -> None:
    """验证非法或缺失标量标记为 bad 且不影响同批其他点位。

    Args: value, kind。
    """
    driver = driver_for(
        lambda _: httpx.Response(200, json={"value": value, "ok": 12})
    )
    driver.load_points([point(kind=kind), point("ok", "/ok", "int")])
    await driver.connect()
    try:
        assert await driver.read_many(["value", "ok"]) == [
            (None, NOW_MS, "bad"),
            (12, NOW_MS, "good"),
        ]
        await driver.healthcheck()
    finally:
        await driver.disconnect()


async def test_pointer_escape_array_root_and_input_order_are_preserved() -> (
    None
):
    """验证指针转义、数组索引、根节点与输入顺序保持一致。"""
    handler = RecordingHandler(
        [httpx.Response(200, json={"a/b": {"~key": [21.5]}, "flag": True})]
    )
    driver = driver_for(handler)
    driver.load_points(
        [
            point("temp", "/a~1b/~0key/0"),
            point("flag", "/flag", "bool"),
            point("root", "$", "string"),
            point("bad-index", "/a~1b/~0key/01"),
        ]
    )
    await driver.connect()
    try:
        assert await driver.read_many(
            ["flag", "unknown", "temp", "temp", "root", "bad-index"]
        ) == [
            (True, NOW_MS, "good"),
            (None, NOW_MS, "bad"),
            (21.5, NOW_MS, "good"),
            (21.5, NOW_MS, "good"),
            (None, NOW_MS, "bad"),
            (None, NOW_MS, "bad"),
        ]
        assert len(handler.requests) == 1
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("value", [21.5, 0, -7])
async def test_root_scalar_is_a_point(value: float) -> None:
    """验证根级标量响应可作为点位值正常读取。

    Args: value。
    """
    driver = driver_for(lambda _: httpx.Response(200, json=value))
    driver.load_points([point(address="$")])
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(value, NOW_MS, "good")]
    finally:
        await driver.disconnect()


@pytest.mark.parametrize(
    "address", ["/absent", "/items/3", "/items/-1", "/items/-", "/value/child"]
)
async def test_unresolved_pointer_is_bad(address: str) -> None:
    """验证无法解析的指针路径返回 bad 质量。

    Args: address。
    """
    driver = driver_for(
        lambda _: httpx.Response(200, json={"items": [3], "value": 1})
    )
    driver.load_points([point(address=address)])
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
    finally:
        await driver.disconnect()


async def test_empty_unknown_and_unloaded_points_make_no_request() -> None:
    """验证空、未知或未加载的点位集合不会发起网络请求。"""
    handler = RecordingHandler()
    driver = driver_for(handler)
    assert (
        driver.load_points([point(address="bad-path"), point("bad", "/bad~2")])
        == 0
    )
    assert (
        await driver.read_many(["value", "unknown"])
        == [(None, NOW_MS, "bad")] * 2
    )
    assert handler.requests == []


@pytest.mark.parametrize(
    ("status", "error_type", "category"),
    [
        (401, HttpAuthenticationRejected, "auth"),
        (403, HttpAuthenticationRejected, "auth"),
        (429, HttpRequestFailed, "transient"),
        (500, HttpRequestFailed, "transient"),
        (503, HttpRequestFailed, "transient"),
        (301, HttpConfigurationInvalid, "config"),
        (302, HttpConfigurationInvalid, "config"),
        (307, HttpConfigurationInvalid, "config"),
        (400, HttpConfigurationInvalid, "config"),
        (404, HttpConfigurationInvalid, "config"),
    ],
)
async def test_request_errors_are_bad_classified_and_never_retried(
    status: int, error_type: type[Exception], category: str
) -> None:
    """验证异常状态码返回 bad、正确分类且不触发重试或泄露响应内容。

    Args: status, error_type, category。
    """
    handler = RecordingHandler(
        [
            httpx.Response(
                status,
                headers={"Location": "http://169.254.169.254/latest/meta-data"},
                text=SECRET,
            )
        ]
    )
    driver = driver_for(handler)
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        with pytest.raises(error_type) as caught:
            await driver.healthcheck()
        assert driver.classify_error(caught.value) == category
        assert SECRET not in str(caught.value)
        assert len(handler.requests) == 1
    finally:
        await driver.disconnect()


@pytest.mark.parametrize(
    "payload",
    [b"not-json", b"\xff", b'{"value":1} trailing', b"{", b'"unterminated'],
)
async def test_malformed_response_closes_and_marks_the_source_invalid(
    payload: bytes,
) -> None:
    """验证畸形 JSON 响应关闭流并记录响应无效错误。

    Args: payload。
    """
    stream = ChunkedBody((payload,))
    driver = driver_for(lambda _: httpx.Response(200, stream=stream))
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        with pytest.raises(HttpResponseInvalid):
            await driver.healthcheck()
        assert stream.is_closed is True
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("encoding", ["gzip", "deflate", "br"])
async def test_compressed_response_is_refused(encoding: str) -> None:
    """验证带压缩内容编码的响应被拒绝。

    Args: encoding。
    """
    driver = driver_for(
        lambda _: httpx.Response(
            200,
            headers={"Content-Encoding": encoding},
            stream=ChunkedBody((b"{}",)),
        )
    )
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        with pytest.raises(HttpResponseInvalid):
            await driver.healthcheck()
    finally:
        await driver.disconnect()


async def test_streamed_response_cannot_exceed_its_size_budget() -> None:
    """验证流式响应超出大小上限时被拒绝并关闭流。"""
    stream = ChunkedBody((b'{"value":', b"1", b"}"))
    driver = driver_for(
        lambda _: httpx.Response(200, stream=stream),
        HttpSetup(options={"max_response_bytes": "10"}),
    )
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        with pytest.raises(HttpResponseInvalid, match="大小上限"):
            await driver.healthcheck()
        assert stream.is_closed is True
    finally:
        await driver.disconnect()


@pytest.mark.parametrize(
    "error_type",
    [httpx.ConnectError, httpx.ReadTimeout, httpx.RemoteProtocolError, OSError],
)
async def test_transport_failures_do_not_expose_upstream_text(
    error_type: type[Exception], caplog: pytest.LogCaptureFixture
) -> None:
    """验证传输失败异常与日志不泄露上游敏感文本。

    Args: error_type, caplog。
    """

    def fail(_: httpx.Request) -> httpx.Response:
        """抛出包含敏感文本的指定传输层异常。

        Args: _。
        """
        raise error_type(SECRET)

    driver = driver_for(fail)
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        with pytest.raises(HttpRequestFailed) as caught:
            await driver.healthcheck()
        assert SECRET not in str(caught.value)
        assert SECRET not in caplog.text
    finally:
        await driver.disconnect()


async def test_error_is_cleared_after_a_successful_response() -> None:
    """验证后续请求成功后清除此前的异常健康状态。"""
    handler = RecordingHandler(
        [httpx.Response(503), httpx.Response(200, json={"value": 21.5})]
    )
    driver = driver_for(handler)
    await driver.connect()
    try:
        assert (await driver.read_many(["value"]))[0][2] == "bad"
        assert await driver.read_many(["value"]) == [(21.5, NOW_MS, "good")]
        await driver.healthcheck()
    finally:
        await driver.disconnect()


async def test_timeout_cancels_the_underlying_request() -> None:
    """验证请求超时时取消底层请求并记录失败状态。"""
    handler = GatedHandler()
    driver = driver_for(handler, HttpSetup(options={"timeout_s": "0.01"}))
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        assert handler.cancelled.is_set() is True
        assert handler.active == 0
        with pytest.raises(HttpRequestFailed):
            await driver.healthcheck()
    finally:
        await driver.disconnect()


async def test_caller_cancellation_is_preserved() -> None:
    """验证调用方取消时向上透传取消信号并终止底层请求。"""
    handler = GatedHandler()
    driver = driver_for(handler)
    await driver.connect()
    task = asyncio.create_task(driver.read_many(["value"]))
    try:
        await handler.entered.get()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert handler.cancelled.is_set() is True
        assert handler.active == 0
    finally:
        await driver.disconnect()


async def test_lifecycle_and_read_only_operations_are_explicit() -> None:
    """验证驱动生命周期切换及只读能力边界行为明确。"""
    driver = driver_for(RecordingHandler())
    with pytest.raises(DriverNotConnected):
        await driver.read_many(["value"])
    await driver.connect()
    await driver.connect()
    await driver.healthcheck()
    with pytest.raises(BrowseNotSupported):
        await driver.browse(None)
    with pytest.raises(BrowseNotSupported):
        await driver.browse_page(None)
    await driver.release_browse("unused")
    with pytest.raises(BrowseNotSupported):
        await driver.subscribe([point()], lambda *_: None)
    with pytest.raises(WriteNotSupported):
        await driver.write("value", 1)
    assert await driver.unsubscribe(["value"]) == 0
    await driver.disconnect()
    await driver.disconnect()
    with pytest.raises(DriverNotConnected):
        await driver.healthcheck()


async def test_empty_point_read_is_a_real_connectivity_probe() -> None:
    """验证空点位读取会发起真实的连通性探测请求。"""
    handler = RecordingHandler()
    driver = driver_for(handler)
    await driver.connect()
    try:
        assert await driver.read_many([]) == []
        assert len(handler.requests) == 1
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("status", [401, 404, 503])
async def test_connectivity_probe_propagates_upstream_failure(
    status: int,
) -> None:
    """验证连通性探测将上游异常状态码透传给调用方。

    Args: status。
    """
    driver = driver_for(RecordingHandler([httpx.Response(status)]))
    await driver.connect()
    try:
        with pytest.raises(
            (
                HttpAuthenticationRejected,
                HttpConfigurationInvalid,
                HttpRequestFailed,
            )
        ):
            await driver.read_many([])
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("status", [401, 403, 404])
async def test_permanent_failure_blocks_further_polling_requests(
    status: int,
) -> None:
    """验证永久性失败会阻止后续轮询继续发起请求。

    Args: status。
    """
    handler = RecordingHandler([httpx.Response(status)])
    driver = driver_for(handler)
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        assert len(handler.requests) == 1
    finally:
        await driver.disconnect()


@pytest.mark.parametrize(
    ("value", "kind", "expected", "quality"),
    [
        (9007199254740991, "int", 9007199254740991, "good"),
        (-9007199254740991, "int", -9007199254740991, "good"),
        (9007199254740992, "int", None, "bad"),
        (-9007199254740992, "int", None, "bad"),
        ("9007199254740993", "int", None, "bad"),
        (9007199254740993, "string", "9007199254740993", "good"),
    ],
)
async def test_large_integer_precision_uses_explicit_string_points(
    value: object, kind: DataType, expected: object, quality: str
) -> None:
    """验证超安全整数范围的值需通过字符串点位保真读取。

    Args: value, kind, expected, quality。
    """
    driver = driver_for(lambda _: httpx.Response(200, json={"value": value}))
    driver.load_points([point(kind=kind)])
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [
            (expected, NOW_MS, quality)
        ]
    finally:
        await driver.disconnect()


async def test_ten_thousand_points_share_one_http_response() -> None:
    """验证万级点位可复用单次 HTTP 响应完成解析与对齐。"""
    handler = RecordingHandler(
        [httpx.Response(200, json={"values": list(range(10_000))})]
    )
    driver = driver_for(handler)
    codes = [f"value_{index}" for index in range(10_000)]
    assert (
        driver.load_points(
            [
                point(code, f"/values/{index}", "int")
                for index, code in enumerate(codes)
            ]
        )
        == 10_000
    )
    await driver.connect()
    try:
        samples = await asyncio.wait_for(driver.read_many(codes), timeout=5)
        assert len(samples) == 10_000
        assert samples[0] == (0, NOW_MS, "good")
        assert samples[-1] == (9999, NOW_MS, "good")
        assert len(handler.requests) == 1
    finally:
        await driver.disconnect()


async def test_buffered_response_cannot_exceed_its_size_budget() -> None:
    """验证非流式响应超出大小上限时被拒绝。"""
    handler = RecordingHandler([httpx.Response(200, json={"value": "x" * 100})])
    driver = driver_for(
        handler, HttpSetup(options={"max_response_bytes": "32"})
    )
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(None, NOW_MS, "bad")]
        with pytest.raises(HttpResponseInvalid, match="大小上限"):
            await driver.healthcheck()
    finally:
        await driver.disconnect()


async def test_revoked_driver_never_opens_a_fresh_network_request() -> None:
    """验证驱动被撤销后不再发起新的网络请求。"""
    handler = RecordingHandler()
    driver = driver_for(handler)
    await driver.connect()
    driver.revoke()
    try:
        with pytest.raises(DriverNotConnected):
            await driver.read_many(["value"])
        assert handler.requests == []
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
async def test_nonfinite_json_response_marks_the_whole_round_bad(
    literal: str,
) -> None:
    """验证包含非有限数值的 JSON 响应使整轮读取标记为 bad。

    Args: literal。
    """
    payload = '{"value":' + literal + ',"ok":12}'
    driver = driver_for(lambda _: httpx.Response(200, content=payload))
    driver.load_points([point(), point("ok", "/ok", "int")])
    await driver.connect()
    try:
        assert (
            await driver.read_many(["value", "ok"])
            == [(None, NOW_MS, "bad")] * 2
        )
        with pytest.raises(HttpResponseInvalid, match="非有限"):
            await driver.healthcheck()
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("shape", ["object", "array"])
@pytest.mark.parametrize("depth", [64, 65])
async def test_response_json_depth_has_an_exact_boundary(
    shape: str, depth: int
) -> None:
    """验证响应 JSON 嵌套深度按精确上限判定通过或拒绝。

    Args: shape, depth。
    """
    document: object = 21.5
    for _ in range(depth):
        document = {"value": document} if shape == "object" else [document]
    driver = driver_for(lambda _: httpx.Response(200, json=document))
    await driver.connect()
    try:
        if depth == 64:
            assert await driver.read_many([]) == []
        else:
            with pytest.raises(HttpResponseInvalid, match="深度上限"):
                await driver.read_many([])
    finally:
        await driver.disconnect()


@pytest.mark.parametrize("header", ["IDENTITY", "Identity", " identity "])
async def test_identity_content_encoding_is_case_insensitive(
    header: str,
) -> None:
    """验证 identity 内容编码匹配不区分大小写。

    Args: header。
    """
    driver = driver_for(
        lambda _: httpx.Response(
            200,
            headers={"Content-Encoding": header},
            json={"value": 19.5},
        )
    )
    driver.load_points([point()])
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(19.5, NOW_MS, "good")]
        await driver.healthcheck()
    finally:
        await driver.disconnect()


async def test_fetch_json_reuses_module_type_adapter_across_polls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 HTTP 轮询复用模块级 JSON 校验适配器且不再逐次重建 TypeAdapter。

    Args: monkeypatch。
    """

    def fail_new_adapter(*_args: object, **_kwargs: object) -> object:
        """禁止在轮询热路径重新构造 TypeAdapter 实例。

        Args: _args, _kwargs。
        """
        raise AssertionError("fetch_json 不应逐次构造 TypeAdapter")

    monkeypatch.setattr(http_transport, "TypeAdapter", fail_new_adapter)
    driver = driver_for(lambda _: httpx.Response(200, json={"value": 42.0}))
    driver.load_points([point()])
    await driver.connect()
    try:
        assert await driver.read_many(["value"]) == [(42.0, NOW_MS, "good")]
        assert await driver.read_many(["value"]) == [(42.0, NOW_MS, "good")]
    finally:
        await driver.disconnect()


async def test_compiled_pointers_are_reused_across_polls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 JSON Pointer 在点位装载阶段预编译并在后续轮询直接复用。

    Args: monkeypatch。
    """
    assert (
        http_mapping.resolve_pointer({"a/b": [{"c~d": 7}]}, "/a~1b/0/c~0d") == 7
    )
    assert http_mapping.resolve_pointer(42, "$") == 42
    assert http_mapping.resolve_pointer({"": "empty"}, "/") == "empty"
    with pytest.raises(ValueError, match="JSON Pointer"):
        http_mapping.compile_pointer("not-a-pointer")

    driver = driver_for(
        lambda _: httpx.Response(200, json={"a/b": [{"c~d": 7}]})
    )
    assert driver.load_points([point(address="/a~1b/0/c~0d", kind="int")]) == 1
    await driver.connect()

    def fail_compile(*_args: object, **_kwargs: object) -> object:
        """断言轮询读取阶段不再重新编译 JSON Pointer。

        Args: _args, _kwargs。
        """
        raise AssertionError("轮询阶段不应重复编译 JSON Pointer")

    monkeypatch.setattr(http_mapping, "compile_pointer", fail_compile)
    try:
        assert await driver.read_many(["value"]) == [(7, NOW_MS, "good")]
        assert await driver.read_many(["value"]) == [(7, NOW_MS, "good")]
    finally:
        await driver.disconnect()
