"""空调与空间域的异常（错误码领域号 16）。

每个异常自带错误码与 HTTP 状态，处理器不做 `isinstance` 长链分派。
message 面向最终用户，不含表名、SQL、内网地址等内部信息。
认证与授权不在本域自开码，直接用 `lib.errors` 的 40100 / 40106。
"""

from lib.errors import AppError


class WorkshopNotFound(AppError):
    """车间不存在，或存在但调用者无权看见。"""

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
    """车间名已被占用。车间名全场唯一。"""

    code = 41604
    http_status = 409


class RoomNameTaken(AppError):
    """同一车间内已有同名房间。"""

    code = 41605
    http_status = 409


class AcUnitSerialTaken(AppError):
    """空调序号已被占用。序号是全场唯一的设备编号。"""

    code = 41606
    http_status = 409


class WorkshopNotEmpty(AppError):
    """车间下还有房间。删车间前先清空它。"""

    code = 41607
    http_status = 409


class RoomNotEmpty(AppError):
    """房间里还有空调。删房间前先把空调改派到别的房间。"""

    code = 41608
    http_status = 409


class DatasetNotFound(AppError):
    """数据集不存在。目录见 apps/hvac/datasets.py。"""

    code = 41609
    http_status = 404


class BindingNotFound(AppError):
    """这台空调还没有绑定该数据集，无从取数。"""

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
    """游标不可解析。它是不透明串，只能从上一页响应里原样带回。"""

    code = 41615
    http_status = 422


class StartupRebuildInProgress(AppError):
    """这个房间已经有一次抽取在跑。重复触发只会白算一遍。"""

    code = 41616
    http_status = 409


class StartupSourceUnbound(AppError):
    """房间里没有可用的原始数据（没绑数据源，或绑了但一行都没有）。"""

    code = 41617
    http_status = 409


class ModelNotFound(AppError):
    """模型不存在。"""

    code = 41618
    http_status = 404


class ModelNameTaken(AppError):
    """同一房间内已有同名模型。"""

    code = 41619
    http_status = 409


class ModelConfigInvalid(AppError):
    """模型配置不合法：组合越出房间机组，或组合为空/重复。"""

    code = 41620
    http_status = 422


class ModelBatchMissing(AppError):
    """房间还没有抽取出来的当前批次，没有数据可训。"""

    code = 41621
    http_status = 409


class ModelNotReady(AppError):
    """模型还没有一次成功的训练，没有可用的工件。"""

    code = 41622
    http_status = 409


class ModelTrainingInProgress(AppError):
    """这个模型已经排队或正在训练。重复触发只会白算一遍。"""

    code = 41623
    http_status = 409


class ModelArtifactUnusable(AppError):
    """工件没过加载护栏（损坏或版本不符），需要重训。"""

    code = 41624
    http_status = 409


class PublicationNotFound(AppError):
    """这个模型还没有配过预测下发。"""

    code = 41625
    http_status = 404


class PublicationBindingInvalid(AppError):
    """点位绑定不合法：组合不在服务组合里、节点已不存在，或数据类型不对。"""

    code = 41626
    http_status = 422


class PublicationNodeTaken(AppError):
    """这个点位已经被别的模型绑走了。

    ⚠ 不许两个模型写同一个点位：上位机读到的值会在两者之间反复横跳，
    而两边的日志都报成功。
    """

    code = 41627
    http_status = 409


class TrainingScheduleChanged(AppError):
    """训练计划已由其他请求修改。"""

    code = 41628
    http_status = 409


class SourceUnavailable(AppError):
    """外部数据源不可用。⚠ 不返回陈旧数据兜底——查不到就明确说查不到。"""

    code = 51601
    http_status = 503
    is_retryable = True


class OpcuaUnavailable(AppError):
    """opcua-server 不可达，这一次绑定校验或下发做不了。"""

    code = 51602
    http_status = 503
    is_retryable = True
