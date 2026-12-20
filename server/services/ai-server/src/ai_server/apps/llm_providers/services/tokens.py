"""订阅账号令牌包的表示及加密序列化转换。"""

import datetime as dt
import json
from dataclasses import dataclass
from typing import Any, Self, cast

from lib.crypto import SecretCipher

CLAIMS_NAMESPACE = "https://api.openai.com/auth"  # 身份令牌声明命名空间


@dataclass(frozen=True)
class TokenBundle:
    """订阅账号登录获得的令牌包。"""

    access_token: str
    refresh_token: str
    expires_at: dt.datetime
    id_token: str | None = None
    account_id: str | None = None
    plan_type: str | None = None

    def is_stale(self, *, skew_s: int) -> bool:
        """判断令牌是否已过期或临期。Args: skew_s。"""
        now = dt.datetime.now(dt.UTC)
        return now >= self.expires_at - dt.timedelta(seconds=skew_s)

    def preserving_identity(self, previous: "TokenBundle") -> "TokenBundle":
        """在缺少新身份令牌时保留原有身份声明。Args: previous。"""
        if self.id_token is not None:
            return self
        return TokenBundle(
            access_token=self.access_token,
            refresh_token=self.refresh_token,
            expires_at=self.expires_at,
            id_token=previous.id_token,
            account_id=self.account_id or previous.account_id,
            plan_type=self.plan_type or previous.plan_type,
        )

    def to_cipher_text(self, cipher: SecretCipher) -> str:
        """将令牌包加密为密文字符串。Args: cipher。"""
        body = {
            "access_token": self.access_token,
            "refresh_token": self.refresh_token,
            "expires_at": self.expires_at.isoformat(),
            "id_token": self.id_token,
            "account_id": self.account_id,
            "plan_type": self.plan_type,
        }
        return cipher.encrypt(json.dumps(body, ensure_ascii=False))

    @classmethod
    def from_cipher_text(
        cls, token_enc: str, cipher: SecretCipher
    ) -> Self | None:
        """将密文解密还原为令牌包，失败时返回 None。Args: token_enc, cipher。"""
        plain = cipher.decrypt(token_enc)
        if plain is None:
            return None
        try:
            body: Any = json.loads(plain)
        except ValueError:
            return None
        return cls._from_body(body)

    @classmethod
    def _from_body(cls, body: object) -> Self | None:
        """从反序列化字典构建令牌包。Args: body。"""
        if not isinstance(body, dict):
            return None
        fields = cast("dict[str, Any]", body)
        access = fields.get("access_token")
        refresh = fields.get("refresh_token")
        expires = fields.get("expires_at")
        if not (
            isinstance(access, str)
            and isinstance(refresh, str)
            and isinstance(expires, str)
        ):
            return None
        return cls(
            access_token=access,
            refresh_token=refresh,
            expires_at=dt.datetime.fromisoformat(expires),
            id_token=_text_or_none(fields.get("id_token")),
            account_id=_text_or_none(fields.get("account_id")),
            plan_type=_text_or_none(fields.get("plan_type")),
        )


def _text_or_none(given: object) -> str | None:
    """规范化非空字符串，否则返回 None。Args: given。"""
    return given if isinstance(given, str) and given else None
