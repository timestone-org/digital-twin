"""建模领域的异常定义。"""

from lib.errors import AppError


class PipelineNotFound(AppError):
    """流水线不存在或调用者无权访问。"""

    code = 41401
    http_status = 404


class PipelineCodeTaken(AppError):
    """流水线编码已被占用。"""

    code = 41402
    http_status = 409


class GraphInvalid(AppError):
    """工作流图定义不合法。"""

    code = 41403
    http_status = 400


class PipelineHasVersions(AppError):
    """流水线下仍存在模型版本，无法删除。"""

    code = 41404
    http_status = 409


class RunNotFound(AppError):
    """运行记录不存在。"""

    code = 41405
    http_status = 404


class RunAlreadyActive(AppError):
    """流水线已有正在进行中的运行。"""

    code = 41406
    http_status = 409


class RunNotCancellable(AppError):
    """终态运行无法取消。"""

    code = 41407
    http_status = 409


class NodeRunNotFound(AppError):
    """运行中不存在指定节点的记录。"""

    code = 41408
    http_status = 404


class ModelVersionNotFound(AppError):
    """模型版本不存在。"""

    code = 41409
    http_status = 404


class RunNotPublishable(AppError):
    """仅成功且产出模型的运行可发布为版本。"""

    code = 41410
    http_status = 409


class RunAlreadyPublished(AppError):
    """单次运行仅能发布一个版本。"""

    code = 41411
    http_status = 409


class ModelVersionUnservable(AppError):
    """模型版本不可上线或无法绑定。"""

    code = 41412
    http_status = 409


class ModelVersionInUse(AppError):
    """模型版本仍被绑定引用，无法退役。"""

    code = 41413
    http_status = 409


class BindingNotFound(AppError):
    """绑定不存在。"""

    code = 41414
    http_status = 404


class BindingCodeTaken(AppError):
    """公式条目已绑定模型版本。"""

    code = 41415
    http_status = 409


class BindingParamsMismatch(AppError):
    """公式形参与模型特征列不匹配。"""

    code = 41416
    http_status = 409


class DeploymentNotFound(AppError):
    """部署不存在。"""

    code = 41417
    http_status = 404


class DeploymentCodeTaken(AppError):
    """对外部署标识已被占用。"""

    code = 41418
    http_status = 409


class DeploymentDisabled(AppError):
    """部署已停用。"""

    code = 41419
    http_status = 403


class DeploymentUnservable(AppError):
    """部署绑定的版本不可服务。"""

    code = 41420
    http_status = 410


class ApiKeyNotFound(AppError):
    """密钥不存在。"""

    code = 41422
    http_status = 404


class PredictRequestInvalid(AppError):
    """对外预测请求格式或取值不合法。"""

    code = 41423
    http_status = 400


class BindingEntryChanged(AppError):
    """新版本入口契约变化，需确认后替换绑定。"""

    code = 41424
    http_status = 409


class FrameExportMissing(AppError):
    """运行结果端口的导出数据不存在或已过期。"""

    code = 41425
    http_status = 404


class TemplateNotFound(AppError):
    """建模模板不存在。"""

    code = 41426
    http_status = 404


class TemplateUnavailable(AppError):
    """模板已停用或不可用于实例发布。"""

    code = 41427
    http_status = 409


class InstanceNotFound(AppError):
    """模型实例不存在。"""

    code = 41428
    http_status = 404


class InstanceRevisionConflict(AppError):
    """实例参数修订冲突或存在在途训练。"""

    code = 41429
    http_status = 409


class DeploymentKeysRetired(AppError):
    """模型部署不再签发独立密钥。"""

    code = 41430
    http_status = 410


class ModelFolderNotFound(AppError):
    """模型文件夹不存在。"""

    code = 41464
    http_status = 404


class ModelFolderNameTaken(AppError):
    """模型文件夹名称已被占用。"""

    code = 41465
    http_status = 409


class PipelineFolderNotFound(AppError):
    """工作流文件夹不存在。"""

    code = 41466
    http_status = 404


class PipelineFolderNameTaken(AppError):
    """当前父文件夹下已存在同名文件夹。"""

    code = 41467
    http_status = 409


class PipelineFolderNotEmpty(AppError):
    """文件夹非空，无法删除。"""

    code = 41468
    http_status = 409


class GraphRevisionConflict(AppError):
    """图修订版本冲突，无法覆盖当前图。"""

    code = 41469
    http_status = 409


class TemplateInUse(AppError):
    """工作流模板仍被模型实例引用。"""

    code = 41470
    http_status = 409
