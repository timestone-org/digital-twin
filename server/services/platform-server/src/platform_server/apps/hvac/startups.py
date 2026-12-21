"""开机事件批次状态与结果取值目录。"""

# 抽取批次进行中状态
BATCH_STATUS_RUNNING = "running"
# 抽取批次已完成状态
BATCH_STATUS_READY = "ready"
# 抽取批次失败状态
BATCH_STATUS_FAILED = "failed"

BATCH_STATUSES: frozenset[str] = frozenset(  # 合法抽取批次状态集合
    {BATCH_STATUS_RUNNING, BATCH_STATUS_READY, BATCH_STATUS_FAILED}
)

SHARD_STATUS_PENDING = "pending"  # 分片待处理状态
SHARD_STATUS_DONE = "done"  # 分片处理完成状态
SHARD_STATUS_FAILED = "failed"  # 分片处理失败状态
SHARD_STATUS_SKIPPED = "skipped"  # 分片已跳过终态

SHARD_STATUSES: frozenset[str] = frozenset(  # 合法分片状态集合
    {
        SHARD_STATUS_PENDING,
        SHARD_STATUS_DONE,
        SHARD_STATUS_FAILED,
        SHARD_STATUS_SKIPPED,
    }
)

# 可用于训练的达标结果
OUTCOME_USABLE = "usable"
# 运行组合变更结果
OUTCOME_SET_CHANGED = "set_changed"
# 达到上限仍未达标结果
OUTCOME_TIMEOUT = "timeout"
# 存在数据缺失超限结果
OUTCOME_DATA_GAP = "data_gap"
# 无达标范围未评估结果
OUTCOME_UNASSESSED = "unassessed"

OUTCOMES: frozenset[str] = frozenset(  # 合法开机事件结果集合
    {
        OUTCOME_USABLE,
        OUTCOME_SET_CHANGED,
        OUTCOME_TIMEOUT,
        OUTCOME_DATA_GAP,
        OUTCOME_UNASSESSED,
    }
)

BATCH_RETENTION = 3  # 每个房间保留的最近批次数

# 开机事件预测来源：开机当时生效模型记录 / 历史事件由当前模型补全
PREDICTION_SOURCE_RECORDED = "recorded"
PREDICTION_SOURCE_BACKFILLED = "backfilled"
PREDICTION_SOURCES: frozenset[str] = frozenset(
    {PREDICTION_SOURCE_RECORDED, PREDICTION_SOURCE_BACKFILLED}
)

# 历史预测补全任务状态
BACKFILL_STATUS_QUEUED = "queued"
BACKFILL_STATUS_RUNNING = "running"
BACKFILL_STATUS_SUCCEEDED = "succeeded"
BACKFILL_STATUS_FAILED = "failed"
BACKFILL_STATUSES: frozenset[str] = frozenset(
    {
        BACKFILL_STATUS_QUEUED,
        BACKFILL_STATUS_RUNNING,
        BACKFILL_STATUS_SUCCEEDED,
        BACKFILL_STATUS_FAILED,
    }
)


def sql_values(names: frozenset[str]) -> str:
    """将字面量集合格式化为固定顺序的 SQL 取值列表。Args: names。"""
    return ", ".join(f"'{name}'" for name in sorted(names))
