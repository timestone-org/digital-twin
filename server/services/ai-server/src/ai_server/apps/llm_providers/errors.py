"""模型供应商领域的异常定义。

错误消息面向最终用户，不包含端点地址、密钥与上游原文。
"""

from lib.errors import AppError


class LlmProviderNotFound(AppError):
    """指定的供应商不存在。"""

    code = 42401
    http_status = 404


class LlmProviderNameTaken(AppError):
    """供应商名称已被占用。"""

    code = 42402
    http_status = 409


class LlmProviderInUse(AppError):
    """供应商仍被用途引用，无法删除。"""

    code = 42403
    http_status = 409


class LlmPurposeUnknown(AppError):
    """指定的用途未登记。"""

    code = 42404
    http_status = 404


class LlmModelUnknown(AppError):
    """指定供应商上不存在该模型，或其种类不匹配当前用途。"""

    code = 42405
    http_status = 400


class LlmProviderShapeRejected(AppError):
    """配置字段与供应商接入形态不匹配。"""

    code = 42406
    http_status = 400


class LlmPurposeMismatch(AppError):
    """供应商接入形态不支持该用途。"""

    code = 42407
    http_status = 400


class LlmCredentialNotFound(AppError):
    """供应商尚未完成登录。"""

    code = 42408
    http_status = 404


class LlmLoginRejected(AppError):
    """上游拒绝了本次登录授权。"""

    code = 42409
    http_status = 400


class LlmLoginSessionExpired(AppError):
    """设备码登录会话已过期或不存在。"""

    code = 42410
    http_status = 404


class LlmCredentialStale(AppError):
    """登录凭据已失效且无法续期，需重新登录。"""

    code = 42411
    http_status = 409


class LlmProviderNotLoginBased(AppError):
    """该接入形态不使用登录认证方式。"""

    code = 42412
    http_status = 400


class LlmProvidersDisabled(AppError):
    """当前部署未启用模型供应商目录。"""

    code = 52401
    http_status = 503


class LlmLoginUpstreamUnavailable(AppError):
    """登录服务暂不可用。"""

    code = 52402
    http_status = 503
