"""提供对称加解密能力，用于敏感文本的持久化与还原。"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from lib.logging import get_logger

_logger = get_logger("lib.crypto")

MIN_SECRET_CHARS = 32  # 密钥最小字符长度


class SecretCipher:
    """基于配置密钥提供对称加解密能力的工具类。"""

    def __init__(self, secret: str, *, label: str) -> None:
        """初始化对称加解密器。

        Args: secret, label（用途标识）。
        """
        if len(secret) < MIN_SECRET_CHARS:
            raise ValueError(f"密钥串至少 {MIN_SECRET_CHARS} 个字符")
        digest = hashlib.sha256(secret.encode("utf-8")).digest()
        self._fernet = Fernet(base64.urlsafe_b64encode(digest))
        self._label = label

    def encrypt(self, plaintext: str) -> str:
        """将明文加密为密文字符串。

        Args: plaintext。
        """
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(self, token: str) -> str | None:
        """将密文还原为明文，无法解密时返回 None。

        Args: token。
        """
        try:
            return self._fernet.decrypt(token.encode("ascii")).decode("utf-8")
        except (InvalidToken, ValueError):
            _logger.error(
                "secret_undecryptable",
                "密文解不开（换过密钥或是更早的占位行），按未配置处理",
                label=self._label,
            )
            return None
