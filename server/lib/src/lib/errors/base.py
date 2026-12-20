"""定义通用异常基类、字段错误结构与标准错误类型。"""

from dataclasses import dataclass


@dataclass(frozen=True)
class FieldError:
    """表示单个请求字段的校验错误详情。"""

    field: str
    code: str
    message: str


class AppError(Exception):
    """所有业务与基础设施异常的基类。"""

    code: int = 50000
    http_status: int = 500
    is_retryable: bool = False
    is_outcome_unknown: bool = False
    is_execution_rejected: bool = False

    def __init__(
        self,
        message: str,
        *,
        details: tuple[FieldError, ...] = (),
        context: dict[str, object] | None = None,
    ) -> None:
        """初始化异常消息、字段详情与日志上下文。

        Args: message, details, context（仅日志上下文）。
        """
        super().__init__(message)
        self.message = message
        self.details = details
        self.context = context or {}


class ValidationFailed(AppError):
    """表示请求参数校验失败。"""

    code = 40001
    http_status = 400


class RateLimited(AppError):
    """表示请求超出限额。"""

    code = 40002
    http_status = 429


class NotFound(AppError):
    """表示目标资源不存在或不可见。"""

    code = 40003
    http_status = 404


class Conflict(AppError):
    """表示唯一键或版本冲突。"""

    code = 40004
    http_status = 409


class Unauthenticated(AppError):
    """表示请求未认证、凭据无效或已过期。"""

    code = 40100
    http_status = 401


class PermissionDenied(AppError):
    """表示已认证但权限不足。"""

    code = 40106
    http_status = 403


class InfraError(AppError):
    """表示外部依赖发生不可重试错误。"""

    code = 50000
    http_status = 500


class DependencyUnavailable(AppError):
    """表示下游依赖暂时不可用且支持重试。"""

    code = 50001
    http_status = 503
    is_retryable = True
