"""定义数据源采集运行态表的表名、列名与状态枚举约定（ADR-0003）。"""

from typing import Literal

ErrorCategory = Literal["transient", "config", "auth"]  # 错误分类字面量

STATE_TABLE_NAME = "collect_source_states"  # 运行态表名（不含 schema）

SOURCE_COLUMN = "source_id"  # 数据源标识列
STATE_COLUMN = "state"  # 运行状态列
POINT_COUNT_COLUMN = "point_count"  # 点位数量列
ERROR_CATEGORY_COLUMN = "error_category"  # 错误分类列
ERROR_DETAIL_COLUMN = "error_detail"  # 错误详情列
LEADER_COLUMN = "leader_instance"  # 采集主节点列
UPDATED_COLUMN = "updated_at"  # 更新时间列

STATE_COLUMNS = (  # 运行态表列名
    SOURCE_COLUMN,
    STATE_COLUMN,
    POINT_COUNT_COLUMN,
    ERROR_CATEGORY_COLUMN,
    ERROR_DETAIL_COLUMN,
    LEADER_COLUMN,
    UPDATED_COLUMN,
)

STATE_CONNECTING = "connecting"  # 连接中状态
STATE_ONLINE = "online"  # 在线状态
STATE_OFFLINE = "offline"  # 离线状态
STATES = (STATE_CONNECTING, STATE_ONLINE, STATE_OFFLINE)  # 持久化状态集
STATE_UNKNOWN = "unknown"  # 未入库时的未知状态

# 瞬时错误分类
ERROR_CATEGORY_TRANSIENT: Literal["transient"] = "transient"
ERROR_CATEGORY_CONFIG: Literal["config"] = "config"  # 配置错误分类
ERROR_CATEGORY_AUTH: Literal["auth"] = "auth"  # 认证错误分类
ERROR_CATEGORIES: tuple[ErrorCategory, ...] = (  # 支持的错误分类
    ERROR_CATEGORY_TRANSIENT,
    ERROR_CATEGORY_CONFIG,
    ERROR_CATEGORY_AUTH,
)
