"""提供面向下游依赖的断路保护能力，在连续故障期间阻断请求并在冷却后允许探测恢复。"""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from lib.utils.timeutils import Clock, utcnow

BreakerState = Literal["closed", "open", "half_open"]

_logger = get_logger("lib.resilience.breaker")


class BreakerOpen(DependencyUnavailable):
    """表示断路器处于打开状态，当前请求已被阻断未发出。"""


@dataclass
class CircuitBreaker:
    """面向单个下游依赖的断路器，负责记录调用结果并控制放行与恢复探测。"""

    name: str
    failure_threshold: int = 5
    reset_after_s: float = 30.0
    clock: Clock = utcnow

    _state: BreakerState = field(default="closed", init=False)
    _failures: int = field(default=0, init=False)
    _opened_at: datetime | None = field(default=None, init=False)
    _is_probing: bool = field(default=False, init=False)
    _probe_started_at: datetime | None = field(default=None, init=False)
    _probe_token: int | None = field(default=None, init=False)
    _next_probe_token: int = field(default=0, init=False)

    @property
    def state(self) -> BreakerState:
        """返回断路器当前对外状态。"""
        self._settle()
        return self._state

    def acquire(self) -> tuple[bool, int | None]:
        """申请一次调用放行资格，并在探测放行时返回归属令牌。"""
        self._settle()
        if self._state == "closed":
            return True, None
        if self._state != "half_open":
            return False, None
        if self._is_probing and not self._probe_expired():
            return False, None
        if self._is_probing:
            _logger.warning(
                "breaker_probe_expired",
                "探测迟迟没有回报，当它丢了再放一个",
                breaker=self.name,
            )
        self._is_probing = True
        self._probe_started_at = self.clock()
        self._next_probe_token += 1
        self._probe_token = self._next_probe_token
        return True, self._probe_token

    def allow(self) -> bool:
        """返回本次调用是否允许发往目标依赖。"""
        allowed, _ = self.acquire()
        return allowed

    def release_probe(self, token: int | None = None) -> None:
        """归还尚未产生结论的探测资格，不影响连续失败统计。

        Args: token。
        """
        if token is not None and token != self._probe_token:
            return
        self._is_probing = False
        self._probe_started_at = None
        self._probe_token = None

    def guard(self) -> int | None:
        """校验本次调用是否允许发出，阻断时抛出断路异常。"""
        allowed, token = self.acquire()
        if not allowed:
            raise BreakerOpen(f"{self.name} 暂时不可用")
        return token

    def record_success(self) -> None:
        """记录一次成功的下游调用结果。"""
        was_open = self._state != "closed"
        self._state = "closed"
        self._failures = 0
        self._opened_at = None
        self.release_probe()
        if was_open:
            _logger.info(
                "breaker_closed", "下游恢复，断路器合上", breaker=self.name
            )

    def record_failure(self, reason: str = "") -> None:
        """记录一次失败的下游调用结果。

        Args: reason。
        """
        is_probe = self._state == "half_open"
        self.release_probe()
        self._failures += 1
        if is_probe or self._failures >= self.failure_threshold:
            self._open(reason)

    def _open(self, reason: str) -> None:
        """将断路器切换为阻断状态并记录触发原因。

        Args: reason。
        """
        self._state = "open"
        self._opened_at = self.clock()
        _logger.warning(
            "breaker_opened",
            "连续失败达到阈值，断路器打开",
            breaker=self.name,
            failures=self._failures,
            reset_after_s=self.reset_after_s,
            reason=reason,
        )

    def _probe_expired(self) -> bool:
        """判断当前探测资格是否已超过等待期限。"""
        if self._probe_started_at is None:
            return True
        elapsed = (self.clock() - self._probe_started_at).total_seconds()
        return elapsed >= self.reset_after_s

    def _settle(self) -> None:
        """按当前时间刷新断路器的可用状态。"""
        if self._state != "open" or self._opened_at is None:
            return
        elapsed = (self.clock() - self._opened_at).total_seconds()
        if elapsed < self.reset_after_s:
            return
        self._state = "half_open"
        self.release_probe()
        _logger.info(
            "breaker_half_open", "冷却结束，放一个探测", breaker=self.name
        )
