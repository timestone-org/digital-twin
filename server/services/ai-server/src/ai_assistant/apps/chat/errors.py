"""定义会话域异常类型及其错误码与 HTTP 状态映射。"""

from lib.errors import AppError


class SessionNotFound(AppError):
    """会话不存在或调用者无权访问。"""

    code = 42201
    http_status = 404


class UnknownModelProfile(AppError):
    """请求的模型配置在当前部署中不可用。"""

    code = 42202
    http_status = 400


class ChatContextTooLarge(AppError):
    """当前请求的必要内容超出模型上下文窗口限制。"""

    code = 42203
    http_status = 413


class McpWriteDeadlineExpired(AppError):
    """写操作确认验证超时，调用不可自动重试。"""

    code = 52214
    http_status = 504
