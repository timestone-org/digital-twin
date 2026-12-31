"""通道域业务异常定义（错误码领域号 20）。"""

from lib.errors import AppError


class TopicNotDeclared(AppError):
    """表示目标主题未登记。"""

    code = 42001
    http_status = 404


class TopicAlreadyDeclared(AppError):
    """表示主题已存在且声明的权限码与本次冲突。"""

    code = 42002
    http_status = 409


class UnknownPermissionCode(AppError):
    """表示声明的权限码不在认证服务权限码目录中。"""

    code = 42003
    http_status = 400


class CodeCatalogUnavailable(AppError):
    """表示权限码目录服务不可用，无法校验声明的权限码。"""

    code = 52001
    http_status = 503


class UserCodesUnavailable(AppError):
    """表示权限码查询服务不可用，无法获取用户权限码。"""

    code = 52002
    http_status = 503


class PayloadTooLarge(AppError):
    """表示单条推送消息的条目数量超过上限。"""

    code = 42004
    http_status = 413


class SubscriptionDenied(AppError):
    """表示调用者缺少订阅目标主题所需的权限码。"""

    code = 42005
    http_status = 403
