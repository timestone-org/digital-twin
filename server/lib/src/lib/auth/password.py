"""提供口令散列、校验与参数升级检测能力。"""

from argon2 import PasswordHasher as Argon2Hasher
from argon2.exceptions import (
    InvalidHashError,
    VerificationError,
    VerifyMismatchError,
)


class PasswordHasher:
    """提供固定参数的口令散列与校验器。"""

    def __init__(
        self,
        *,
        time_cost: int = 3,
        memory_cost_kib: int = 65536,
        parallelism: int = 4,
    ) -> None:
        """初始化口令散列器的计算参数。

        Args: time_cost, memory_cost_kib, parallelism。
        """
        self._hasher = Argon2Hasher(
            time_cost=time_cost,
            memory_cost=memory_cost_kib,
            parallelism=parallelism,
        )

    def hash(self, raw: str) -> str:
        """计算明文口令的散列值。

        Args: raw。
        """
        return self._hasher.hash(raw)

    def verify(self, raw: str, hashed: str) -> bool:
        """校验明文口令与散列值是否匹配。

        Args: raw, hashed。
        """
        try:
            return self._hasher.verify(hashed, raw)
        except (
            VerifyMismatchError,
            VerificationError,
            InvalidHashError,
        ):
            return False

    def needs_rehash(self, hashed: str) -> bool:
        """判断已有散列值是否需要按当前参数重新计算。

        Args: hashed。
        """
        try:
            return self._hasher.check_needs_rehash(hashed)
        except InvalidHashError:
            return True
