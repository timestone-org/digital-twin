"""提供边缘身份与权限头的编解码及签名验签能力。"""

import base64
import hmac
import json
from collections.abc import Iterable
from dataclasses import dataclass
from hashlib import sha256
from typing import cast
from urllib.parse import quote, unquote

MAX_PERMISSION_HEADER_BYTES = 3072  # 权限请求头字节上限


def encode_permissions(codes: Iterable[str]) -> str:
    """将权限码集合编码为可安全透传的字符串。

    Args: codes。
    """
    payload = json.dumps(
        sorted(set(codes)), ensure_ascii=False, separators=(",", ":")
    )
    raw = base64.urlsafe_b64encode(payload.encode("utf-8"))
    return raw.decode("ascii").rstrip("=")


def decode_permissions(raw: str | None) -> frozenset[str]:
    """将权限头字符串解码为权限码集合。

    Args: raw。
    """
    if not raw:
        return frozenset()
    padded = raw + "=" * (-len(raw) % 4)
    try:
        decoded = base64.urlsafe_b64decode(padded.encode("ascii"))
        parsed: object = json.loads(decoded.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return frozenset()
    if not isinstance(parsed, list):
        return frozenset()
    items = cast(list[object], parsed)
    return frozenset(item for item in items if isinstance(item, str))


def encode_identity(value: str) -> str:
    """将身份文本编码为可安全放入请求头的值。

    Args: value。
    """
    return quote(value, safe="")


def decode_identity(raw: str | None) -> str:
    """将编码后的身份请求头值还原为原始文本。

    Args: raw。
    """
    if not raw:
        return ""
    try:
        return unquote(raw, errors="strict")
    except UnicodeDecodeError:
        return ""


@dataclass(frozen=True)
class SignedContext:
    """表示参与签名与验签的基础身份声明字段。"""

    user_id: str
    role: str  # 编码后的角色值
    permissions_b64: str
    expires_at: int  # 过期时间（Unix 秒）

    def message(self) -> str:
        """生成供签名校验使用的规范化消息文本。"""
        return (
            f"{self.user_id}|{self.role}"
            f"|{self.permissions_b64}|{self.expires_at}"
        )


def sign_context(secret: str, context: SignedContext) -> str:
    """为给定身份声明计算签名值。

    Args: secret, context。
    """
    return hmac.new(
        secret.encode("utf-8"), context.message().encode("utf-8"), sha256
    ).hexdigest()


def sign_named_context(
    secret: str, context: SignedContext, encoded_username: str
) -> str:
    """为包含账号名的身份声明计算签名值。

    Args: secret, context, encoded_username。
    """
    wire = json.dumps(
        [
            "edge-identity/v2",
            context.user_id,
            encoded_username,
            context.role,
            context.permissions_b64,
            context.expires_at,
        ],
        ensure_ascii=True,
        separators=(",", ":"),
    )
    return hmac.new(
        secret.encode("utf-8"), wire.encode("ascii"), sha256
    ).hexdigest()


def verify_context(
    secret: str, context: SignedContext, *, signature: str, now: int
) -> bool:
    """校验基础身份声明的签名有效性及有效期。

    Args: secret, context, signature, now。
    """
    if not secret or not signature.isascii():
        return False
    if context.expires_at <= now:
        return False
    return hmac.compare_digest(sign_context(secret, context), signature)


def verify_named_context(
    secret: str,
    context: SignedContext,
    encoded_username: str,
    signature: str,
) -> bool:
    """校验包含账号名的身份声明签名。

    Args: secret, context, encoded_username, signature。
    """
    if not secret or not encoded_username or not signature.isascii():
        return False
    expected = sign_named_context(secret, context, encoded_username)
    return hmac.compare_digest(expected, signature)
