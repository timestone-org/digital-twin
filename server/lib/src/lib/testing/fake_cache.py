"""提供用于测试的缓存替身实现，覆盖正常读写与依赖不可达两种行为。"""

import json
from dataclasses import dataclass, field
from typing import Any

from lib.errors.base import DependencyUnavailable


@dataclass
class InMemoryCache:
    """用于测试环境的缓存替身实现。"""

    store: dict[str, str] = field(default_factory=dict[str, str])
    ttl_s: dict[str, int] = field(default_factory=dict[str, int])
    sets: dict[str, set[str]] = field(default_factory=dict[str, set[str]])

    async def ping(self) -> bool:
        """返回缓存连通状态。"""
        return True

    async def get(self, key: str) -> str | None:
        """按文本键读取缓存值。Args: key。"""
        return self.store.get(key)

    async def get_json(self, key: str) -> Any | None:
        """按键读取并解析结构化缓存值。Args: key。"""
        raw = self.store.get(key)
        if raw is None:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return None

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """将结构化值写入指定缓存键并记录有效期。Args: key, value, ttl_s。"""
        self.store[key] = json.dumps(value, ensure_ascii=False)
        self.ttl_s[key] = ttl_s

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """仅在键不存在时写入值并记录有效期。Args: key, value, ttl_s。"""
        if key in self.store:
            return False
        self.store[key] = value
        self.ttl_s[key] = ttl_s
        return True

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """仅在当前值与期望值一致时续期并可选替换。

        Args: key, value, ttl_s, replacement。
        """
        if self.store.get(key) != value:
            return False
        if replacement is not None:
            self.store[key] = replacement
        self.ttl_s[key] = ttl_s
        return True

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """仅在当前值与期望值一致时删除主键及关联键。

        Args: key, value, related_key。
        """
        if self.store.get(key) != value:
            return False
        keys = (key,) if related_key is None else (key, related_key)
        for owned_key in keys:
            self.store.pop(owned_key, None)
            self.ttl_s.pop(owned_key, None)
        return True

    async def delete(self, key: str) -> None:
        """删除指定键及其关联集合内容。Args: key。"""
        self.store.pop(key, None)
        self.ttl_s.pop(key, None)
        self.sets.pop(key, None)

    async def add_to_set(self, key: str, *members: str) -> None:
        """向指定集合键添加成员。Args: key, members。"""
        self.sets.setdefault(key, set()).update(members)

    async def pop_set(self, key: str, *, count: int = 100) -> list[str]:
        """从指定集合键原子弹出至多指定数量的成员。Args: key, count。"""
        if count <= 0:
            return []
        members = self.sets.get(key)
        if not members:
            return []
        popped = sorted(members)[:count]
        members.difference_update(popped)
        if not members:
            self.sets.pop(key, None)
        return popped

    async def exists(self, key: str) -> bool:
        """判断指定键是否存在。Args: key。"""
        return key in self.store or key in self.sets

    async def incr_in_window(self, key: str, *, window_s: int) -> int:
        """在时间窗口内对指定计数键递增并返回当前值。Args: key, window_s。"""
        count = int(self.store.get(key, "0")) + 1
        self.store[key] = str(count)
        self.ttl_s.setdefault(key, window_s)
        return count

    async def close(self) -> None:
        """关闭替身并清空已存储内容。"""
        self.store.clear()
        self.ttl_s.clear()
        self.sets.clear()


@dataclass
class UnavailableCache:
    """模拟缓存依赖不可达的测试替身。"""

    async def ping(self) -> bool:
        """始终返回不可用状态。"""
        return False

    async def get(self, key: str) -> str | None:
        """模拟读取失败并抛出依赖不可用异常。Args: key。"""
        raise self._error()

    async def get_json(self, key: str) -> Any | None:
        """模拟读取结构化值失败并抛出依赖不可用异常。Args: key。"""
        raise self._error()

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """模拟写入结构化值失败。Args: key, value, ttl_s。"""
        raise self._error()

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """模拟条件写入失败。Args: key, value, ttl_s。"""
        raise self._error()

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """模拟归属续期失败。Args: key, value, ttl_s, replacement。"""
        del key, value, ttl_s, replacement
        raise self._error()

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """模拟归属删除失败。Args: key, value, related_key。"""
        raise self._error()

    async def delete(self, key: str) -> None:
        """模拟删除键失败并抛出依赖不可用异常。Args: key。"""
        raise self._error()

    async def add_to_set(self, key: str, *members: str) -> None:
        """模拟集合写入失败。Args: key, members。"""
        raise self._error()

    async def pop_set(self, key: str, *, count: int = 100) -> list[str]:
        """模拟集合弹出失败。Args: key, count。"""
        del key, count
        raise self._error()

    async def exists(self, key: str) -> bool:
        """模拟存在性查询失败并抛出依赖不可用异常。Args: key。"""
        raise self._error()

    async def incr_in_window(self, key: str, *, window_s: int) -> int:
        """模拟窗口计数递增失败。Args: key, window_s。"""
        raise self._error()

    async def close(self) -> None:
        """执行空操作关闭。"""
        return None  # noqa: RET501

    @staticmethod
    def _error() -> DependencyUnavailable:
        """构造统一的缓存依赖不可用异常。"""
        return DependencyUnavailable(
            "缓存服务暂时不可用", context={"dependency": "redis"}
        )
