"""定义认证与授权域的业务异常及错误码。"""

from lib.errors import AppError


class InvalidCredentials(AppError):
    """用户名或密码错误。"""

    code = 40101
    http_status = 401


class TokenInvalid(AppError):
    """令牌缺失、签名不符、已过期或类型不符。"""

    code = 40102
    http_status = 401


class RefreshTokenRejected(AppError):
    """刷新令牌已被轮换或已登出。"""

    code = 40103
    http_status = 401


class AccountDisabled(AppError):
    """账号已停用。"""

    code = 40104
    http_status = 401


class ServiceKeyInvalid(AppError):
    """服务级密钥缺失、未配置或不符。"""

    code = 40105
    http_status = 401


class PermissionRequired(AppError):
    """已认证但缺少所需权限。"""

    code = 40106
    http_status = 403


class GrantExceedsOperator(AppError):
    """待授予权限超出操作者自身权限范围。"""

    code = 40107
    http_status = 403


class TargetHigherPrivileged(AppError):
    """目标账号的权限高于操作者。"""

    code = 40108
    http_status = 403


class SelfLockout(AppError):
    """操作会导致操作者失去管理能力或删除最后一个全权账号。"""

    code = 40109
    http_status = 400


class BuiltinImmutable(AppError):
    """内置角色或权限码不可修改或删除。"""

    code = 40110
    http_status = 400


class TooManyLoginAttempts(AppError):
    """登录失败次数过多。"""

    code = 40111
    http_status = 429


class SignupDisabled(AppError):
    """未开放自助注册。"""

    code = 40112
    http_status = 403


class CurrentPasswordIncorrect(AppError):
    """修改密码时提供的当前密码错误。"""

    code = 40113
    http_status = 400
