"""定义知识库域的业务异常与对外错误码（领域号 23）。"""

from lib.errors import AppError


class IngestFailed(RuntimeError):
    """表示本次摄取失败，需由用户重新发起解析。"""


class RecordedIngestFailure(IngestFailed):
    """表示本次摄取失败状态及原因已持久化。"""


class KnowledgeBaseNotFound(AppError):
    """表示知识库不存在或当前调用者无权访问。"""

    code = 42301
    http_status = 404


class ChunkNotFound(AppError):
    """表示知识块不存在或不属于请求的知识库。"""

    code = 42318
    http_status = 404


class UnsupportedRawItem(AppError):
    """表示原件格式不受任何解析器支持。"""

    code = 42302
    http_status = 415


class DocumentNotFound(AppError):
    """表示文档不存在或当前调用者无权访问。"""

    code = 42303
    http_status = 404


class FigureBytesGone(AppError):
    """表示图表元数据存在但文件内容已缺失。"""

    code = 42310
    http_status = 410


class SourceNotFound(AppError):
    """表示知识来源不存在或当前调用者无权访问。"""

    code = 42304
    http_status = 404


class UnknownRetrievalStrategy(AppError):
    """表示请求的检索策略未启用或不受支持。"""

    code = 42305
    http_status = 400


class RetrievalUnavailable(AppError):
    """表示知识库尚未配置向量能力或未完成索引，暂不可检索。"""

    code = 42306
    http_status = 409


class UnknownDocumentStatus(AppError):
    """表示请求的文档状态不在有效取值集合内。"""

    code = 42307
    http_status = 400


class DuplicateDocument(AppError):
    """表示相同内容的文档已存在于目标知识库中。"""

    code = 42308
    http_status = 409


class StrategyCannotAnswer(AppError):
    """表示请求的检索策略仅支持召回而不生成回答。"""

    code = 42309
    http_status = 409


class RawItemAbsent(AppError):
    """表示该文档不存在关联的原始文件。"""

    code = 42311
    http_status = 404


class RawBytesGone(AppError):
    """表示文档记录存在但原始文件内容已缺失。"""

    code = 42312
    http_status = 410


class DocumentIngestInProgress(AppError):
    """表示该文档当前已有摄取任务在执行中。"""

    code = 42313
    http_status = 409


class SourceAccessDenied(AppError):
    """表示调用者无权读取该知识来源的数据。"""

    code = 42314
    http_status = 403


class SourceIdentityExpired(AppError):
    """表示读取知识来源所需的调用者身份凭证已失效。"""

    code = 42315
    http_status = 401


class SourceReadFailed(AppError):
    """表示知识来源读取失败，需修正配置后重新同步。"""

    code = 52302
    http_status = 502


class SourceSyncConflict(AppError):
    """表示其他同步任务已推进该来源的同步进度。"""

    code = 42316
    http_status = 409


class UploadNotFound(AppError):
    """表示登记文档时未找到对应的直传原始文件。"""

    code = 42317
    http_status = 409


class ObjectStoreDown(AppError):
    """表示对象存储当前不可用，可稍后重试。"""

    code = 52303
    http_status = 503
    is_retryable = True


class SourceNotEditable(AppError):
    """表示上传类型来源仅随所属知识库统一管理。"""

    code = 42336
    http_status = 409


class SourceIdentityInUse(AppError):
    """表示已有导入记录的平台来源禁止变更上游命名空间。"""

    code = 42337
    http_status = 409


class HistoricalSourceDocument(AppError):
    """表示受保留引用的历史文档版本不允许重新解析。"""

    code = 42338
    http_status = 409
