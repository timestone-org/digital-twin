"""提供逻辑模式名到多数据库物理命名空间的映射解析能力。"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

NamespaceMode = Literal["multi_schema", "multi_database", "single_schema"]

_IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}$")
_PREFIX_PATTERN = re.compile(r"^[A-Za-z0-9_]{0,32}$")
_MAX_IDENTIFIER_LENGTH = 63  # 跨引擎安全标识符最大长度


def validate_namespace_identifier(name: str) -> str:
    """校验命名空间标识符符合跨数据库安全命名规则。

    Args: name。
    """
    if not _IDENTIFIER_PATTERN.fullmatch(name):
        raise ValueError(f"非法数据库命名空间标识：{name!r}")
    return name


@dataclass(frozen=True)
class NamespaceConfig:
    """描述逻辑模式到物理模式或物理库的映射规则。"""

    mode: NamespaceMode = "multi_schema"
    prefix: str = ""
    target_namespace: str | None = None

    def __post_init__(self) -> None:
        """校验命名空间前缀与目标名称合法性。"""
        if not _PREFIX_PATTERN.fullmatch(self.prefix):
            raise ValueError(f"非法命名空间前缀：{self.prefix!r}")
        if self.mode == "single_schema":
            if not self.target_namespace:
                raise ValueError("single_schema 模式必须指定 target_namespace")
            validate_namespace_identifier(self.target_namespace)
        elif self.target_namespace is not None:
            validate_namespace_identifier(self.target_namespace)

    def resolve(self, logical_schema: str) -> str:
        """将单个逻辑模式名解析为目标物理命名空间名。

        Args: logical_schema。
        """
        validate_namespace_identifier(logical_schema)
        if self.mode == "single_schema" and self.target_namespace is not None:
            return self.target_namespace
        physical = f"{self.prefix}{logical_schema}"
        if len(physical) > _MAX_IDENTIFIER_LENGTH:
            raise ValueError(
                f"解析后的命名空间长度超过 {_MAX_IDENTIFIER_LENGTH}：{physical}"
            )
        return validate_namespace_identifier(physical)

    def translate_map(self, logical_schemas: Iterable[str]) -> dict[str, str]:
        """为给定逻辑模式集合构建 SQLAlchemy 模式转译映射表。

        Args: logical_schemas。
        """
        mapping: dict[str, str] = {}
        for logical in logical_schemas:
            physical = self.resolve(logical)
            if physical != logical:
                mapping[logical] = physical
        return mapping
