"""定义缓存客户端的最小公开协议。"""

from typing import Any, Protocol


class CacheLike(Protocol):
    """约束缓存客户端及测试替身的公开方法契约。"""

    async def ping(self) -> bool:
        """检测缓存服务连通性并返回是否可达。"""
        ...

    async def get(self, key: str) -> str | None:
        """读取指定键对应的字符串值。

        Args: key。
        """
        ...

    async def get_json(self, key: str) -> Any | None:
        """读取并解析指定键对应的对象值。

        Args: key。
        """
        ...

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """写入带过期时间的序列化对象值。

        Args: key, value, ttl_s。
        """
        ...

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """仅当键不存在时写入值并设置过期时间。

        Args: key, value, ttl_s。
        """
        ...

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """仅在当前值匹配持有者时续期并可选替换值。

        Args: key, value, ttl_s, replacement。
        """
        ...

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """仅在当前值匹配持有者时删除键及其关联键。

        Args: key, value, related_key。
        """
        ...

    async def delete(self, key: str) -> None:
        """删除指定键。

        Args: key。
        """
        ...

    async def add_to_set(self, key: str, *members: str) -> None:
        """向指定集合键添加一个或多个不重复成员。

        Args: key, members。
        """
        ...

    async def pop_set(self, key: str, *, count: int = 100) -> list[str]:
        """从指定集合键原子弹出至多指定数量的成员。

        Args: key, count。
        """
        ...

    async def exists(self, key: str) -> bool:
        """判断指定键是否存在。

        Args: key。
        """
        ...

    async def incr_in_window(self, key: str, *, window_s: int) -> int:
        """在指定时间窗口内对键执行自增并返回当前计数。

        Args: key, window_s。
        """
        ...

    async def close(self) -> None:
        """关闭缓存客户端并释放连接资源。"""
        ...
