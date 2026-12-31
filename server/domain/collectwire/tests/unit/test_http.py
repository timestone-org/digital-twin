"""HTTP 配置与点位路径拒绝秘密、未知配置和无效语法。"""

import pytest

from collectwire.http import (
    HttpOptions,
    parse_http_pointer,
    validate_http_endpoint,
    validate_http_pointer,
)


def test_default_options() -> None:
    """验证空配置解析为默认 HTTP 选项。"""
    options = HttpOptions.from_options({})
    assert options.method == "GET"
    assert options.auth_type == "none"
    assert options.timeout_s == 5


@pytest.mark.parametrize("address", ["$", "/", "/data/0/value", "/a~1b/~0"])
def test_pointer_paths(address: str) -> None:
    """验证合法 JSON Pointer 点位路径通过校验。

    Args: address。
    """
    validate_http_pointer(address)


@pytest.mark.parametrize("address", ["", "data.value", "/bad~2", "/bad~"])
def test_pointer_rejects_invalid_syntax(address: str) -> None:
    """验证非法 JSON Pointer 点位语法被拒绝。

    Args: address。
    """
    with pytest.raises(ValueError, match="HTTP 点位"):
        validate_http_pointer(address)
    with pytest.raises(ValueError, match="HTTP 点位"):
        parse_http_pointer(address)


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ("$", ()),
        ("/", ("",)),
        ("/data/0/value", ("data", "0", "value")),
        ("/a~1b/~0key/~01", ("a/b", "~key", "~1")),
        ("/a//b", ("a", "", "b")),
    ],
    ids=["root", "empty-key", "nested", "rfc6901-escapes", "empty-segment"],
)
def test_parse_http_pointer_decodes_rfc6901_tokens(
    address: str, expected: tuple[str, ...]
) -> None:
    """验证 JSON Pointer 按 RFC 6901 规则校验并解码为令牌元组。

    Args: address, expected。
    """
    assert parse_http_pointer(address) == expected


@pytest.mark.parametrize(
    "endpoint",
    [
        "file:///etc/passwd",
        "http://user:secret@host/a",
        "http://host/a#x",
        "http://host/a?api_key=secret",
        "http://169.254.169.254/latest",
    ],
)
def test_endpoint_rejects_unsafe_values(endpoint: str) -> None:
    """验证不安全的 HTTP 端点被拒绝。

    Args: endpoint。
    """
    with pytest.raises(ValueError, match="HTTP"):
        validate_http_endpoint(endpoint)


@pytest.mark.parametrize(
    "options",
    [
        {"method": "DELETE"},
        {"timeout_s": "nan"},
        {"timeout_s": "11"},
        {"surprise": "value"},
        {"headers_json": '{"Authorization":"secret"}'},
        {"query_json": '{"access_token":"secret"}'},
        {"method": "POST", "body_json": '{"nested":{"password":"secret"}}'},
        {"body_json": "{}"},
        {"headers_json": '{"X-Foo":2}'},
        {"headers_json": '{"X-Foo":"bad\\r\\nheader"}'},
    ],
)
def test_options_reject_invalid_or_secret_values(
    options: dict[str, str],
) -> None:
    """验证无效或包含秘密字段的 HTTP 配置被拒绝。

    Args: options。
    """
    with pytest.raises(ValueError, match="HTTP 请求配置不合法"):
        HttpOptions.from_options(options)
