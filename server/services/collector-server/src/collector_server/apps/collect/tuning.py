"""提供采集侧运行参数覆盖值的读取与类型校验工具。"""

from typing import Protocol

from collectwire import CollectPlan

SECTION_COLLECT = "collect"  # 采集参数分组名
SECTION_ARCHIVE = "archive"  # 归档参数分组名

KEY_SNAPSHOT_FLUSH_MS = "snapshot_flush_interval_ms"  # 快照刷新间隔（毫秒）
KEY_SNAPSHOT_TTL_S = "snapshot_ttl_s"  # 快照存活时间（秒）
KEY_HEARTBEAT_S = "heartbeat_interval_s"  # 会话心跳间隔（秒）
KEY_MAX_BACKOFF_S = "reconnect_max_backoff_s"  # 重连最大退避时长（秒）
KEY_PLAN_REFRESH_S = "plan_refresh_interval_s"  # 计划刷新间隔（秒）

KEY_ARCHIVE_ENABLED = "enabled"  # 归档总开关
KEY_WRITER_FLUSH_MS = "writer_flush_interval_ms"  # 归档落库刷新间隔（毫秒）
KEY_BATCH_ROWS = "batch_rows"  # 单批写入行数上限
KEY_STREAM_MAXLEN = "stream_maxlen"  # 归档流最大长度
KEY_BUFFER_MAX_ROWS = "buffer_max_rows"  # 归档缓冲最大行数


class PlanView(Protocol):
    """提供当前采集计划的只读视图协议。"""

    @property
    def current(self) -> CollectPlan | None:
        """返回当前生效的采集计划。"""
        ...


def _raw(
    plan: CollectPlan | None, section: str, key: str
) -> bool | int | float | None:
    """提取指定分组与键名对应的原始覆盖值。Args: plan, section, key。"""
    if plan is None:
        return None
    return plan.params.get(section, {}).get(key)


def int_param(plan: CollectPlan | None, section: str, key: str) -> int | None:
    """读取指定参数的整型覆盖值。Args: plan, section, key。"""
    value = _raw(plan, section, key)
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def float_param(
    plan: CollectPlan | None, section: str, key: str
) -> float | None:
    """读取指定参数的浮点覆盖值。Args: plan, section, key。"""
    value = _raw(plan, section, key)
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def bool_param(plan: CollectPlan | None, section: str, key: str) -> bool | None:
    """读取指定参数的布尔覆盖值。Args: plan, section, key。"""
    value = _raw(plan, section, key)
    return value if isinstance(value, bool) else None
