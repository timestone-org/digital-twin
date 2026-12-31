"""验证令牌签发与校验契约：算法混淆、签名不符、类型不符、过期与密钥轮换。"""

from datetime import timedelta

import jwt as pyjwt
import pytest

from lib.auth import JwtCodec, TokenError
from lib.utils.timeutils import utcnow

SECRET = "unit-test-secret-0123456789abcdef-extra-bytes"  # 测试用主签名密钥
OTHER = "unit-test-other-0123456789abcdef-extra-bytes"  # 测试用备用或外部密钥
NOW = utcnow()  # 当前基准时刻
LONG_TTL_S = 3600  # 正例令牌有效期（秒）


def make_codec(*, previous: str | None = None) -> JwtCodec:
    """构造带可选轮换旧密钥的令牌编解码器。Args: previous。"""
    keys = (SECRET,) if previous is None else (SECRET, previous)
    return JwtCodec(signing_key=SECRET, verification_keys=keys, issuer="auth")


def test_issued_token_decodes_back_to_its_claims() -> None:
    """验证签发的令牌能正确解码回原始声明。"""
    codec = make_codec()
    token, claims = codec.issue(
        subject="u1", token_type="access", ttl_s=LONG_TTL_S, now=NOW
    )
    decoded = codec.decode(token, expected_type="access")
    assert decoded.subject == "u1"
    assert decoded.token_id == claims.token_id
    assert decoded.expires_at == (NOW + timedelta(seconds=LONG_TTL_S)).replace(
        microsecond=0
    )


def test_token_signed_with_another_key_is_rejected() -> None:
    """验证使用其他密钥签名的令牌会被拒绝。"""
    foreign = JwtCodec(
        signing_key=OTHER, verification_keys=(OTHER,), issuer="auth"
    )
    token, _ = foreign.issue(
        subject="u1", token_type="access", ttl_s=LONG_TTL_S, now=NOW
    )
    with pytest.raises(TokenError):
        make_codec().decode(token, expected_type="access")


def test_alg_none_token_is_rejected() -> None:
    """验证使用 none 算法的伪造令牌会被拒绝。"""
    payload = {
        "sub": "u1",
        "jti": "j1",
        "typ": "access",
        "iss": "auth",
        "iat": int(NOW.timestamp()),
        "exp": int((NOW + timedelta(hours=1)).timestamp()),
    }
    forged = pyjwt.encode(payload, key="", algorithm="none")
    with pytest.raises(TokenError):
        make_codec().decode(forged, expected_type="access")


def test_refresh_token_is_not_accepted_as_access_token() -> None:
    """验证刷新令牌不能作为访问令牌通过校验。"""
    codec = make_codec()
    token, _ = codec.issue(
        subject="u1", token_type="refresh", ttl_s=LONG_TTL_S, now=NOW
    )
    with pytest.raises(TokenError):
        codec.decode(token, expected_type="access")


def test_expired_token_is_rejected() -> None:
    """验证已过期的令牌会被拒绝。"""
    codec = make_codec()
    stale = NOW - timedelta(hours=2)
    token, _ = codec.issue(
        subject="u1", token_type="access", ttl_s=60, now=stale
    )
    with pytest.raises(TokenError):
        codec.decode(token, expected_type="access")


def test_token_from_previous_key_still_verifies_during_rotation() -> None:
    """验证密钥轮换期间旧密钥签发的有效令牌仍可通过校验。"""
    old = JwtCodec(signing_key=OTHER, verification_keys=(OTHER,), issuer="auth")
    token, _ = old.issue(
        subject="u1", token_type="access", ttl_s=LONG_TTL_S, now=NOW
    )
    rotated = make_codec(previous=OTHER)
    assert rotated.decode(token, expected_type="access").subject == "u1"


def test_token_from_another_issuer_is_rejected() -> None:
    """验证签发方不匹配的令牌会被拒绝。"""
    foreign = JwtCodec(
        signing_key=SECRET, verification_keys=(SECRET,), issuer="other"
    )
    token, _ = foreign.issue(
        subject="u1", token_type="access", ttl_s=LONG_TTL_S, now=NOW
    )
    with pytest.raises(TokenError):
        make_codec().decode(token, expected_type="access")


def test_token_missing_required_claim_is_rejected() -> None:
    """验证缺少必需声明字段的令牌会被拒绝。"""
    incomplete = pyjwt.encode(
        {
            "sub": "u1",
            "typ": "access",
            "iss": "auth",
            "iat": int(NOW.timestamp()),
            "exp": int((NOW + timedelta(hours=1)).timestamp()),
        },
        SECRET,
        algorithm="HS256",
    )
    with pytest.raises(TokenError):
        make_codec().decode(incomplete, expected_type="access")


def test_extra_claims_survive_the_roundtrip() -> None:
    """验证附加声明在令牌签发和解码往返后完整保留。"""
    codec = make_codec()
    token, _ = codec.issue(
        subject="u1",
        token_type="access",
        ttl_s=LONG_TTL_S,
        extra={"tenant": "t1"},
        now=NOW,
    )
    assert codec.decode(token, expected_type="access").extra == {"tenant": "t1"}


def test_an_empty_rotation_key_is_not_a_key() -> None:
    """验证空字符串轮换密钥不会干扰过期令牌收敛为 TokenError。"""
    codec = make_codec(previous="")
    token, _ = codec.issue(
        subject="u1",
        token_type="access",
        ttl_s=LONG_TTL_S,
        now=utcnow() - timedelta(hours=2),
    )

    with pytest.raises(TokenError):
        codec.decode(token, expected_type="access")


def test_an_empty_rotation_key_still_verifies_a_good_token() -> None:
    """验证配置空字符串轮换密钥时有效令牌仍可通过主密钥校验。"""
    codec = make_codec(previous="")
    token, _ = codec.issue(
        subject="u1", token_type="access", ttl_s=LONG_TTL_S, now=NOW
    )

    assert codec.decode(token, expected_type="access").subject == "u1"


def test_a_codec_with_no_usable_key_refuses_instead_of_crashing() -> None:
    """验证无可用密钥时解码器会抛出 TokenError 拒绝请求。"""
    codec = JwtCodec(signing_key="", verification_keys=("",), issuer="auth")

    with pytest.raises(TokenError):
        codec.decode("x.y.z", expected_type="access")
