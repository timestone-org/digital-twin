"""提供数据源实时快照的读写、续期与字段清理能力。"""

from collections.abc import Mapping, Sequence
from itertools import batched
from typing import Any, Protocol, cast
from uuid import UUID

from redis.asyncio import Redis
from redis.asyncio.client import Pipeline
from redis.exceptions import RedisError

from collector_server.lease import RedisLease
from collectwire import (
    SNAPSHOT_REVS_KEY,
    snapshot_key,
    snapshot_owner_stamp,
    snapshot_owners_key,
)
from lib.errors import DependencyUnavailable
from lib.logging import get_logger

_logger = get_logger("collect.snapshot")
FIELD_SCAN_CHUNK = 256  # 单次扫描快照字段的建议数量

# 校验租约属主前置片段
_CHECK_OWNER = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
"""
# 校验租约后批量写入快照与属主脚本
_WRITE_SCRIPT = _CHECK_OWNER + """
local fields, owners = {}, {}
for at = 4, #ARGV, 3 do
    local field = ARGV[at]
    fields[#fields+1], fields[#fields+2] = field, ARGV[at+1]
    owners[#owners+1], owners[#owners+2] = field, ARGV[at+2]
    if #fields == 512 or at+2 == #ARGV then
        redis.call('HSET', KEYS[2], unpack(fields))
        redis.call('HSET', KEYS[3], unpack(owners))
        fields, owners = {}, {}
    end
end
redis.call('EXPIRE', KEYS[2], ARGV[2])
redis.call('EXPIRE', KEYS[3], ARGV[2])
redis.call('HINCRBY', KEYS[4], ARGV[3], 1)
return 1
"""
# 校验租约后变更快照与属主脚本
_MUTATE_SCRIPT = _CHECK_OWNER + """
for at = 2, 3 do
    redis.call(ARGV[3], KEYS[at], unpack(ARGV, 4))
end
if ARGV[3] ~= 'EXPIRE' then
    redis.call('HINCRBY', KEYS[4], ARGV[2], 1)
end
return 1
"""


class SnapshotStore(Protocol):
    """定义实时快照存储读写与维护协议。"""

    @property
    def lease_token(self) -> str | None:
        """返回当前实例的租约令牌。"""
        ...

    async def write_many(
        self,
        batch: Mapping[UUID, Mapping[str, str]],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """批量写入各数据源快照读数与属主标记。

        Args: batch, ttl_s, lease_token。
        """
        ...

    async def touch(
        self,
        source_ids: Sequence[UUID],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """为指定数据源快照续期。Args: source_ids, ttl_s, lease_token。"""
        ...

    async def drop(
        self, source_id: UUID, *, lease_token: str | None = None
    ) -> None:
        """删除指定数据源的快照数据。Args: source_id, lease_token。"""
        ...

    async def retain_fields(
        self,
        source_id: UUID,
        point_codes: frozenset[str],
        *,
        lease_token: str | None = None,
    ) -> None:
        """仅保留指定点位字段并清理其余已停采字段。

        Args: source_id, point_codes, lease_token。
        """
        ...

    async def ping(self) -> bool:
        """检测快照存储连通性。"""
        ...

    async def close(self) -> None:
        """关闭快照存储连接资源。"""
        ...


class RedisSnapshotStore:
    """提供基于远端键值存储的实时快照读写实现。"""

    def __init__(
        self, *, url: str, lease: RedisLease, timeout_s: float = 1.0
    ) -> None:
        """初始化实时快照存储客户端。Args: url, lease, timeout_s。"""
        # pyright: ignore 的理由 —— redis-py 的 from_url 形参标成 Unknown
        self._client: Redis = (
            Redis.from_url(  # pyright: ignore[reportUnknownMemberType]
                url,
                decode_responses=True,
                socket_timeout=timeout_s,
                socket_connect_timeout=timeout_s,
            )
        )
        self._lease = lease

    @property
    def lease_token(self) -> str | None:
        """返回当前实例关联的租约令牌。"""
        return self._lease.token

    async def write_many(
        self,
        batch: Mapping[UUID, Mapping[str, str]],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """批量写入各数据源快照读数及属主标记。

        Args: batch, ttl_s, lease_token。
        """
        token = lease_token if lease_token is not None else self.lease_token
        if token is None or not batch:
            return
        pipeline = self._client.pipeline()
        for source_id, fields in batch.items():
            if fields:
                args = [
                    part
                    for code, raw in fields.items()
                    for part in (code, raw, snapshot_owner_stamp(token, raw))
                ]
                self._enqueue(
                    pipeline,
                    _WRITE_SCRIPT,
                    source_id,
                    (token, ttl_s, str(source_id), *args),
                )
        await self._run(pipeline.execute())

    async def touch(
        self,
        source_ids: Sequence[UUID],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """为指定数据源快照及其属主记录续期。

        Args: source_ids, ttl_s, lease_token。
        """
        token = lease_token if lease_token is not None else self.lease_token
        if token is None or not source_ids:
            return
        pipeline = self._client.pipeline()
        for source_id in source_ids:
            self._enqueue(
                pipeline,
                _MUTATE_SCRIPT,
                source_id,
                (token, str(source_id), "EXPIRE", ttl_s),
            )
        await self._run(pipeline.execute())

    async def drop(
        self, source_id: UUID, *, lease_token: str | None = None
    ) -> None:
        """删除不再采集的数据源快照及属主记录。

        Args: source_id, lease_token。
        """
        token = lease_token if lease_token is not None else self.lease_token
        if token is not None:
            await self._mutate(source_id, (token, str(source_id), "DEL"))

    async def retain_fields(
        self,
        source_id: UUID,
        point_codes: frozenset[str],
        *,
        lease_token: str | None = None,
    ) -> None:
        """扫描并删除指定数据源中已停采的点位字段。

        Args: source_id, point_codes, lease_token。
        """
        token = lease_token if lease_token is not None else self.lease_token
        if token is None:
            return
        key = snapshot_key(source_id)
        cursor = 0
        while True:
            raw = await self._run(
                self._client.hscan(key, cursor=cursor, count=FIELD_SCAN_CHUNK)
            )
            cursor, fields = cast("tuple[int, Mapping[str, str]]", raw)
            retired = (field for field in fields if field not in point_codes)
            for batch in batched(retired, FIELD_SCAN_CHUNK):
                if not await self._mutate(
                    source_id, (token, str(source_id), "HDEL", *batch)
                ):
                    return
            if cursor == 0:
                return

    async def _mutate(self, source_id: UUID, args: Sequence[str]) -> bool:
        """在租约校验通过时原子变更快照及属主记录。Args: source_id, args。"""
        pipeline = self._client.pipeline(transaction=False)
        self._enqueue(pipeline, _MUTATE_SCRIPT, source_id, args)
        answer: list[object] = await self._run(pipeline.execute())
        return answer == [1]

    def _enqueue(
        self,
        pipeline: Pipeline,
        script: str,
        source_id: UUID,
        args: Sequence[str | int],
    ) -> None:
        """向命令管线追加受租约校验约束的快照操作。

        Args: pipeline, script, source_id, args。
        """
        # pyright: ignore 的理由 —— redis-py 的命令形参标成 Unknown
        pipeline.execute_command(  # pyright: ignore[reportUnknownMemberType]
            "EVAL",
            script,
            4,
            self._lease.key,
            snapshot_key(source_id),
            snapshot_owners_key(source_id),
            SNAPSHOT_REVS_KEY,
            *args,
        )

    async def ping(self) -> bool:
        """执行快照存储连通性自检。"""
        try:
            await self._client.ping()  # pyright: ignore[reportUnknownMemberType]
        except RedisError as error:
            _logger.warning("redis_ping_failed", "Redis 不可达", error=error)
            return False
        return True

    async def close(self) -> None:
        """关闭快照存储连接资源。"""
        await self._client.aclose()

    @staticmethod
    async def _run(awaitable: Any) -> Any:
        """执行底层存储操作并统一转换依赖不可用异常。Args: awaitable。"""
        try:
            return await awaitable
        except RedisError as error:
            raise DependencyUnavailable(
                "缓存服务暂时不可用", context={"dependency": "redis"}
            ) from error
