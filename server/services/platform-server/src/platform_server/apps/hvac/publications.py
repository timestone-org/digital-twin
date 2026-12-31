"""预测下发的取值目录：一拍的去向、点位类型、哨兵值。

口径见 docs/AC_PUBLISH_DESIGN.md §4、§11。
"""

from typing import Literal

from platform_server.apps.hvac.startups import sql_values

PUBLISH_STATUS_OK = "ok"  # 正常写入预测值
PUBLISH_STATUS_DEGRADED = "degraded"  # 写入无预测哨兵值
PUBLISH_STATUS_FAILED = "failed"  # 未能完成写入

PUBLISH_STATUSES: frozenset[str] = frozenset(  # 全部发布状态集合
    {PUBLISH_STATUS_OK, PUBLISH_STATUS_DEGRADED, PUBLISH_STATUS_FAILED}
)

PUBLISH_STATUS_VALUES = sql_values(PUBLISH_STATUSES)  # 发布状态字面量集合

RECOMMENDATION_DATA_TYPE = "string"  # 区域推荐点位数据类型
DURATION_DATA_TYPES = frozenset({"float", "double"})  # 组合时间点位数据类型

NO_PREDICTION = -1.0  # 无法产出预测时的哨兵值
NO_PREDICTION_PREFIX = "无预测："  # 文本点位降级前缀

ALL_STOPPED_SET = ""  # 全停状态对应的空组合键

PublicationKind = Literal["recommendation", "startup_duration", "shutdown_loss"]


def publication_kind(key: str | None) -> PublicationKind:
    """按发布目标标记逐点回执。Args: key。"""
    if key is None:
        return "recommendation"
    return "shutdown_loss" if key == ALL_STOPPED_SET else "startup_duration"
