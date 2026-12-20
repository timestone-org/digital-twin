"""定义对话域的业务异常及对应错误码与状态码。"""

from lib.errors import AppError


class ChatSessionNotFound(AppError):
    """会话不存在或调用者无权访问。"""

    code = 42320
    http_status = 404


class ChatUnavailable(AppError):
    """当前部署未配置对话能力。"""

    code = 42321
    http_status = 409


class ChatScopeBaseUnknown(AppError):
    """请求指定的知识库范围中存在未知知识库。"""

    code = 42322
    http_status = 400


class ChatSessionVersionConflict(AppError):
    """会话行版本过期，存在并发修改冲突。"""

    code = 42323
    http_status = 409


class ChatContextTooLarge(AppError):
    """不可裁剪的当前问题或工具批次超过模型窗口上限。"""

    code = 42324
    http_status = 413


class ChatTurnFailed(AppError):
    """回合执行发生未预期异常且未完成。"""

    code = 52325
    http_status = 500


class ChatToolResultMismatch(AppError):
    """工具回执与当前待续调用不匹配。"""

    code = 42326
    http_status = 409
