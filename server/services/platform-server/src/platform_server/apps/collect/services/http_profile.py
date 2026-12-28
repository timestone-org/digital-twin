"""校验 HTTP 采集数据源配置与点位寻址语法。"""

from collections.abc import Mapping

from collectwire import READ_MODE_POLL
from collectwire.http import (
    HttpOptions,
    validate_http_endpoint,
    validate_http_pointer,
)
from lib.crypto import SecretCipher
from lib.errors.base import FieldError
from platform_server.apps.collect.errors import PointInvalid, SourceInvalid
from platform_server.apps.collect.models import CollectSource

MIN_HTTP_POLL_INTERVAL_MS = 1000  # 最小轮询间隔（毫秒）
MIN_HEADER_CHARACTER = 32  # 请求头凭据允许的最小字符码位
MAX_HEADER_CHARACTER = 126  # 请求头凭据允许的最大字符码位


def validate_http_source(
    source: CollectSource,
    cipher: SecretCipher,
    *,
    plaintext_credential: str | None = None,
    options: Mapping[str, str] | None = None,
) -> None:
    """校验 HTTP 数据源的完整配置。

    Args: source, cipher, plaintext_credential, options。
    """
    if source.protocol != "http":
        return
    if (
        source.read_mode != READ_MODE_POLL
        or source.poll_interval_ms < MIN_HTTP_POLL_INTERVAL_MS
    ):
        raise SourceInvalid("HTTP 必须轮询，周期不得小于 1000ms")
    try:
        validate_http_endpoint(source.endpoint)
        raw_options = (
            options
            if options is not None
            else {
                str(key): str(value)
                for key, value in source.options_json.items()
            }
        )
        parsed = HttpOptions.from_options(raw_options)
    except ValueError as error:
        raise SourceInvalid(str(error)) from error
    _validate_credentials(
        source,
        cipher,
        parsed,
        plaintext_credential=plaintext_credential,
    )


def _validate_credentials(
    source: CollectSource,
    cipher: SecretCipher,
    options: HttpOptions,
    *,
    plaintext_credential: str | None = None,
) -> None:
    """校验 HTTP 认证方式对应的账号与凭据要求。

    Args: source, cipher, options, plaintext_credential。
    """
    if options.auth_type == "none":
        if source.username is not None or source.credential_enc is not None:
            raise SourceInvalid("HTTP 匿名认证不能配置账号或凭据")
        return
    if plaintext_credential is not None:
        secret: str | None = plaintext_credential
    elif source.credential_enc is None:
        secret = None
    else:
        secret = cipher.decrypt(source.credential_enc)
    if secret is None or not secret.strip():
        raise SourceInvalid("HTTP 认证必须配置有效凭据")
    if options.auth_type in ("basic", "digest", "oauth2_client_credentials"):
        if source.username is None or not source.username.strip():
            raise SourceInvalid("此 HTTP 认证方式必须配置账号或 client_id")
    elif source.username is not None:
        raise SourceInvalid("此 HTTP 认证方式只使用凭据，不接受账号")
    if options.auth_type in ("bearer", "api_key") and any(
        ord(char) < MIN_HEADER_CHARACTER or ord(char) > MAX_HEADER_CHARACTER
        for char in secret
    ):
        raise SourceInvalid("HTTP 请求头凭据包含不合法字符")


def validate_http_address(
    protocol: str,
    address: str,
    *,
    field: str,
) -> None:
    """校验 HTTP 点位的 JSON Pointer 地址语法。

    Args: protocol, address, field。
    """
    if protocol != "http":
        return
    try:
        validate_http_pointer(address)
    except ValueError as error:
        raise PointInvalid(
            "HTTP 点位地址不合法",
            details=(
                FieldError(
                    field=field,
                    code="invalid_http_pointer",
                    message=str(error),
                ),
            ),
        ) from error
