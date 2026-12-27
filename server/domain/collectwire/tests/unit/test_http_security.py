"""HTTP 配置拒绝常见秘密命名变体、畸形 JSON 与路由覆盖。"""

import json
from urllib.parse import urlencode

import pytest

import collectwire.http as collectwire_http
from collectwire.http import (
    HttpOptions,
    http_origin,
    validate_http_endpoint,
    validate_http_pointer,
)


@pytest.mark.parametrize(
    "name",
    [
        "apiKey",
        "accessToken",
        "refreshToken",
        "clientSecret",
        " password ",
        "X-Auth-Token",
    ],
)
@pytest.mark.parametrize("location", ["header", "query", "body", "nested-body"])
def test_secret_name_variants_cannot_enter_public_request_options(
    name: str,
    location: str,
) -> None:
    """验证常见秘密字段名变体不能进入公开请求配置且不泄露取值。

    Args: name, location。
    """
    secret = "test-only-sensitive-option-value"
    options = {"method": "POST"}
    payload = {name: secret}
    if location == "nested-body":
        options["body_json"] = json.dumps({"items": [payload]})
    else:
        key = {
            "header": "headers_json",
            "query": "query_json",
            "body": "body_json",
        }[location]
        options[key] = json.dumps(payload)
    with pytest.raises(ValueError, match="HTTP") as captured:
        HttpOptions.from_options(options)
    assert secret not in str(captured.value)


@pytest.mark.parametrize(
    "name", ["apiKey", "accessToken", "clientSecret", " password "]
)
def test_secret_query_name_variants_cannot_enter_endpoint(name: str) -> None:
    """验证端点查询参数中的秘密字段名变体被拒绝且不泄露取值。

    Args: name。
    """
    secret = "test-only-sensitive-url-value"
    endpoint = "https://api.example.test/data?" + urlencode({name: secret})
    with pytest.raises(ValueError, match="HTTP") as captured:
        validate_http_endpoint(endpoint)
    assert secret not in str(captured.value)


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
def test_post_body_rejects_non_json_numeric_constants(literal: str) -> None:
    """验证请求体拒绝非标准 JSON 数值常量。

    Args: literal。
    """
    with pytest.raises(ValueError, match="HTTP"):
        HttpOptions.from_options(
            {"method": "POST", "body_json": '{"value":' + literal + "}"}
        )


@pytest.mark.parametrize(
    "header",
    [
        "host",
        "Content-Length",
        "transfer-encoding",
        "Proxy-Authorization",
        "COOKIE",
    ],
)
def test_api_key_header_cannot_override_routing_or_cookie_state(
    header: str,
) -> None:
    """验证 API Key 请求头不能覆盖路由或 Cookie 相关首部。

    Args: header。
    """
    with pytest.raises(ValueError, match="HTTP"):
        HttpOptions.from_options(
            {"auth_type": "api_key", "auth_header": header}
        )


@pytest.mark.parametrize(
    "options",
    [
        {"headers_json": '{"X-Data":"a","x-data":"b"}'},
        {
            "auth_type": "api_key",
            "auth_header": "X-Credential",
            "headers_json": '{"x-credential":"plaintext"}',
        },
        {
            "query_json": "{"
            + ",".join(f'"field{index}":"value"' for index in range(65))
            + "}"
        },
        {"method": "POST", "body_json": "[" * 65 + "0" + "]" * 65},
    ],
    ids=[
        "case-duplicate-headers",
        "api-key-header-collision",
        "query-field-limit",
        "body-depth-limit",
    ],
)
def test_request_shape_limits_cannot_be_bypassed(
    options: dict[str, str],
) -> None:
    """验证请求首部冲突与规模深度限制不可绕过。

    Args: options。
    """
    with pytest.raises(ValueError, match="HTTP"):
        HttpOptions.from_options(options)


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://169.254.169.254/latest",
        "http://[::ffff:169.254.169.254]/latest",
        "http://[fe80::1]/data",
        "http://[::]/data",
        "http://224.0.0.1/data",
        "http://100.100.100.200/latest/meta-data/",
        "http://[::ffff:100.100.100.200]/latest/meta-data/",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://[fd00:ec2::254%1]/latest/meta-data/",
        "http://[fd00:ec2::254%eth0]/latest/meta-data/",
        "http://[fd00:ec2::254%25eth0]/latest/meta-data/",
    ],
)
def test_metadata_and_non_unicast_literals_are_rejected(endpoint: str) -> None:
    """验证云元数据与非单播地址端点被拒绝。

    Args: endpoint。
    """
    with pytest.raises(ValueError, match="HTTP"):
        validate_http_endpoint(endpoint)


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://100.100.100.200/latest/token",
        "http://[fd00:ec2::254]/latest/token",
        "http://[fd00:ec2::254%1]/latest/token",
    ],
    ids=["alibaba-metadata", "aws-ipv6-metadata", "aws-ipv6-scoped-metadata"],
)
def test_oauth_endpoint_cannot_use_cloud_metadata(endpoint: str) -> None:
    """验证 OAuth 令牌端点拒绝云元数据地址。

    Args: endpoint。
    """
    with pytest.raises(ValueError, match="HTTP"):
        HttpOptions.from_options(
            {
                "auth_type": "oauth2_client_credentials",
                "token_endpoint": endpoint,
            }
        )


def test_origin_normalization_retains_scheme_host_and_effective_port() -> None:
    """验证 Origin 归一化保留协议、主机与有效端口。"""
    assert (
        http_origin("https://API.EXAMPLE.test/data?device=1")
        == "https://api.example.test:443"
    )
    assert (
        http_origin("http://192.168.1.10:8080/readings")
        == "http://192.168.1.10:8080"
    )
    assert http_origin("http://[::1]:8080/data") == "http://[::1]:8080"
    assert (
        http_origin("http://[fd00:1234::20%1]:8080/data")
        == "http://[fd00:1234::20%1]:8080"
    )


@pytest.mark.parametrize(
    "options",
    [
        {"headers_json": json.dumps({"X-Data": "x" * 65536})},
        {"method": "POST", "body_json": json.dumps("x" * 65536)},
        {"auth_type": "api_key", "auth_header": "invalid header"},
        {"auth_type": "oauth2_client_credentials"},
        {
            "auth_type": "oauth2_client_credentials",
            "token_endpoint": "http://user:secret@api.example.test/token",
        },
        {"scope": "readings"},
        {"token_endpoint": "https://api.example.test/token"},
    ],
    ids=[
        "header-size",
        "body-size",
        "api-key-header-syntax",
        "oauth-missing-endpoint",
        "oauth-url-userinfo",
        "unexpected-scope",
        "unexpected-token-endpoint",
    ],
)
def test_config_size_and_auth_endpoint_boundaries_are_explicit(
    options: dict[str, str],
) -> None:
    """验证配置大小及认证端点边界约束生效。

    Args: options。
    """
    with pytest.raises(ValueError, match="HTTP"):
        HttpOptions.from_options(options)


@pytest.mark.parametrize("address", ["/" + "x" * 1024, "/a" * 65])
def test_pointer_size_and_depth_are_bounded(address: str) -> None:
    """验证点位指针的长度与深度受上限约束。

    Args: address。
    """
    with pytest.raises(ValueError, match="HTTP"):
        validate_http_pointer(address)


@pytest.mark.parametrize(
    "endpoint",
    ["https://api.example.test:invalid/data", "http://[missing/data"],
)
def test_malformed_host_or_port_does_not_escape_validation(
    endpoint: str,
) -> None:
    """验证畸形主机或端口统一触发校验异常。

    Args: endpoint。
    """
    with pytest.raises(ValueError, match="HTTP"):
        validate_http_endpoint(endpoint)


def test_valid_oauth_configuration_retains_only_public_options() -> None:
    """验证合法 OAuth 配置仅保留公开选项并缓存归一化令牌端点 origin。"""
    options = HttpOptions.from_options(
        {
            "auth_type": "oauth2_client_credentials",
            "token_endpoint": "https://IDENTITY.EXAMPLE.TEST/token",
            "scope": "readings",
        }
    )
    assert options.token_endpoint == "https://IDENTITY.EXAMPLE.TEST/token"
    assert options.token_origin() == "https://identity.example.test:443"
    assert options.scope == "readings"
    assert "_token_origin" not in HttpOptions.model_json_schema()["properties"]


def test_post_body_supports_empty_arrays_and_finite_numbers() -> None:
    """验证 POST 请求体支持空数组与有限数值。"""
    options = HttpOptions.from_options(
        {"method": "POST", "body_json": "[[],1.25]"}
    )
    assert options.body_json == "[[],1.25]"
    assert options.token_origin() is None


def test_http_options_caches_parsed_headers_query_and_token_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 HttpOptions 构造后读取缓存不再重解析且映射副本互不污染。

    Args: monkeypatch。
    """
    options = HttpOptions.from_options(
        {
            "auth_type": "oauth2_client_credentials",
            "token_endpoint": "http://[fd00:1234::20]:8080/token",
            "headers_json": '{"X-Station": "A1"}',
            "query_json": '{"unit": "mw"}',
        }
    )

    def fail_reparse(_value: str) -> dict[str, str]:
        """在缓存生效后若再次调用字符串映射解析则主动失败。

        Args: _value。
        """
        raise AssertionError("headers/query 不应重复解析")

    def fail_origin(_endpoint: str) -> str:
        """在缓存生效后若再次解析令牌端点 origin 则主动失败。

        Args: _endpoint。
        """
        raise AssertionError("token_origin 不应重复解析")

    monkeypatch.setattr(collectwire_http, "_read_string_map", fail_reparse)
    monkeypatch.setattr(collectwire_http, "http_origin", fail_origin)
    headers = options.headers()
    query = options.query()
    assert headers == {"X-Station": "A1"}
    assert query == {"unit": "mw"}
    assert options.token_origin() == "http://[fd00:1234::20]:8080"
    headers["X-Injected"] = "secret"
    query["extra"] = "1"
    assert options.headers() == {"X-Station": "A1"}
    assert options.query() == {"unit": "mw"}
