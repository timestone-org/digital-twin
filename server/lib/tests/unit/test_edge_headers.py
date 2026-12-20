"""验证签名身份头的验签与拒绝原因契约。"""

import uuid

from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
    sign_named_context,
)
from lib.auth.edge_headers import (
    REASON_BAD_EXPIRY,
    REASON_BAD_SIGNATURE,
    REASON_BAD_SUBJECT,
    REASON_MISSING,
    REASON_TRUNCATED,
    decode_caller,
)
from lib.utils.timeutils import utcnow

SECRET = "unit-test-edge-signing-secret-0123456789"  # 测试用签名密钥
OTHER_SECRET = "unit-test-another-secret-0123456789abc"  # 另一组不匹配密钥
CODES = ("ac:view", "ac:manage")  # 测试用权限码集合


def build_headers(
    *,
    codes: tuple[str, ...] = CODES,
    secret: str = SECRET,
    lifetime_s: int = 60,
    role: str = "管理员",
    has_name_proof: bool = True,
) -> dict[str, str]:
    """构造一组签名身份头。

    Args: codes, secret, lifetime_s, role, has_name_proof。
    """
    user_id = str(uuid.uuid4())
    encoded_role = encode_identity(role)
    permissions = encode_permissions(codes)
    expires_at = int(utcnow().timestamp()) + lifetime_s
    context = SignedContext(
        user_id=user_id,
        role=encoded_role,
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    username = encode_identity("测试员")
    headers = {
        "X-Auth-User-Id": user_id,
        "X-Auth-Username": username,
        "X-Auth-Role": encoded_role,
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(secret, context),
    }
    if has_name_proof:
        headers["X-Auth-Sig-V2"] = sign_named_context(secret, context, username)
    return headers


def caller_of(headers: dict[str, str]) -> object:
    """解码请求头并返回调用者身份，不可信时返回 None。

    Args: headers。
    """
    return decode_caller(headers, signing_secret=SECRET, now=utcnow()).caller


def test_valid_headers_yield_the_signed_identity() -> None:
    """验证合法签名身份头可还原完整调用者身份。"""
    headers = build_headers()
    caller = caller_of(headers)
    assert caller is not None
    assert str(caller.user_id) == headers["X-Auth-User-Id"]
    assert caller.role == "管理员"
    assert caller.username == "测试员"
    assert caller.permissions == frozenset(CODES)


def test_legacy_identity_keeps_the_verified_account_id_as_its_display() -> None:
    """验证缺少用户名证明时沿用已验签账号标识作为用户名。"""
    headers = build_headers(has_name_proof=False)
    caller = caller_of(headers)
    assert caller is not None
    assert caller.username == headers["X-Auth-User-Id"]
    assert str(caller.user_id) == headers["X-Auth-User-Id"]
    assert caller.role == "管理员"
    assert caller.permissions == frozenset(CODES)


def test_an_incomplete_named_proof_is_rejected_by_the_decoder() -> None:
    """验证不完整的用户名签名证明会被解码器拒绝。"""
    headers = build_headers()
    headers["X-Auth-Sig-V2"] = ""
    assert caller_of(headers) is None


def test_headers_without_any_signature_are_untrusted() -> None:
    """验证缺少签名的身份头会被判定为不可信。"""
    forged = {
        "X-Auth-User-Id": str(uuid.uuid4()),
        "X-Auth-Role": "admin",
        "X-Auth-Permissions": encode_permissions(CODES),
        "X-Auth-Exp": str(int(utcnow().timestamp()) + 60),
    }
    assert caller_of(forged) is None


def test_permissions_tampered_after_signing_are_untrusted() -> None:
    """验证签名后被篡改的权限头会被判定为不可信。"""
    headers = build_headers(codes=("ac:view",))
    headers["X-Auth-Permissions"] = encode_permissions(CODES)
    assert caller_of(headers) is None


def test_signature_from_another_secret_is_untrusted() -> None:
    """验证由其他密钥签名的身份头会被判定为不可信。"""
    assert caller_of(build_headers(secret=OTHER_SECRET)) is None


def test_expired_headers_are_untrusted() -> None:
    """验证已过期的身份头会被判定为不可信。"""
    assert caller_of(build_headers(lifetime_s=-1)) is None


def test_truncation_marker_is_untrusted() -> None:
    """验证携带权限截断标记的身份头会被判定为不可信。"""
    headers = build_headers()
    headers.pop("X-Auth-Permissions")
    headers["X-Auth-Permissions-Truncated"] = "1"
    assert caller_of(headers) is None


def test_missing_expiry_is_untrusted() -> None:
    """验证缺少过期时间的身份头会被判定为不可信。"""
    headers = build_headers()
    del headers["X-Auth-Exp"]
    assert caller_of(headers) is None


def test_non_numeric_expiry_is_untrusted() -> None:
    """验证过期时间非数字的身份头会被判定为不可信。"""
    headers = build_headers()
    headers["X-Auth-Exp"] = "很快"
    assert caller_of(headers) is None


def test_user_id_that_is_not_a_uuid_is_untrusted() -> None:
    """验证用户标识非合法 UUID 的身份头会被判定为不可信。"""
    user_id = "not-a-uuid"
    permissions = encode_permissions(CODES)
    expires_at = int(utcnow().timestamp()) + 60
    context = SignedContext(
        user_id=user_id,
        role="admin",
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    headers = {
        "X-Auth-User-Id": user_id,
        "X-Auth-Role": "admin",
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(SECRET, context),
    }
    assert caller_of(headers) is None


def test_empty_permission_set_stays_empty_rather_than_falling_back() -> None:
    """验证空权限集合在验签后保持为空而不回退为更高权限。"""
    caller = caller_of(build_headers(codes=()))
    assert caller is not None
    assert caller.permissions == frozenset()


def reason_of(headers: dict[str, str]) -> str:
    """解码请求头并返回拒绝原因码。

    Args: headers。
    """
    return decode_caller(headers, signing_secret=SECRET, now=utcnow()).reason


def test_a_trusted_caller_carries_no_reason() -> None:
    """验证可信调用者不携带拒绝原因。"""
    assert reason_of(build_headers()) == ""


def test_every_rejection_says_which_step_it_stopped_at() -> None:
    """验证不同验签失败场景返回各自对应的拒绝原因码。"""
    truncated = build_headers()
    truncated["X-Auth-Permissions-Truncated"] = "1"
    missing = build_headers()
    del missing["X-Auth-Sig"]
    bad_expiry = build_headers()
    bad_expiry["X-Auth-Exp"] = "很快"
    assert reason_of(truncated) == REASON_TRUNCATED
    assert reason_of(missing) == REASON_MISSING
    assert reason_of(bad_expiry) == REASON_BAD_EXPIRY
    assert reason_of(build_headers(secret=OTHER_SECRET)) == (
        REASON_BAD_SIGNATURE
    )


def test_a_signed_but_malformed_subject_says_so() -> None:
    """验证主体标识格式非法的已签名请求头返回主体错误原因码。"""
    user_id = "not-a-uuid"
    permissions = encode_permissions(CODES)
    expires_at = int(utcnow().timestamp()) + 60
    context = SignedContext(
        user_id=user_id,
        role="admin",
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    headers = {
        "X-Auth-User-Id": user_id,
        "X-Auth-Role": "admin",
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(SECRET, context),
    }
    assert reason_of(headers) == REASON_BAD_SUBJECT
