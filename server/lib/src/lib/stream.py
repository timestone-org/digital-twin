"""提供消息流的发布、消费组管理、滞留认领与确认抽象及默认客户端实现。"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol, cast, runtime_checkable

from redis.asyncio import Redis
from redis.exceptions import RedisError, ResponseError

from lib.errors import DependencyUnavailable
from lib.logging import get_logger

_logger = get_logger("stream")

_GROUP_EXISTS = "BUSYGROUP"  # 消费组已存在的冲突标识
_NO_SUCH_KEY = "no such key"  # 流键不存在时的响应标识
_CLAIM_START = "0-0"  # 滞留消息扫描起始位置
_NEW_MESSAGES = ">"  # 仅拉取未分配新消息的标识
_PAIR = 2  # 条目键值二元组长度

# 续期当前消费者持有消息的脚本
_TOUCH_SCRIPT = """
local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
if #pending == 0 or pending[1][2] ~= ARGV[2] then
  return 0
end
local touched = redis.call(
  'XCLAIM', KEYS[1], ARGV[1], ARGV[2], 0, ARGV[3], 'IDLE', 0, 'JUSTID'
)
return #touched
"""

# 单消费组场景下清理已确认条目的辅助片段
_DELETE_IF_SINGLE_GROUP = """
local function delete_if_single_group(stream, entry_id)
  local ok, groups = pcall(redis.call, 'XINFO', 'GROUPS', stream)
  if ok and #groups == 1 then
    pcall(redis.call, 'XDEL', stream, entry_id)
  end
end
"""

# 核对归属后执行消息确认的脚本
_ACK_IF_OWNED_SCRIPT = _DELETE_IF_SINGLE_GROUP + """
local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[3], ARGV[3], 1)
if #pending == 0 or pending[1][2] ~= ARGV[2] then
  return 0
end
local acked = redis.call('XACK', KEYS[1], ARGV[1], ARGV[3])
if acked == 1 and ARGV[4] == '1' then
  delete_if_single_group(KEYS[1], ARGV[3])
end
return acked
"""

# 确认消息并按需清理条目的脚本
_ACK_AND_DELETE_SCRIPT = _DELETE_IF_SINGLE_GROUP + """
local acked = redis.call('XACK', KEYS[1], ARGV[1], ARGV[2])
if acked == 1 then
  delete_if_single_group(KEYS[1], ARGV[2])
end
return acked
"""


@dataclass(frozen=True)
class StreamGroup:
    """描述消费者在指定消息流上的消费组与成员身份。"""

    stream: str
    group: str
    consumer: str


@dataclass(frozen=True)
class StreamEntry:
    """表示消息流中的单条消息及其字段映射。"""

    entry_id: str
    fields: Mapping[str, str]


class StreamLike(Protocol):
    """定义消息流的异步发布、读取、认领与确认接口契约。"""

    async def publish(self, stream: str, fields: Mapping[str, str]) -> str:
        """向指定消息流发布消息并返回条目标识。Args: stream, fields。"""
        ...

    async def ensure_group(self, target: StreamGroup) -> None:
        """确保目标消费组已存在。Args: target。"""
        ...

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """按消费组读取一批新消息。Args: target, count, block_ms。"""
        ...

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """认领超过空闲阈值的未确认消息。Args: target, min_idle_ms, count。"""
        ...

    async def touch(self, target: StreamGroup, entry_id: str) -> bool:
        """刷新当前消费者所持有消息的活跃时间。Args: target, entry_id。"""
        ...

    async def ack_if_owned(self, target: StreamGroup, entry_id: str) -> bool:
        """仅在仍持有消息归属时确认消息。Args: target, entry_id。"""
        ...

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """确认指定消息已处理完成。Args: target, entry_id。"""
        ...

    async def close(self) -> None:
        """关闭消息流客户端并释放连接资源。"""
        ...


@runtime_checkable
class GroupIdleCheck(Protocol):
    """定义消费组空闲状态查询能力契约。"""

    async def is_group_idle(self, target: StreamGroup) -> bool:
        """判断目标消费组是否既无待确认消息也无未派发积压。Args: target。"""
        ...


class RedisStream:
    """提供异步消息流客户端的发布、消费、认领与确认实现，并统一收敛依赖异常。"""

    def __init__(
        self,
        *,
        url: str,
        timeout_s: float = 1.0,
        should_delete_on_ack: bool = False,
    ) -> None:
        """初始化消息流客户端连接与确认清理策略。

        Args: url, timeout_s, should_delete_on_ack。
        """
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]  # 未标注
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )
        self._claim_cursors: dict[StreamGroup, str] = {}
        self._is_deleting_on_ack = should_delete_on_ack

    async def ping(self) -> bool:
        """检测消息流服务的连通性。"""
        try:
            await self._client.ping()  # pyright: ignore[reportUnknownMemberType]
        except RedisError as error:
            _logger.warning("redis_ping_failed", "Redis 不可达", error=error)
            return False
        return True

    async def publish(self, stream: str, fields: Mapping[str, str]) -> str:
        """向指定消息流发布带 traceparent 等字段的消息并返回条目标识。

        Args: stream, fields。
        """
        payload = cast(Any, dict(fields))
        entry_id = await self._run(self._client.xadd(stream, payload))
        return str(entry_id)

    async def ensure_group(self, target: StreamGroup) -> None:
        """确保目标消费组已创建并可用。

        Args: target。
        """
        try:
            await self._client.xgroup_create(
                target.stream, target.group, id="0", mkstream=True
            )
        except ResponseError as error:
            if _GROUP_EXISTS not in str(error):
                raise DependencyUnavailable(
                    "队列暂时不可用", context={"dependency": "redis"}
                ) from error
        except RedisError as error:
            raise DependencyUnavailable(
                "队列暂时不可用", context={"dependency": "redis"}
            ) from error

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """按消费组读取未分配的新消息列表。

        Args: target, count, block_ms。
        """
        raw = await self._run(
            self._client.xreadgroup(
                target.group,
                target.consumer,
                {target.stream: _NEW_MESSAGES},
                count=count,
                block=block_ms,
            )
        )
        return _from_read(raw)

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """认领超过空闲阈值的滞留未确认消息。

        Args: target, min_idle_ms, count。
        """
        start_id = self._claim_cursors.get(target, _CLAIM_START)
        raw = await self._run(
            self._client.xautoclaim(
                target.stream,
                target.group,
                target.consumer,
                min_idle_time=min_idle_ms,
                start_id=start_id,
                count=count,
            )
        )
        next_cursor, entries = _claim_page(raw)
        self._claim_cursors[target] = next_cursor
        return entries

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """确认指定消息已处理完成。

        Args: target, entry_id。
        """
        if not self._is_deleting_on_ack:
            await self._run(
                self._client.xack(target.stream, target.group, entry_id)
            )
            return
        await self._run(
            self._client.eval(
                _ACK_AND_DELETE_SCRIPT,
                1,
                target.stream,
                target.group,
                entry_id,
            )
        )

    async def touch(self, target: StreamGroup, entry_id: str) -> bool:
        """刷新当前消费者所持有消息的活跃时间并返回是否成功。

        Args: target, entry_id。
        """
        touched = await self._run(
            self._client.eval(
                _TOUCH_SCRIPT,
                1,
                target.stream,
                target.group,
                target.consumer,
                entry_id,
            )
        )
        return bool(touched)

    async def ack_if_owned(self, target: StreamGroup, entry_id: str) -> bool:
        """仅在仍持有消息归属时确认消息并返回是否成功。

        Args: target, entry_id。
        """
        delete = ("1",) if self._is_deleting_on_ack else ()
        acked = await self._run(
            self._client.eval(
                _ACK_IF_OWNED_SCRIPT,
                1,
                target.stream,
                target.group,
                target.consumer,
                entry_id,
                *delete,
            )
        )
        return bool(acked)

    async def is_group_idle(self, target: StreamGroup) -> bool:
        """判断目标消费组是否既无待确认消息也无未派发积压。

        Args: target。
        """
        try:
            raw_groups = await self._client.xinfo_groups(target.stream)
        except ResponseError as error:
            if _NO_SUCH_KEY in str(error).lower():
                return False
            raise DependencyUnavailable(
                "队列暂时不可用", context={"dependency": "redis"}
            ) from error
        except RedisError as error:
            raise DependencyUnavailable(
                "队列暂时不可用", context={"dependency": "redis"}
            ) from error
        matched = _group_info(raw_groups, target.group)
        if matched is None or _int_field(matched.get("pending")) != 0:
            return False
        lag = _int_field(matched.get("lag"))
        if lag is not None:
            return lag == 0
        last_id = str(matched.get("last-delivered-id") or _CLAIM_START)
        unread = await self._run(
            self._client.xrange(
                target.stream, min=f"({last_id}", max="+", count=1
            )
        )
        return not _as_list(unread)

    async def close(self) -> None:
        """关闭底层连接资源。"""
        await self._client.aclose()

    @staticmethod
    async def _run(awaitable: Any) -> Any:
        """执行异步操作并将底层驱动异常转换为依赖不可用异常。

        Args: awaitable。
        """
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "队列暂时不可用", context={"dependency": "redis"}
            ) from error


def _as_list(value: Any) -> list[Any]:
    """将未知类型的返回值安全转换为列表。

    Args: value。
    """
    if isinstance(value, (list, tuple)):
        return list(cast(list[Any], value))
    return []


def _from_read(raw: Any) -> list[StreamEntry]:
    """将批量读取响应整理为消息条目列表。

    Args: raw。
    """
    found: list[StreamEntry] = []
    for group in _as_list(raw):
        pair = _as_list(group)
        if len(pair) == _PAIR:
            found.extend(_entries(pair[1]))
    return found


def _claim_page(raw: Any) -> tuple[str, list[StreamEntry]]:
    """将滞留认领响应解析为下轮游标与消息条目列表。

    Args: raw。
    """
    pair = _as_list(raw)
    if len(pair) < _PAIR:
        return (_CLAIM_START, [])
    return (str(pair[0]), _entries(pair[1]))


def _entries(messages: Any) -> list[StreamEntry]:
    """将原始消息列表转换为条目对象列表并跳过无效项。

    Args: messages。
    """
    found: list[StreamEntry] = []
    for item in _as_list(messages):
        pair = _as_list(item)
        if len(pair) != _PAIR or not isinstance(pair[1], dict):
            continue
        found.append(
            StreamEntry(
                entry_id=str(pair[0]),
                fields=_as_text(cast(dict[Any, Any], pair[1])),
            )
        )
    return found


def _as_text(fields: Mapping[Any, Any]) -> dict[str, str]:
    """将字段映射的键与值统一转换为字符串。

    Args: fields。
    """
    return {str(key): str(value) for key, value in fields.items()}


def _group_info(raw: Any, group_name: str) -> Mapping[Any, Any] | None:
    """从消费组列表响应中查找指定名称的组信息字典。

    Args: raw, group_name。
    """
    for item in _as_list(raw):
        if isinstance(item, Mapping):
            entry = cast(Mapping[Any, Any], item)
            if str(entry.get("name")) == group_name:
                return entry
    return None


def _int_field(value: object) -> int | None:
    """提取非布尔整数值，类型不匹配时返回空。Args: value。"""
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None
