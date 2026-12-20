"""定义层级图领域错误类型与错误码。"""

from lib.errors import Conflict, NotFound


class ProjectMissing(NotFound):
    """表示层级图项目或历史版本不存在。"""

    code: int = 42501


class RevisionConflict(Conflict):
    """表示项目版本号冲突或幂等请求内容不一致。"""

    code: int = 42502
