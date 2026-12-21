"""定义点位当前值快照的键与字段约定（docs/DASHBOARD_DESIGN.md §6）。"""

from hashlib import sha256
from uuid import UUID

COLLECT_LEASE_KEY = "collect:leader"  # 采集租约键
SNAPSHOT_KEY_PREFIX = "collect:snapshot"  # 快照键前缀
SNAPSHOT_OWNERS_KEY_PREFIX = "collect:snapshot-owners"  # 快照属主键前缀
SNAPSHOT_REVS_KEY = "collect:snapshot:revs"  # 数据源快照变更版本号哈希键
FIELD_VALUE = "value"  # 快照值字段
FIELD_TIMESTAMP_MS = "ts_ms"  # 快照时间戳字段
FIELD_QUALITY = "quality"  # 快照质量码字段
SNAPSHOT_FIELDS = (FIELD_QUALITY, FIELD_TIMESTAMP_MS, FIELD_VALUE)  # 快照字段


def snapshot_key(source_id: UUID) -> str:
    """返回指定数据源的快照键。

    Args: source_id。
    """
    return f"{SNAPSHOT_KEY_PREFIX}:{source_id}"


def snapshot_owners_key(source_id: UUID) -> str:
    """返回指定数据源的逐点位快照属主键。

    Args: source_id。
    """
    return f"{SNAPSHOT_OWNERS_KEY_PREFIX}:{source_id}"


def snapshot_owner_stamp(token: str, payload: str) -> str:
    """生成绑定租约与快照载荷的属主印记。

    Args: token, payload。
    """
    return f"{token}:{sha256(payload.encode('utf-8')).hexdigest()}"
