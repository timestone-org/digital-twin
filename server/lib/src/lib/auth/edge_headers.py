"""核验边缘签名请求头并还原调用者身份结论。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime

from lib.auth.context import CallerContext
from lib.auth.header_codec import (
    SignedContext,
    decode_identity,
    decode_permissions,
    verify_context,
    verify_named_context,
)

HEADER_USER_ID = "X-Auth-User-Id"  # 调用者主体标识头
HEADER_USERNAME = "X-Auth-Username"  # 调用者账号名头
HEADER_ROLE = "X-Auth-Role"  # 调用者角色头
HEADER_PERMISSIONS = "X-Auth-Permissions"  # 调用者权限集头
HEADER_TRUNCATED = "X-Auth-Permissions-Truncated"  # 权限集截断标记头
HEADER_EXPIRES = "X-Auth-Exp"  # 签名过期时间头
HEADER_SIGNATURE = "X-Auth-Sig"  # 基础身份签名头
HEADER_NAMED_SIGNATURE = "X-Auth-Sig-V2"  # 带账号名身份签名头

IDENTITY_HEADERS = (  # 全部身份透传请求头
    HEADER_USER_ID,
    HEADER_USERNAME,
    HEADER_ROLE,
    HEADER_PERMISSIONS,
    HEADER_TRUNCATED,
    HEADER_EXPIRES,
    HEADER_SIGNATURE,
    HEADER_NAMED_SIGNATURE,
)

REASON_TRUNCATED = "permissions_truncated"  # 权限集已截断
REASON_MISSING = "missing_headers"  # 缺少必要签名头
REASON_BAD_EXPIRY = "expiry_not_an_integer"  # 过期时间格式无效
REASON_BAD_SIGNATURE = "signature_mismatch"  # 签名校验不通过
REASON_BAD_SUBJECT = "subject_not_a_uuid"  # 主体标识格式无效


@dataclass(frozen=True)
class IdentityOutcome:
    """表示一次身份核验的结果及失败原因。"""

    caller: CallerContext | None
    reason: str


def decode_caller(
    headers: Mapping[str, str], *, signing_secret: str, now: datetime
) -> IdentityOutcome:
    """核验签名请求头并解析调用者身份结果。

    Args: headers（大小写不敏感的请求头映射）, signing_secret, now。
    """
    if headers.get(HEADER_TRUNCATED):
        return IdentityOutcome(None, REASON_TRUNCATED)
    expires_at = _as_int(headers.get(HEADER_EXPIRES))
    user_id = headers.get(HEADER_USER_ID)
    if not user_id or not headers.get(HEADER_SIGNATURE):
        return IdentityOutcome(None, REASON_MISSING)
    if expires_at is None:
        return IdentityOutcome(None, REASON_BAD_EXPIRY)
    signed = _signed_context(headers, user_id, expires_at)
    if not verify_context(
        signing_secret,
        signed,
        signature=headers.get(HEADER_SIGNATURE, ""),
        now=int(now.timestamp()),
    ):
        return IdentityOutcome(None, REASON_BAD_SIGNATURE)
    return _verified_caller(headers, signed, signing_secret)


def _verified_caller(
    headers: Mapping[str, str], signed: SignedContext, secret: str
) -> IdentityOutcome:
    """根据已验签声明构建调用者身份结果。

    Args: headers, signed, secret。
    """
    subject = _as_uuid(signed.user_id)
    if subject is None:
        return IdentityOutcome(None, REASON_BAD_SUBJECT)
    username = _account_name(headers, signed, secret, subject)
    if username is None:
        return IdentityOutcome(None, REASON_BAD_SIGNATURE)
    return IdentityOutcome(
        CallerContext(
            user_id=subject,
            username=username,
            role=decode_identity(signed.role),
            permissions=decode_permissions(signed.permissions_b64),
        ),
        "",
    )


def _signed_context(
    headers: Mapping[str, str], user_id: str, expires_at: int
) -> SignedContext:
    """从请求头提取待验签的基础身份字段。

    Args: headers, user_id, expires_at。
    """
    return SignedContext(
        user_id=user_id,
        role=headers.get(HEADER_ROLE, ""),
        permissions_b64=headers.get(HEADER_PERMISSIONS, ""),
        expires_at=expires_at,
    )


def _account_name(
    headers: Mapping[str, str],
    signed: SignedContext,
    secret: str,
    subject: uuid.UUID,
) -> str | None:
    """解析并核验调用者账号名，缺省时返回主体标识。

    Args: headers, signed, secret, subject。
    """
    signature = headers.get(HEADER_NAMED_SIGNATURE)
    if signature is None:
        return str(subject)
    encoded = headers.get(HEADER_USERNAME, "")
    if not verify_named_context(secret, signed, encoded, signature):
        return None
    return decode_identity(encoded) or None


def _as_int(raw: str | None) -> int | None:
    """将可选文本解析为整数，失败时返回空。

    Args: raw。
    """
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def _as_uuid(raw: str) -> uuid.UUID | None:
    """将文本解析为 UUID，失败时返回空。

    Args: raw。
    """
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None
