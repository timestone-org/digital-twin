"""模型管理的归档、并发保护与切换错误。"""

from lib.errors import AppError


class ModelingArchived(AppError):
    """资源已归档，无法执行当前操作。"""

    code = 41431
    http_status = 409


class ModelingResourceInUse(AppError):
    """资源仍被引用，无法执行当前操作。"""

    code = 41432
    http_status = 409


class DeploymentRevisionConflict(AppError):
    """部署修订版本冲突。"""

    code = 41433
    http_status = 409


class DeploymentVersionMismatch(AppError):
    """部署关联的模型版本不匹配。"""

    code = 41434
    http_status = 409


class DeploymentSignatureChanged(AppError):
    """部署输入输出签名已发生变化。"""

    code = 41435
    http_status = 409


class DeploymentSwitchNotFound(AppError):
    """部署切换记录不存在。"""

    code = 41436
    http_status = 404


class RunNotDeletable(AppError):
    """当前运行记录不允许删除。"""

    code = 41437
    http_status = 409


class WorkflowDeploymentConflict(AppError):
    """工作流与部署状态冲突。"""

    code = 41438
    http_status = 409


class DeletionImpactChanged(AppError):
    """删除影响范围已发生变化，需重新确认。"""

    code = 41446
    http_status = 409
