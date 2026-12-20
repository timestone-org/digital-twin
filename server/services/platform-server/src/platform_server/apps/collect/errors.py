"""定义点位与采集域的业务及基础设施异常。"""

from lib.errors import AppError


class SourceNotFound(AppError):
    """数据源不存在或当前调用者无权访问。"""

    code = 41101
    http_status = 404
    is_execution_rejected = True


class PointNotFound(AppError):
    """点位不存在。"""

    code = 41102
    http_status = 404
    is_execution_rejected = True


class SourceCodeTaken(AppError):
    """数据源编码已被占用。"""

    code = 41103
    http_status = 409


class PointCodeTaken(AppError):
    """同一数据源下已存在同名点位编码。"""

    code = 41104
    http_status = 409


class PointInUse(AppError):
    """点位仍被业务绑定，无法直接删除。"""

    code = 41105
    http_status = 409


class SourceNotEmpty(AppError):
    """数据源下仍存在点位，无法直接删除。"""

    code = 41106
    http_status = 409


class SourceOffline(AppError):
    """数据源当前处于离线状态，无法执行命令。"""

    code = 41107
    http_status = 409
    is_execution_rejected = True


class SourceInvalid(AppError):
    """数据源配置不合法。"""

    code = 41110
    http_status = 400


class PointInvalid(AppError):
    """点位配置不合法。"""

    code = 41111
    http_status = 400


class BrowseUnsupported(AppError):
    """当前协议不支持地址空间浏览。"""

    code = 41112
    http_status = 400


class WriteUnsupported(AppError):
    """当前协议或连接不允许下发写值。"""

    code = 41113
    http_status = 400
    is_execution_rejected = True


class IdempotencyKeyRequired(AppError):
    """下发写值请求缺少必填的幂等键。"""

    code = 41114
    http_status = 400


class HistoryQueryInvalid(AppError):
    """历史查询参数不合法。"""

    code = 41115
    http_status = 400


class BrowseContinuationInvalid(AppError):
    """浏览续页标记无效或已失效。"""

    code = 41116
    http_status = 409


class BrowsePageTooLarge(AppError):
    """地址空间浏览回包超过允许的分页上限。"""

    code = 41117
    http_status = 400


class ClientCertificateConflict(AppError):
    """采集器客户端证书与当前操作要求冲突。"""

    code = 41118
    http_status = 409
    is_execution_rejected = True


class PointEmbeddingNotConfigured(AppError):
    """未配置嵌入模型，无法生成点位向量。"""

    code = 41119
    http_status = 409
    is_execution_rejected = True


class CollectorUnreachable(AppError):
    """采集侧未响应或不可达。"""

    code = 51101
    http_status = 503


class ClientCertificateUnconfirmed(CollectorUnreachable):
    """客户端证书签发结果未获确认。"""

    is_outcome_unknown = True


class CollectorWriteUnconfirmed(CollectorUnreachable):
    """采集侧未确认写值执行结果。"""

    is_outcome_unknown = True


class CommandFailed(AppError):
    """采集侧执行命令失败。"""

    code = 51102
    http_status = 502


class CollectorWriteRejected(CommandFailed):
    """采集侧拒绝了本次写值请求。"""

    is_execution_rejected = True


class HistoryUnavailable(AppError):
    """历史归档服务暂时不可用。"""

    code = 51103
    http_status = 503
    is_retryable = True


class PointSearchTimedOut(AppError):
    """点位查询超时。"""

    code = 51104
    http_status = 503
    is_retryable = True
