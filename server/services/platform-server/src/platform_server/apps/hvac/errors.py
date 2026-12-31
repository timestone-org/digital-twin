"""空调与空间域的业务异常定义（错误码领域号 16）。"""

from lib.errors import AppError


class WorkshopNotFound(AppError):
    """车间不存在或调用者无权访问。"""

    code = 41601
    http_status = 404


class RoomNotFound(AppError):
    """房间不存在。"""

    code = 41602
    http_status = 404


class AcUnitNotFound(AppError):
    """空调不存在。"""

    code = 41603
    http_status = 404


class WorkshopNameTaken(AppError):
    """车间名称已被占用。"""

    code = 41604
    http_status = 409


class RoomNameTaken(AppError):
    """同一车间内已有同名房间。"""

    code = 41605
    http_status = 409


class AcUnitSerialTaken(AppError):
    """空调序号已被占用。"""

    code = 41606
    http_status = 409


class WorkshopNotEmpty(AppError):
    """车间下仍有关联房间，无法删除。"""

    code = 41607
    http_status = 409


class RoomNotEmpty(AppError):
    """房间下仍有关联空调，无法删除。"""

    code = 41608
    http_status = 409


class DatasetNotFound(AppError):
    """数据集不存在。"""

    code = 41609
    http_status = 404


class BindingNotFound(AppError):
    """空调未绑定目标数据集。"""

    code = 41610
    http_status = 404


class SourceObjectInvalid(AppError):
    """数据源对象名不合法，或在外部库中不存在。"""

    code = 41611
    http_status = 422


class SourceObjectShapeMismatch(AppError):
    """数据源对象的列形状与数据集不符。"""

    code = 41612
    http_status = 422


class TimeRangeInvalid(AppError):
    """查询区间不合法：缺时区、倒置，或超出跨度上限。"""

    code = 41613
    http_status = 422


class MetricUnknown(AppError):
    """指标不在目录内，或该指标不支持配置达标范围。"""

    code = 41614
    http_status = 422


class CursorInvalid(AppError):
    """游标不可解析。"""

    code = 41615
    http_status = 422


class StartupRebuildInProgress(AppError):
    """房间已有正在执行的抽取任务。"""

    code = 41616
    http_status = 409


class StartupSourceUnbound(AppError):
    """房间缺少可用的原始数据。"""

    code = 41617
    http_status = 409


class ModelNotFound(AppError):
    """模型不存在。"""

    code = 41618
    http_status = 404
    is_execution_rejected = True


class ModelNameTaken(AppError):
    """同一房间内已有同名模型。"""

    code = 41619
    http_status = 409


class ModelConfigInvalid(AppError):
    """模型配置不合法：组合越出房间机组，或组合为空/重复。"""

    code = 41620
    http_status = 422


class ModelBatchMissing(AppError):
    """房间尚无可用于训练的当前批次数据。"""

    code = 41621
    http_status = 409


class ModelNotReady(AppError):
    """模型尚无可用训练工件。"""

    code = 41622
    http_status = 409


class ModelTrainingInProgress(AppError):
    """模型已排队或正在训练。"""

    code = 41623
    http_status = 409


class ModelArtifactUnusable(AppError):
    """模型工件已损坏或版本不符，需要重新训练。"""

    code = 41624
    http_status = 409


class PublicationNotFound(AppError):
    """模型尚未配置预测下发。"""

    code = 41625
    http_status = 404
    is_execution_rejected = True


class PublicationBindingInvalid(AppError):
    """预测下发的点位绑定配置不合法。"""

    code = 41626
    http_status = 422
    is_execution_rejected = True


class PublicationNodeTaken(AppError):
    """目标点位已被其他模型绑定。"""

    code = 41627
    http_status = 409


class TrainingScheduleChanged(AppError):
    """训练计划已由其他请求修改。"""

    code = 41628
    http_status = 409


class StartupPredictionBackfillInProgress(AppError):
    """该房间已有历史预测补全任务正在排队或执行。"""

    code = 41629
    http_status = 409


class ShutdownRebuildInProgress(AppError):
    """这个房间已经有一次关机事件抽取在跑。重复触发只会白算一遍。"""

    code = 41630
    http_status = 409


class ShutdownPredictionBackfillInProgress(AppError):
    """该房间已有历史关机预测补全任务正在排队或执行。"""

    code = 41631
    http_status = 409


class SourceUnavailable(AppError):
    """外部数据源暂不可用。"""

    code = 51601
    http_status = 503
    is_retryable = True


class OpcuaUnavailable(AppError):
    """点位服务暂不可达，无法完成校验或下发。"""

    code = 51602
    http_status = 503
    is_retryable = True
