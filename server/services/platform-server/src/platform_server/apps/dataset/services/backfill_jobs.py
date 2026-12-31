"""管理历史回填与重算任务的状态存储、单飞锁与取消标志。"""

import json
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any, Protocol, cast

from lib.logging import get_logger
from lib.utils.timeutils import format_rfc3339
from platform_server.apps.dataset.errors import DatasetBackfillUnreadable
from platform_server.apps.dataset.protocols import BackfillStatus

_logger = get_logger("platform.dataset.backfill")

KEY_PREFIX = "platform:dataset:backfill:"  # 回填任务键前缀
STATE_TTL_S = 86_400  # 任务状态保留时长（秒）
LOCK_TTL_S = 300  # 锁与取消标志存活时长（秒）


STATUS_RUNNING: BackfillStatus = "running"  # 运行中状态
STATUS_DONE: BackfillStatus = "done"  # 已完成状态
STATUS_CANCELLED: BackfillStatus = "cancelled"  # 已取消状态
STATUS_FAILED: BackfillStatus = "failed"  # 已失败状态

_ERROR_LIMIT = 512  # 错误摘要最大长度


class JobStore(Protocol):
    """定义任务状态与锁协调所需的键值存储契约。"""

    async def get(self, key: str) -> str | None:
        """读取指定键的原始值。Args: key。"""
        ...

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """写入带过期时间的 JSON 数据。Args: key, value, ttl_s。"""
        ...

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """仅在键不存在时写入并返回结果。Args: key, value, ttl_s。"""
        ...

    async def renew_if_owner(self, key: str, value: str, *, ttl_s: int) -> bool:
        """仅在持有者匹配时续期键。Args: key, value, ttl_s。"""
        ...

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """仅在持有者匹配时删除键及关联键。Args: key, value, related_key。"""
        ...

    async def delete(self, key: str) -> None:
        """删除指定键。Args: key。"""
        ...

    async def exists(self, key: str) -> bool:
        """判断指定键是否存在。Args: key。"""
        ...


class JobPayload(Protocol):
    """定义可写入任务状态存储的对象协议。"""

    table_id: str
    table_code: str
    updated_at: datetime

    def to_payload(self) -> dict[str, Any]:
        """转换为可序列化的状态字典。"""
        ...


@dataclass
class BackfillJobState:
    """表示单次回填任务的对外状态快照。"""

    table_id: str
    table_code: str
    status: BackfillStatus
    interval_ms: int
    # 实际回填桶区间两端
    since: datetime
    until: datetime
    requested_since: datetime
    requested_until: datetime
    is_clamped: bool
    # 数据读取路径标识
    fast_path: str
    total_buckets: int
    started_at: datetime
    updated_at: datetime
    done_buckets: int = 0
    written_rows: int = 0
    recomputed: int = 0
    recompute_failed: int = 0
    is_recompute_truncated: bool = False
    # 已完成批次的末尾桶游标
    cursor: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None
    message: str = ""
    # 面向用户的说明列表
    notes: list[str] = field(default_factory=list[str])

    def to_payload(self) -> dict[str, Any]:
        """将任务状态序列化为可存储字典。"""
        payload = asdict(self)
        return {
            key: format_rfc3339(value) if isinstance(value, datetime) else value
            for key, value in payload.items()
        }

    def fail(self, error: str, message: str) -> None:
        """将任务状态标记为失败并记录原因。

        Args: error, message。
        """
        self.status = STATUS_FAILED
        self.error = error[:_ERROR_LIMIT]
        self.message = message


@dataclass(frozen=True)
class BackfillJobs:
    """提供按表隔离的任务状态、单飞锁与取消标志读写接口。"""

    store: JobStore
    state_ttl_s: int = STATE_TTL_S
    lock_ttl_s: int = LOCK_TTL_S
    # 任务状态键前缀
    state_prefix: str = KEY_PREFIX
    # 任务类型显示名称
    label: str = "回填"

    async def read(self, table_id: uuid.UUID) -> dict[str, Any] | None:
        """读取指定表的任务状态。

        Args: table_id。
        """
        raw = await self.store.get(f"{self.state_prefix}{table_id}")
        unreadable = f"{self.label}进度暂时读不出来，请稍后再看"
        if raw is None:
            return None
        try:
            found: object = json.loads(raw)
        except json.JSONDecodeError as error:
            raise DatasetBackfillUnreadable(unreadable) from error
        if not isinstance(found, dict):
            raise DatasetBackfillUnreadable(unreadable)
        return cast("dict[str, Any]", found)

    async def write(
        self, state: JobPayload, *, at: datetime, is_quiet: bool = False
    ) -> None:
        """更新指定任务的状态记录。

        Args: state, at, is_quiet。
        """
        state.updated_at = at
        try:
            await self.store.set_json(
                f"{self.state_prefix}{state.table_id}",
                state.to_payload(),
                ttl_s=self.state_ttl_s,
            )
        except Exception as error:
            if not is_quiet:
                raise
            _logger.warning(
                "dataset_backfill_state_write_failed",
                "回填进度没写进去，这一次刷新丢了",
                table_code=state.table_code,
                error_type=type(error).__name__,
            )

    async def claim(self, table_id: uuid.UUID, token: str) -> bool:
        """尝试获取指定表的单飞锁。

        Args: table_id, token。
        """
        return await self.store.set_if_absent(
            _lock_key(table_id), token, ttl_s=self.lock_ttl_s
        )

    async def renew(self, table_id: uuid.UUID, token: str) -> bool:
        """为当前持有者续期单飞锁。

        Args: table_id, token。
        """
        return await self.store.renew_if_owner(
            _lock_key(table_id), token, ttl_s=self.lock_ttl_s
        )

    async def release(self, table_id: uuid.UUID, token: str) -> None:
        """释放单飞锁并清理关联的取消标志。

        Args: table_id, token。
        """
        await self.store.delete_if_owner(
            _lock_key(table_id), token, related_key=_cancel_key(table_id)
        )

    async def request_cancel(self, table_id: uuid.UUID) -> None:
        """为指定表的任务设置取消标志。

        Args: table_id。
        """
        await self.store.set_json(
            _cancel_key(table_id), True, ttl_s=self.lock_ttl_s
        )

    async def clear_cancel(self, table_id: uuid.UUID) -> None:
        """清除指定表的取消标志。

        Args: table_id。
        """
        await self.store.delete(_cancel_key(table_id))

    async def is_cancelled(self, table_id: uuid.UUID) -> bool:
        """检查指定表的任务是否收到取消请求。

        Args: table_id。
        """
        try:
            return await self.store.exists(_cancel_key(table_id))
        except Exception as error:
            _logger.warning(
                "dataset_backfill_cancel_flag_unreadable",
                "取消标志读不到，本批按未取消继续",
                table_id=str(table_id),
                error_type=type(error).__name__,
            )
            return False


def _lock_key(table_id: uuid.UUID) -> str:
    """生成指定表的单飞锁键名。

    Args: table_id。
    """
    return f"{KEY_PREFIX}{table_id}:lock"


def _cancel_key(table_id: uuid.UUID) -> str:
    """生成指定表的取消标志键名。

    Args: table_id。
    """
    return f"{KEY_PREFIX}{table_id}:cancel"
