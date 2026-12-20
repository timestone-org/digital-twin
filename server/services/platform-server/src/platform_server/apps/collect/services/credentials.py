"""提供数据源连接口令的对称加解密能力。"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from lib.logging import get_logger

_logger = get_logger("platform.collect.credentials")


class CredentialCipher:
    """数据源口令加解密器。"""

    def __init__(self, secret: str) -> None:
        """根据配置密钥初始化口令加解密器。Args: secret。"""
        digest = hashlib.sha256(secret.encode("utf-8")).digest()
        self._fernet = Fernet(base64.urlsafe_b64encode(digest))

    def encrypt(self, plaintext: str) -> str:
        """加密口令明文。Args: plaintext。"""
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(self, token: str) -> str | None:
        """解密口令密文；无法解密时返回 None。Args: token。"""
        try:
            return self._fernet.decrypt(token.encode("ascii")).decode("utf-8")
        except (InvalidToken, ValueError):
            _logger.error(
                "collect_credential_undecryptable",
                "凭据密文解不开（换过密钥或是一期占位行），按未配置下发",
            )
            return None
