"""配置默认值与旧 JWT 密钥校验口径。"""

import warnings

import pytest
from jwt.warnings import InsecureKeyLengthWarning
from pydantic import SecretStr, ValidationError
from realtime_hub.settings import Settings

from lib.auth.jwt import JwtCodec, TokenError

AUTH_SERVER_URL = "http://auth-server:8004"  # 默认认证服务地址


def _make_settings() -> Settings:
    """构造测试用实时中心配置实例。"""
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
    """验证默认认证服务地址指向约定地址。"""
    assert Settings.model_fields["auth_base_url"].default == AUTH_SERVER_URL


@pytest.mark.parametrize(
    "sentinel",
    ["", "   ", "null", "NULL", "none", "None", "false", "FALSE", "off", "OFF"],
)
def test_previous_secret_disabled_sentinels_normalize_to_none(
    monkeypatch: pytest.MonkeyPatch, sentinel: str
) -> None:
    """验证关闭占位值归一化为空且不能用于验签。Args: monkeypatch, sentinel。"""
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
    """验证不足最小长度的旧密钥被拒绝。Args: monkeypatch, weak。"""
    monkeypatch.setenv("REALTIME_JWT_PREVIOUS_SECRET", weak)
    with pytest.raises(ValidationError, match="jwt_previous_secret"):
        _make_settings()


def test_previous_secret_accepts_valid_32_byte_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证满足长度要求的旧密钥参与轮换验签。Args: monkeypatch。"""
    previous = "y" * 32
    monkeypatch.setenv("REALTIME_JWT_PREVIOUS_SECRET", previous)
    settings = _make_settings()
    assert settings.jwt_previous_secret is not None
    assert settings.verification_keys() == ("x" * 32, previous)
