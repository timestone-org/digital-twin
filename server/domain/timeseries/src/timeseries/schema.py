"""点位历史宽表的列契约：建表的迁移与读侧的查询共同引用这一份常量。

表结构、分块与压缩取值的实测理由见 docs/COLLECT_DESIGN.md §6。
"""

from datetime import timedelta

HISTORY_SCHEMA = "collect"  # 历史表模式名
HISTORY_TABLE = "point_history"  # 历史表名
HISTORY_COLUMNS = (  # 历史表列名
    "source_id",
    "point_code",
    "ts",
    "value_num",
    "value_text",
    "quality",
)
PRIMARY_KEY_COLUMNS = ("source_id", "point_code", "ts")  # 主键列名
TIME_COLUMN = "ts"  # 时间分区列
CHUNK_INTERVAL = timedelta(hours=6)  # 分块时间跨度
SEGMENT_BY = ("source_id", "point_code")  # 压缩分段键
