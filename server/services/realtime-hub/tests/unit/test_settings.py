"""配置默认值与旧 JWT 密钥校验口径。"""

import warnings

import pytest
from jwt.warnings import InsecureKeyLengthWarning
from pydantic import SecretStr, ValidationError
from realtime_hub.settings import Settings

from lib.auth.jwt import JwtCodec, TokenError

# auth-server 的 app_http_port，compose 与 .env.example 都写这个值
AUTH_SERVER_URL = "http://auth-server:8004"


def _make_settings() -> Settings:
    secret = SecretStr("x" * 32)
    return Settings(
        edge_signing_secret=secret,
        edge_service_key=secret,
        jwt_secret=secret,
        postgres_host="postgres",
        postgres_user="realtime",
        postgres_password=secret,
        postgres_db="digitaltwin",
        redis_host="redis",
    )


def test_the_default_auth_url_points_at_the_auth_port() -> None:
    assert Settings.model_fields["auth_base_url"].default == AUTH_SERVER_URL


@pytest.mark.parametrize(
    "sentinel",
    ["", "   ", "null", "NULL", "none", "None", "false", "FALSE", "off", "OFF"],
)
def test_previous_secret_disabled_sentinels_normalize_to_none(
    monkeypatch: pytest.MonkeyPatch, sentinel: str
) -> None:
    """空串与常见关闭占位值必须归为 None，不得成为 WS 验签密钥。"""
    monkeypatch.setenv("REALTIME_JWT_PREVIOUS_SECRET", sentinel)
    settings = _make_settings()
    assert settings.jwt_previous_secret is None
    assert settings.verification_keys() == ("x" * 32,)
    codec = JwtCodec(
        signing_key="x" * 32,
        verification_keys=settings.verification_keys(),
        issuer=settings.jwt_issuer,
    )
    if sentinel:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", InsecureKeyLengthWarning)
            forged, _ = JwtCodec(
                signing_key=sentinel,
                verification_keys=(sentinel,),
                issuer=settings.jwt_issuer,
            ).issue(subject="u-1", token_type="access", ttl_s=60)
        with pytest.raises(TokenError):
            codec.decode(forged, expected_type="access")


@pytest.mark.parametrize("weak", ["x", "short", "a" * 31])
def test_previous_secret_rejects_short_values(
    monkeypatch: pytest.MonkeyPatch, weak: str
) -> None:
    """非占位值且不足 32 字节的旧密钥必须在启动时拒绝。"""
    monkeypatch.setenv("REALTIME_JWT_PREVIOUS_SECRET", weak)
    with pytest.raises(ValidationError, match="jwt_previous_secret"):
        _make_settings()


def test_previous_secret_accepts_valid_32_byte_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """合法 32 字节以上旧密钥仍参与轮换验签。"""
    previous = "y" * 32
    monkeypatch.setenv("REALTIME_JWT_PREVIOUS_SECRET", previous)
    settings = _make_settings()
    assert settings.jwt_previous_secret is not None
    assert settings.verification_keys() == ("x" * 32, previous)
