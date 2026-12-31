"""提供令牌签发与多密钥校验能力。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt

from lib.utils.timeutils import utcnow

ALGORITHM = "HS256"  # 令牌签名算法


class TokenError(Exception):
    """表示令牌无效、过期、类型不符或缺少必要字段。"""


@dataclass(frozen=True)
class TokenClaims:
    """表示校验后提取的令牌声明载荷。"""

    subject: str
    token_id: str
    token_type: str
    issued_at: datetime
    expires_at: datetime
    extra: Mapping[str, Any]


@dataclass(frozen=True)
class JwtCodec:
    """提供基于注入发行方与密钥集的令牌编解码器。"""

    signing_key: str
    verification_keys: tuple[str, ...]
    issuer: str

    def issue(
        self,
        *,
        subject: str,
        token_type: str,
        ttl_s: int,
        extra: Mapping[str, Any] | None = None,
        now: datetime | None = None,
    ) -> tuple[str, TokenClaims]:
        """签发新令牌并返回令牌字符串及其声明载荷。

        Args: subject, token_type, ttl_s, extra, now（测试注入时钟）。
        """
        issued_at = now or utcnow()
        expires_at = issued_at + timedelta(seconds=ttl_s)
        token_id = str(uuid.uuid4())
        payload: dict[str, Any] = {
            **(dict(extra) if extra else {}),
            "sub": subject,
            "jti": token_id,
            "typ": token_type,
            "iss": self.issuer,
            "iat": int(issued_at.timestamp()),
            "exp": int(expires_at.timestamp()),
        }
        encoded: str = jwt.encode(  # pyright: ignore[reportUnknownMemberType]
            payload, self.signing_key, algorithm=ALGORITHM
        )
        return encoded, TokenClaims(
            subject=subject,
            token_id=token_id,
            token_type=token_type,
            issued_at=issued_at,
            expires_at=expires_at,
            extra=dict(extra) if extra else {},
        )

    def decode(self, token: str, *, expected_type: str) -> TokenClaims:
        """校验令牌并按预期类型返回声明载荷。

        Args: token, expected_type。
        """
        payload = self._decode_with_any_key(token)
        if payload.get("typ") != expected_type:
            raise TokenError("令牌类型不符")
        return _to_claims(payload)

    def _decode_with_any_key(self, token: str) -> dict[str, Any]:
        """使用可用校验密钥解析令牌载荷。

        Args: token。
        """
        last_error: Exception | None = None
        keys = self._keys()
        if not keys:
            raise TokenError("没有可用的校验密钥")
        for key in keys:
            try:
                decoded: dict[str, Any] = (
                    jwt.decode(  # pyright: ignore[reportUnknownMemberType]
                        token,
                        key,
                        algorithms=[ALGORITHM],
                        issuer=self.issuer,
                        options={"require": ["exp", "iat", "sub", "jti"]},
                    )
                )
                return decoded
            except jwt.InvalidTokenError as error:
                last_error = error
        raise TokenError("令牌无效或已过期") from last_error

    def _keys(self) -> Sequence[str]:
        """返回用于验签的有序非空密钥序列。"""
        ordered = [self.signing_key] if self.signing_key else []
        ordered.extend(
            key
            for key in self.verification_keys
            if key and key != self.signing_key
        )
        return ordered


def _to_claims(payload: dict[str, Any]) -> TokenClaims:
    """将令牌载荷字典转换为声明对象。

    Args: payload。
    """
    reserved = {"sub", "jti", "typ", "iss", "iat", "exp"}
    return TokenClaims(
        subject=str(payload["sub"]),
        token_id=str(payload["jti"]),
        token_type=str(payload.get("typ", "")),
        issued_at=datetime.fromtimestamp(int(payload["iat"]), tz=UTC),
        expires_at=datetime.fromtimestamp(int(payload["exp"]), tz=UTC),
        extra={
            key: value for key, value in payload.items() if key not in reserved
        },
    )
