"""验证账号访问令牌的配置与旧密钥校验。"""

import warnings

import pytest
from jwt.warnings import InsecureKeyLengthWarning
from pydantic import SecretStr, ValidationError

from auth_server.settings import Settings
from lib.auth.jwt import JwtCodec, TokenError


def _make_settings(*, jwt_access_ttl_s: int = 900) -> Settings:
    secret = SecretStr("x" * 32)
    return Settings(
        jwt_secret=secret,
        edge_signing_secret=secret,
        edge_service_key=secret,
        postgres_host="postgres",
        postgres_user="auth",
        postgres_password=secret,
        postgres_db="digitaltwin",
        redis_host="redis",
        jwt_access_ttl_s=jwt_access_ttl_s,
    )


@pytest.mark.parametrize("ttl_s", [0, 901])
def test_access_token_lifetime_must_be_positive_and_at_most_900s(
    ttl_s: int,
) -> None:
    with pytest.raises(ValidationError, match="jwt_access_ttl_s"):
        _make_settings(jwt_access_ttl_s=ttl_s)


@pytest.mark.parametrize(
    "sentinel",
    ["", "   ", "null", "NULL", "none", "None", "false", "FALSE", "off", "OFF"],
)
def test_previous_secret_disabled_sentinels_normalize_to_none(
    monkeypatch: pytest.MonkeyPatch, sentinel: str
) -> None:
    """空串与常见关闭占位值必须归为 None，不得成为有效 HS256 验签密钥。"""
    monkeypatch.setenv("AUTH_JWT_PREVIOUS_SECRET", sentinel)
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
            forged_token, _ = JwtCodec(
                signing_key=sentinel,
                verification_keys=(sentinel,),
                issuer=settings.jwt_issuer,
            ).issue(subject="u-1", token_type="access", ttl_s=60)
        with pytest.raises(TokenError):
            codec.decode(forged_token, expected_type="access")


@pytest.mark.parametrize("weak", ["x", "short", "a" * 31])
def test_previous_secret_rejects_values_shorter_than_32_bytes(
    monkeypatch: pytest.MonkeyPatch, weak: str
) -> None:
    """非占位值且不足 32 字节的旧密钥必须在启动时拒绝。"""
    monkeypatch.setenv("AUTH_JWT_PREVIOUS_SECRET", weak)
    with pytest.raises(ValidationError, match="jwt_previous_secret"):
        _make_settings()


def test_previous_secret_accepts_valid_32_byte_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """合法的 32 字节以上旧密钥仍按轮换规则参与验签。"""
    previous = "y" * 32
    monkeypatch.setenv("AUTH_JWT_PREVIOUS_SECRET", previous)
    settings = _make_settings()
    assert settings.jwt_previous_secret is not None
    assert settings.verification_keys() == ("x" * 32, previous)
