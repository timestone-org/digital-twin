"""模型状态取值目录。

状态流转口径见 docs/AC_MODEL_DESIGN.md §3.1。
"""

MODEL_STATUS_QUEUED = "queued"  # 已排队等待训练
MODEL_STATUS_NOT_REQUESTED = "not_requested"  # 未请求训练
MODEL_STATUS_TRAINING = "training"  # 训练中
MODEL_STATUS_READY = "ready"  # 已就绪可用
MODEL_STATUS_FAILED = "failed"  # 训练失败

MODEL_STATUSES: frozenset[str] = frozenset(  # 全部合法模型状态
    {
        MODEL_STATUS_NOT_REQUESTED,
        MODEL_STATUS_QUEUED,
        MODEL_STATUS_TRAINING,
        MODEL_STATUS_READY,
        MODEL_STATUS_FAILED,
    }
)

MIN_HALF_LIFE_DAYS = 7.0  # 时间衰减半衰期下限（天）
