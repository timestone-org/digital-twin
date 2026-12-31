"""定义整库重嵌管理面的业务拒绝异常与错误码。"""

from lib.errors import Conflict, DependencyUnavailable, NotFound


class PreviewChanged(Conflict):
    """表示确认执行时重嵌预览范围已发生变化。"""

    code = 42330


class ReembeddingInProgress(Conflict):
    """表示知识库当前已有重嵌任务正在执行。"""

    code = 42331


class CorpusUnavailable(Conflict):
    """表示知识库语料当前不可用于重嵌。"""

    code = 42332


class ReembeddingNotFound(NotFound):
    """表示指定的重嵌任务不存在。"""

    code = 42333


class ReembeddingKeyConflict(Conflict):
    """表示重嵌请求幂等键与既有请求冲突。"""

    code = 42334


class ReceiptUnconfirmed(DependencyUnavailable):
    """表示重嵌任务回执暂未确认且执行结果未知。"""

    code = 52335
    is_outcome_unknown = True
    is_retryable = False
