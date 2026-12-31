"""导出通用异常基类与标准错误类型。

规范见 docs/agents/runtime-resilience.md §1–§2。
"""

from lib.errors.base import (
    AppError,
    Conflict,
    DependencyUnavailable,
    FieldError,
    InfraError,
    NotFound,
    PermissionDenied,
    RateLimited,
    Unauthenticated,
    ValidationFailed,
)

__all__ = [
    "AppError",
    "Conflict",
    "DependencyUnavailable",
    "FieldError",
    "InfraError",
    "NotFound",
    "PermissionDenied",
    "RateLimited",
    "Unauthenticated",
    "ValidationFailed",
]
