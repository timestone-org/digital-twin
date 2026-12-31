"""按档位与用途维护的断路器映射表。"""

from collections.abc import Callable, Iterator, Mapping

from lib.resilience import CircuitBreaker

BreakerKey = tuple[str, str]  # 断路器键：(档位名, 用途档)


class BreakerBook(Mapping[BreakerKey, CircuitBreaker]):
    """按档位与用途获取断路器的映射容器。"""

    def __init__(self, make: Callable[[str, str], CircuitBreaker]) -> None:
        """初始化断路器映射容器。

        Args: make。
        """
        self._make = make
        self._found: dict[BreakerKey, CircuitBreaker] = {}

    def __getitem__(self, key: BreakerKey) -> CircuitBreaker:
        """获取指定键对应的断路器，不存在时按工厂创建。

        Args: key。
        """
        found = self._found.get(key)
        if found is None:
            found = self._make(*key)
            self._found[key] = found
        return found

    def __iter__(self) -> Iterator[BreakerKey]:
        """迭代已创建的断路器键。"""
        return iter(self._found)

    def __len__(self) -> int:
        """返回已创建的断路器数量。"""
        return len(self._found)
