"""提供关系型数据库配置源的旧版 PostgreSQL 字段名兼容适配层。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, cast

from pydantic.fields import FieldInfo
from pydantic_settings import BaseSettings, PydanticBaseSettingsSource

LEGACY_POSTGRES_FIELD_MAP: tuple[tuple[str, str], ...] = (  # 旧字段到新字段映射
    ("postgres_host", "db_host"),
    ("postgres_port", "db_port"),
    ("postgres_user", "db_user"),
    ("postgres_password", "db_password"),
    ("postgres_db", "db_name"),
    ("postgres_schema", "db_schema"),
    ("postgres_pool_size", "db_pool_size"),
    ("postgres_pool_overflow", "db_pool_overflow"),
    ("postgres_connect_timeout_s", "db_connect_timeout_s"),
    ("postgres_statement_timeout_ms", "db_statement_timeout_ms"),
    ("postgres_lock_timeout_ms", "db_lock_timeout_ms"),
)


def _lookup_env_value(
    env_vars: Mapping[str, str | None],
    key: str,
    *,
    is_case_sensitive: bool,
    none_marker: str | None,
) -> tuple[bool, object]:
    """按大小写策略在环境变量映射中检索单个键并解析空值标记。

    Args: env_vars, key, is_case_sensitive, none_marker。
    """
    lookup_key = key if is_case_sensitive else key.lower()
    if lookup_key not in env_vars:
        return False, None
    raw = env_vars[lookup_key]
    if none_marker is not None and raw == none_marker:
        return True, None
    return True, raw


class LegacyRelationalInitSource(PydanticBaseSettingsSource):
    """将初始化关键字参数中的旧版 postgres_* 键映射为 db_* 字段。"""

    def __init__(
        self,
        settings_cls: type[BaseSettings],
        inner: PydanticBaseSettingsSource,
    ) -> None:
        """保存底层初始化参数源以备兼容映射。

        Args: settings_cls, inner。
        """
        super().__init__(settings_cls)
        self._inner = inner

    def get_field_value(
        self, field: FieldInfo, field_name: str
    ) -> tuple[Any, str, bool]:
        """按协议返回未直接定位的字段占位结果。

        Args: field, field_name。
        """
        del field
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        """返回已完成旧版关键字参数映射的初始化字典。"""
        values = dict(self._inner())
        for legacy_name, target_name in LEGACY_POSTGRES_FIELD_MAP:
            if legacy_name in values:
                legacy_value = values.pop(legacy_name)
                if target_name not in values:
                    values[target_name] = legacy_value
        return values


class LegacyRelationalEnvSource(PydanticBaseSettingsSource):
    """在缺少新 db_* 变量时回退读取同前缀旧版 postgres_* 变量。"""

    def __init__(
        self,
        settings_cls: type[BaseSettings],
        inner: PydanticBaseSettingsSource,
    ) -> None:
        """保存底层环境变量或 dotenv 源以备回退读取。

        Args: settings_cls, inner。
        """
        super().__init__(settings_cls)
        self._inner = inner

    def get_field_value(
        self, field: FieldInfo, field_name: str
    ) -> tuple[Any, str, bool]:
        """按协议返回未直接定位的字段占位结果。

        Args: field, field_name。
        """
        del field
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        """合并新字段值与缺省时的旧版 POSTGRES_* 回退值。"""
        resolved = dict(self._inner())
        raw_env_vars = getattr(self._inner, "env_vars", None)
        if not isinstance(raw_env_vars, Mapping):
            return resolved
        env_vars = cast("Mapping[str, str | None]", raw_env_vars)
        prefix = str(getattr(self._inner, "env_prefix", "") or "")
        is_case_sensitive = bool(getattr(self._inner, "case_sensitive", False))
        none_marker_raw = getattr(self._inner, "env_parse_none_str", None)
        none_marker = (
            none_marker_raw if isinstance(none_marker_raw, str) else None
        )
        explicit_engine = str(resolved.get("db_engine") or "").strip().lower()
        is_non_pg_with_explicit_host = (
            "db_host" in resolved
            and bool(explicit_engine)
            and explicit_engine != "postgresql"
        )
        for legacy_name, target_name in LEGACY_POSTGRES_FIELD_MAP:
            if target_name in resolved and resolved[target_name] is not None:
                continue
            if target_name == "db_port" and is_non_pg_with_explicit_host:
                continue
            found, value = _lookup_env_value(
                env_vars,
                f"{prefix}{legacy_name}",
                is_case_sensitive=is_case_sensitive,
                none_marker=none_marker,
            )
            if found:
                resolved[target_name] = value
        return resolved
