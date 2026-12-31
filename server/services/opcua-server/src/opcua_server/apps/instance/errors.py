"""定义 OPC UA 实例域的业务与运行时异常类型。"""

from lib.errors import AppError


class InstanceNotFound(AppError):
    """实例不存在或调用者无权访问。"""

    code = 42101
    http_status = 404
    is_execution_rejected = True


class InstanceNameTaken(AppError):
    """同名实例已存在。"""

    code = 42102
    http_status = 409


class PortPoolExhausted(AppError):
    """可用端口池已耗尽。"""

    code = 42103
    http_status = 409


class PortUnavailable(AppError):
    """指定端口不在池内或已被占用。"""

    code = 42113
    http_status = 409


class InstanceAlreadyRunning(AppError):
    """实例已在运行中。"""

    code = 42104
    http_status = 409


class InstanceNotRunning(AppError):
    """当前操作要求实例处于运行状态。"""

    code = 42105
    http_status = 409
    is_execution_rejected = True


class NodeNotFound(AppError):
    """目标节点不存在于指定实例。"""

    code = 42106
    http_status = 404
    is_execution_rejected = True


class NodeIdentifierTaken(AppError):
    """节点标识在实例内已被占用。"""

    code = 42107
    http_status = 409


class NodeValueRejected(AppError):
    """写入值与节点数据类型或取值范围不符。"""

    code = 42108
    http_status = 400
    is_execution_rejected = True


class NodeNotWritable(AppError):
    """节点访问级别不允许写入。"""

    code = 42109
    http_status = 409
    is_execution_rejected = True


class InstanceLimitReached(AppError):
    """已达单进程实例数量上限。"""

    code = 42110
    http_status = 409


class CredentialNotFound(AppError):
    """实例凭据不存在。"""

    code = 42111
    http_status = 404


class TrustedCertificateInvalid(AppError):
    """客户端证书无法解析或指纹不匹配。"""

    code = 42112
    http_status = 400


class TrustedCertificateNotFound(AppError):
    """信任证书不存在于指定实例。"""

    code = 42114
    http_status = 404


class CredentialUsernameTaken(AppError):
    """同一实例下已存在同名凭据。"""

    code = 42115
    http_status = 409


class TrustedCertificateDuplicate(AppError):
    """同一证书已在该实例中登记。"""

    code = 42116
    http_status = 409


class InstanceStartFailed(AppError):
    """实例启动失败。"""

    code = 52101
    http_status = 500


class NodeDeleteFailed(AppError):
    """从运行中的地址空间删除节点失败。"""

    code = 52102
    http_status = 500


class ServerCertificateNotFound(AppError):
    """实例尚未签发服务器证书。"""

    code = 42117
    http_status = 404


class ServerCertificateUnavailable(AppError):
    """无法获取与当前实例登记一致的证书。"""

    code = 52103
    http_status = 503
