"""关机事件的取值目录 —— 结果分类、追踪上限与公共常量。

它是常量表不是数据库表：建表的 CHECK、抽取引擎的产出与对外契约都从这里取。
"""

# 停前达标且全停后在追踪上限内连续观测到首次越界（含即刻失标 0 分钟）
SHUTDOWN_OUTCOME_USABLE = "usable"
# 停机前一帧本身已不在达标范围内
SHUTDOWN_OUTCOME_PRE_NONCOMPLIANT = "pre_noncompliant"
# 全停后尚未失标时已有空调重新启动
SHUTDOWN_OUTCOME_RESTARTED = "restarted"
# 全停达到追踪上限仍未观测到失标
SHUTDOWN_OUTCOME_TIMEOUT = "timeout"
# 追踪期间出现缺失或无效帧中断，无法确认是否提前失标
SHUTDOWN_OUTCOME_DATA_GAP = "data_gap"
# 停机时刻整房无有效达标范围，或追踪过程中跨季节切换导致范围不可比
SHUTDOWN_OUTCOME_UNASSESSED = "unassessed"

SHUTDOWN_OUTCOMES: frozenset[str] = frozenset(
    {
        SHUTDOWN_OUTCOME_USABLE,
        SHUTDOWN_OUTCOME_PRE_NONCOMPLIANT,
        SHUTDOWN_OUTCOME_RESTARTED,
        SHUTDOWN_OUTCOME_TIMEOUT,
        SHUTDOWN_OUTCOME_DATA_GAP,
        SHUTDOWN_OUTCOME_UNASSESSED,
    }
)

# 可提供有效 hold_minutes 的关机结果集合（停前达标且至少确认过连续全停）
SHUTDOWN_HOLD_OUTCOMES: frozenset[str] = frozenset(
    {
        SHUTDOWN_OUTCOME_USABLE,
        SHUTDOWN_OUTCOME_RESTARTED,
        SHUTDOWN_OUTCOME_TIMEOUT,
        SHUTDOWN_OUTCOME_DATA_GAP,
    }
)

# 首次失标追踪默认上限（12 小时 = 720 分钟）
DEFAULT_SHUTDOWN_LOSS_CAP_MINUTES = 720
# 停前连续温湿度趋势窗（5 分钟，需连续 6 帧）
DEFAULT_SHUTDOWN_TREND_LOOKBACK_MINUTES = 5
