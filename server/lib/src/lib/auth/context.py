"""定义请求调用者身份载体及其权限判定能力。"""

import uuid
from dataclasses import dataclass, field


@dataclass(frozen=True)
class CallerContext:
    """表示单次请求背后的调用主体及其权限集合。"""

    user_id: uuid.UUID
    username: str
    role: str
    permissions: frozenset[str] = field(default_factory=frozenset[str])
    is_service: bool = False

    def has_all(self, codes: frozenset[str]) -> bool:
        """判断当前主体是否拥有给定权限码的全部。

        Args: codes。
        """
        return codes <= self.permissions

    def has_any(self, codes: frozenset[str]) -> bool:
        """判断当前主体是否拥有给定权限码中的任意一项。

        Args: codes。
        """
        return bool(codes & self.permissions)
