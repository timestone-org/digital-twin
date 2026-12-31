"""验证断路器的开闭状态流转、冷却探测及异常提示契约。

状态口径见 runtime-resilience §4.3。
"""

import pytest

from lib.resilience import BreakerOpen, CircuitBreaker
from lib.testing.clock import FrozenClock

THRESHOLD = 3  # 触发断开的连续失败阈值
RESET_AFTER_S = 30.0  # 断路器冷却时长（秒）


def _breaker(clock: FrozenClock) -> CircuitBreaker:
    """构造绑定指定时钟的测试用断路器。

    Args: clock。
    """
    return CircuitBreaker(
        name="upstream",
        failure_threshold=THRESHOLD,
        reset_after_s=RESET_AFTER_S,
        clock=clock,
    )


def test_a_fresh_breaker_lets_calls_through() -> None:
    """验证新建断路器处于闭合状态并允许调用。"""
    breaker = _breaker(FrozenClock())
    assert breaker.state == "closed"
    assert breaker.acquire()[0] is True


def test_failures_below_the_threshold_do_not_open_it() -> None:
    """验证失败次数未达阈值时断路器保持闭合。"""
    breaker = _breaker(FrozenClock())
    for _ in range(THRESHOLD - 1):
        breaker.record_failure()
    assert breaker.state == "closed"
    assert breaker.acquire()[0] is True


def test_reaching_the_threshold_opens_it() -> None:
    """验证连续失败达到阈值时断路器打开并拒绝调用。"""
    breaker = _breaker(FrozenClock())
    for _ in range(THRESHOLD):
        breaker.record_failure()
    assert breaker.state == "open"
    assert breaker.acquire()[0] is False


def test_a_success_resets_the_failure_run() -> None:
    """验证成功调用会重置连续失败计数。"""
    breaker = _breaker(FrozenClock())
    breaker.record_failure()
    breaker.record_failure()
    breaker.record_success()
    breaker.record_failure()
    assert breaker.state == "closed"


def test_it_stays_open_until_the_cooldown_elapses() -> None:
    """验证冷却期未满时断路器保持打开状态。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S - 1)
    assert breaker.state == "open"
    assert breaker.acquire()[0] is False


def test_the_cooldown_turns_it_half_open() -> None:
    """验证冷却期结束后断路器转为半开状态。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    assert breaker.state == "half_open"


def test_half_open_lets_exactly_one_probe_through() -> None:
    """验证半开状态下仅允许一次探测调用通过。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    assert breaker.acquire()[0] is True
    assert breaker.acquire()[0] is False
    assert breaker.acquire()[0] is False


def test_a_probe_that_succeeds_closes_it() -> None:
    """验证探测成功后断路器恢复闭合状态。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    assert breaker.acquire()[0] is True
    breaker.record_success()
    assert breaker.state == "closed"
    assert breaker.acquire()[0] is True


def test_a_probe_that_fails_reopens_it_without_waiting_for_the_threshold() -> (
    None
):
    """验证探测失败后断路器立即重新打开。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    assert breaker.acquire()[0] is True
    breaker.record_failure()
    assert breaker.state == "open"
    assert breaker.acquire()[0] is False


def test_a_reopened_breaker_starts_a_fresh_cooldown() -> None:
    """验证重新打开的断路器重新计算冷却期。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    assert breaker.acquire()[0] is True
    breaker.record_failure()
    clock.advance(RESET_AFTER_S - 1)
    assert breaker.state == "open"
    clock.advance(1)
    assert breaker.state == "half_open"


def test_guard_raises_while_open() -> None:
    """验证断路器打开时守卫方法抛出断开异常。"""
    breaker = _breaker(FrozenClock())
    for _ in range(THRESHOLD):
        breaker.record_failure()
    with pytest.raises(BreakerOpen):
        breaker.guard()


def test_guard_is_silent_while_closed() -> None:
    """验证断路器闭合时守卫方法正常放行。"""
    breaker = _breaker(FrozenClock())
    breaker.guard()
    assert breaker.state == "closed"


def test_the_open_error_names_the_downstream_but_carries_no_detail() -> None:
    """验证断开异常包含下游名称但不泄露内部细节。"""
    breaker = _breaker(FrozenClock())
    for _ in range(THRESHOLD):
        breaker.record_failure("连接被拒")
    with pytest.raises(BreakerOpen) as error:
        breaker.guard()
    assert "upstream" in str(error.value)
    assert "连接被拒" not in str(error.value)


def _half_open_with_probe_out(clock: FrozenClock) -> CircuitBreaker:
    """构造已发出探测调用的半开断路器。

    Args: clock。
    """
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    assert breaker.acquire()[0] is True
    return breaker


def test_a_probe_that_never_reports_back_expires_after_a_cooldown() -> None:
    """验证未归还的探测在冷却期后过期并允许重新探测。"""
    clock = FrozenClock()
    breaker = _half_open_with_probe_out(clock)
    clock.advance(RESET_AFTER_S - 1)
    assert breaker.acquire()[0] is False
    clock.advance(1)
    assert breaker.acquire()[0] is True
    assert breaker.acquire()[0] is False


def test_a_released_probe_lets_the_next_call_probe() -> None:
    """验证显式释放探测后可发起下一次探测调用。"""
    clock = FrozenClock()
    breaker = _half_open_with_probe_out(clock)
    breaker.release_probe()
    assert breaker.state == "half_open"
    assert breaker.acquire()[0] is True
    assert breaker.acquire()[0] is False


def test_release_probe_leaves_the_closed_failure_run_alone() -> None:
    """验证闭合状态下释放探测不影响已有失败计数。"""
    breaker = _breaker(FrozenClock())
    for _ in range(THRESHOLD - 1):
        breaker.record_failure()
    breaker.release_probe()
    breaker.record_failure()
    assert breaker.state == "open"


def test_guard_returns_probe_token_in_half_open_and_none_when_closed() -> None:
    """验证守卫在闭合时返回空并在半开时返回唯一探测令牌。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    assert breaker.guard() is None
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    first_token = breaker.guard()
    assert isinstance(first_token, int)
    breaker.release_probe(first_token)
    second_token = breaker.guard()
    assert isinstance(second_token, int)
    assert second_token != first_token


def test_stale_probe_token_does_not_clear_newer_active_probe() -> None:
    """验证过期的旧探测令牌不会释放新的活跃探测。"""
    clock = FrozenClock()
    breaker = _breaker(clock)
    for _ in range(THRESHOLD):
        breaker.record_failure()
    clock.advance(RESET_AFTER_S)
    expired_token = breaker.guard()
    assert expired_token is not None
    clock.advance(RESET_AFTER_S)
    active_token = breaker.guard()
    assert active_token is not None
    assert active_token != expired_token
    breaker.release_probe(expired_token)
    assert breaker.acquire()[0] is False
    breaker.release_probe(active_token)
    assert breaker.acquire()[0] is True
