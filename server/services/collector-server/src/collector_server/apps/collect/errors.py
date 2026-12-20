"""定义采集运行时的领域异常及对外错误原因标识（COLLECT_DESIGN.md §5）。"""


class CollectError(Exception):
    """采集侧全部异常的根异常类型。"""

    reason: str = "collect_failed"


class UnknownProtocol(CollectError):
    """表示采集计划指定的协议无对应驱动。"""

    reason: str = "unknown_protocol"


class PlanUnavailable(CollectError):
    """表示当前无法获取有效采集计划（ADR-0001）。"""

    reason: str = "plan_unavailable"


class SourceOffline(CollectError):
    """表示数据源当前无活跃会话导致命令无法执行。"""

    reason: str = "source_offline"


class UnknownAction(CollectError):
    """表示命令总线收到不支持的动作。"""

    reason: str = "unknown_action"


class MissingPointCode(CollectError):
    """表示写值请求缺少点位编码。"""

    reason: str = "missing_point_code"


class NoReadablePoints(CollectError, ValueError):
    """表示数据源不包含任何可读取的有效点位。"""
