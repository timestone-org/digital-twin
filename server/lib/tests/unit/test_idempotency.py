"""验证幂等键存储契约：同键重放、失败处理、并发冲突与命名空间隔离。"""

import asyncio
import uuid
from typing import Any

import pytest
from pydantic import BaseModel

from lib import idempotency as idempotency_module
from lib.errors import (
    AppError,
    Conflict,
    DependencyUnavailable,
    ValidationFailed,
)
from lib.idempotency import (
    CLAIM_TTL_S,
    MAX_IDEMPOTENCY_KEY_LENGTH,
    RESULT_TTL_S,
    IdempotencyStore,
    normalize_idempotency_key,
)
from lib.testing import InMemoryCache

CALLER = uuid.UUID("0192f0c0-0000-7000-8000-0000000000aa")  # 默认测试调用者
NAMESPACE = "svc"  # 默认测试命名空间


def build_store() -> IdempotencyStore:
    """构造基于内存缓存的幂等存储实例。"""
    return IdempotencyStore(cache=InMemoryCache(), namespace=NAMESPACE)


class Result(BaseModel):
    """测试用的最小响应体模型。"""

    value: int


async def test_lookup_only_reads_an_existing_result() -> None:
    """验证结果查询仅读取已存在的幂等记录且按端点隔离。"""
    store = build_store()
    missing = await store.lookup_result(
        endpoint="create", key="k1", caller=CALLER, model=Result
    )
    assert missing is None

    async def action() -> Result:
        """返回固定测试结果。"""
        return Result(value=17)

    await store.run_once(
        endpoint="create", key="k1", caller=CALLER, model=Result, action=action
    )
    cached = await store.lookup_result(
        endpoint="create", key="k1", caller=CALLER, model=Result
    )
    other = await store.lookup_result(
        endpoint="other", key="k1", caller=CALLER, model=Result
    )
    assert cached == Result(value=17)
    assert other is None


async def test_without_a_key_every_call_runs() -> None:
    """验证未提供幂等键时每次调用都会实际执行。"""
    store = build_store()
    calls: list[int] = []

    async def action() -> Result:
        """记录调用次数并返回序号结果。"""
        calls.append(1)
        return Result(value=len(calls))

    first = await store.run_once(
        endpoint="create", key=None, caller=CALLER, model=Result, action=action
    )
    second = await store.run_once(
        endpoint="create", key=None, caller=CALLER, model=Result, action=action
    )
    assert (first.value, second.value) == (1, 2)


async def test_the_same_key_replays_the_first_result() -> None:
    """验证相同幂等键重复调用时直接重放首次结果。"""
    store = build_store()
    calls: list[int] = []

    async def action() -> Result:
        """记录调用次数并返回序号结果。"""
        calls.append(1)
        return Result(value=len(calls))

    first = await store.run_once(
        endpoint="create", key="k1", caller=CALLER, model=Result, action=action
    )
    second = await store.run_once(
        endpoint="create", key="k1", caller=CALLER, model=Result, action=action
    )
    assert (first.value, second.value, len(calls)) == (1, 1, 1)


async def test_a_different_caller_does_not_share_the_key() -> None:
    """验证不同调用者不会共享相同的幂等键结果。"""
    store = build_store()
    other = uuid.UUID("0192f0c0-0000-7000-8000-0000000000bb")

    async def action() -> Result:
        """返回首个调用者的结果。"""
        return Result(value=7)

    await store.run_once(
        endpoint="create", key="k1", caller=CALLER, model=Result, action=action
    )
    calls: list[int] = []

    async def counted() -> Result:
        """记录调用次数并返回第二个调用者的结果。"""
        calls.append(1)
        return Result(value=9)

    result = await store.run_once(
        endpoint="create", key="k1", caller=other, model=Result, action=counted
    )
    assert (result.value, len(calls)) == (9, 1)


async def test_a_failed_call_lets_the_same_key_be_retried() -> None:
    """验证执行失败后同一幂等键允许重试。"""
    store = build_store()

    async def failing() -> Result:
        """模拟执行失败并抛出异常。"""
        raise RuntimeError("下游抖了一下")

    with pytest.raises(RuntimeError):
        await store.run_once(
            endpoint="create",
            key="k1",
            caller=CALLER,
            model=Result,
            action=failing,
        )

    async def succeeding() -> Result:
        """模拟重试后成功返回结果。"""
        return Result(value=3)

    result = await store.run_once(
        endpoint="create",
        key="k1",
        caller=CALLER,
        model=Result,
        action=succeeding,
    )
    assert result.value == 3


async def test_a_key_still_in_flight_conflicts() -> None:
    """验证幂等键仍处于处理中状态时重复请求会触发冲突。"""
    store = build_store()
    await store._claim(endpoint="create", key="k1", caller=CALLER)

    async def action() -> Result:
        """返回测试结果。"""
        return Result(value=1)

    with pytest.raises(Conflict):
        await store.run_once(
            endpoint="create",
            key="k1",
            caller=CALLER,
            model=Result,
            action=action,
        )


async def test_two_namespaces_do_not_replay_each_other() -> None:
    """验证共享缓存时不同命名空间的相同幂等键互不串用。"""
    cache = InMemoryCache()
    first = IdempotencyStore(cache=cache, namespace="one")
    second = IdempotencyStore(cache=cache, namespace="two")
    calls: list[int] = []

    async def action() -> Result:
        """记录调用次数并返回序号结果。"""
        calls.append(1)
        return Result(value=len(calls))

    started = await first.run_once(
        endpoint="e", key="k", caller=CALLER, model=Result, action=action
    )
    other = await second.run_once(
        endpoint="e", key="k", caller=CALLER, model=Result, action=action
    )
    assert (started.value, other.value) == (1, 2)


class _ResultStoreDown(InMemoryCache):
    """模拟写入结果阶段缓存不可用的测试替身。"""

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """模拟保存结果时抛出依赖不可用异常。Args: key, value, ttl_s。"""
        del key, value, ttl_s
        raise DependencyUnavailable("缓存暂时不可用")


async def test_a_failed_result_store_still_reports_the_action_succeeded() -> (
    None
):
    """验证动作完成后若结果缓存写入失败仍返回动作结果。"""
    store = IdempotencyStore(cache=_ResultStoreDown(), namespace=NAMESPACE)
    calls: list[int] = []

    async def action() -> Result:
        """记录调用次数并返回固定结果。"""
        calls.append(1)
        return Result(value=7)

    got = await store.run_once(
        endpoint="write", key="k1", caller=CALLER, model=Result, action=action
    )
    assert got == Result(value=7)
    assert calls == [1]


class _OutcomeUnknown(AppError):
    """表示执行结果未知的测试应用异常。"""

    is_outcome_unknown = True


async def test_an_unconfirmed_result_keeps_the_key_for_the_result_ttl() -> None:
    """验证未确认结果的失败会按结果有效期保留幂等键占位。"""
    cache = InMemoryCache()
    store = IdempotencyStore(cache=cache, namespace=NAMESPACE)
    requests: list[int] = []

    async def perform() -> Result:
        """记录请求并抛出结果未知异常。"""
        requests.append(1)
        raise _OutcomeUnknown("下游结果未知")

    with pytest.raises(_OutcomeUnknown, match="下游结果未知"):
        await store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=perform,
        )
    with pytest.raises(Conflict, match="未确认"):
        await store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=perform,
        )
    assert requests == [1]
    assert list(cache.ttl_s.values()) == [RESULT_TTL_S]


class _RetentionUnavailable(InMemoryCache):
    """模拟无法延长占位有效期的测试缓存替身。"""

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """模拟续期失败并抛出依赖不可用异常。

        Args: key, value, ttl_s, replacement。
        """
        del key, value, ttl_s, replacement
        raise DependencyUnavailable("缓存暂时不可用")


async def test_failed_retention_still_preserves_the_initial_reservation() -> (
    None
):
    """验证延长占位有效期失败时仍保留初始占位并拒绝重复执行。"""
    cache = _RetentionUnavailable()
    store = IdempotencyStore(cache=cache, namespace=NAMESPACE)
    calls: list[bool] = []

    async def perform() -> Result:
        """记录调用并抛出结果未知异常。"""
        calls.append(True)
        raise _OutcomeUnknown("下游结果未知")

    with pytest.raises(_OutcomeUnknown):
        await store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=perform,
        )
    with pytest.raises(Conflict):
        await store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=perform,
        )
    assert calls == [True]


@pytest.mark.parametrize(
    "should_protect", [False, True], ids=["default", "full"]
)
async def test_cancellation_keeps_the_reserved_ttl(
    should_protect: bool,
) -> None:
    """验证任务被取消时幂等键仍保持对应的预留有效期。Args: should_protect。"""
    cache = InMemoryCache()
    store = IdempotencyStore(
        cache=cache,
        namespace=NAMESPACE,
        should_reserve_full_window=should_protect,
    )
    entered = asyncio.Event()

    async def wait_for_result() -> Result:
        """标记进入执行状态后持续等待取消。"""
        entered.set()
        await asyncio.Event().wait()
        raise AssertionError("取消后不会进入成功路径")

    pending = asyncio.create_task(
        store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=wait_for_result,
        )
    )
    try:
        await asyncio.wait_for(entered.wait(), timeout=1)
        ttl_s = RESULT_TTL_S if should_protect else CLAIM_TTL_S
        assert list(cache.ttl_s.values()) == [ttl_s]
    finally:
        pending.cancel()
        with pytest.raises(asyncio.CancelledError):
            await pending
    assert list(cache.ttl_s.values()) == [ttl_s]


async def test_full_window_keeps_an_unexpected_failure() -> None:
    """验证全窗口保护模式下未预期异常会保留占位以防重复执行。"""
    cache = InMemoryCache()
    store = IdempotencyStore(
        cache=cache, namespace=NAMESPACE, should_reserve_full_window=True
    )

    async def action() -> Result:
        """模拟执行过程中抛出未预期异常。"""
        raise RuntimeError("假设备处理中的意外错误")

    with pytest.raises(RuntimeError, match="意外错误"):
        await store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=action,
        )
    with pytest.raises(Conflict, match="结果未确认"):
        await store.run_once(
            endpoint="write",
            key="k1",
            caller=CALLER,
            model=Result,
            action=action,
        )
    assert list(cache.ttl_s.values()) == [RESULT_TTL_S]


async def test_long_reservation_releases_confirmed_failures() -> None:
    """验证长预留窗口在明确未完成失败后会释放占位并允许重试。"""
    cache = InMemoryCache()
    store = IdempotencyStore.for_database_writes(cache, NAMESPACE)
    attempts = []

    async def write() -> Result:
        """首次调用抛出确定性失败，第二次返回成功结果。"""
        attempts.append(1)
        assert list(cache.ttl_s.values()) == [RESULT_TTL_S]
        if len(attempts) == 1:
            raise ValueError("明确未完成")
        return Result(value=1)

    with pytest.raises(ValueError, match="明确未完成"):
        await store.run_once(
            endpoint="create",
            key="k",
            caller=CALLER,
            model=Result,
            action=write,
        )
    result = await store.run_once(
        endpoint="create", key="k", caller=CALLER, model=Result, action=write
    )
    assert result.value == 1


def test_nonpositive_claim_lifetime_is_rejected() -> None:
    """验证非正数占位有效期会被拒绝。"""
    with pytest.raises(ValueError, match="正数"):
        IdempotencyStore(
            cache=InMemoryCache(), namespace=NAMESPACE, claim_ttl_s=0
        )


class _FlakyDeleteCache(InMemoryCache):
    """模拟释放占位时删除失败的测试缓存替身。"""

    async def delete_if_owner(self, key: str, value: str) -> bool:
        """模拟删除占位时抛出依赖不可用异常。Args: key, value。"""
        del key, value
        raise DependencyUnavailable("缓存瞬时不可用")


async def test_claim_release_cache_failure_preserves_original_error() -> None:
    """验证释放占位时发生缓存异常不会覆盖原始业务异常。"""
    store = IdempotencyStore.for_database_writes(_FlakyDeleteCache(), NAMESPACE)

    async def failing() -> Result:
        """抛出参数校验失败异常。"""
        raise ValidationFailed("参数不合法")

    with pytest.raises(ValidationFailed, match="参数不合法"):
        await store.run_once(
            endpoint="create",
            key="k-release-fail",
            caller=CALLER,
            model=Result,
            action=failing,
        )


@pytest.mark.parametrize(
    "bad_key",
    ["", "   ", "\t\n", "a\x00b", "x" * (MAX_IDEMPOTENCY_KEY_LENGTH + 1)],
    ids=["empty", "spaces", "whitespace", "control-char", "overlong"],
)
async def test_invalid_idempotency_keys_are_rejected(bad_key: str) -> None:
    """验证非法幂等键在规范化与执行入口均会被拒绝。Args: bad_key。"""
    store = build_store()
    calls: list[int] = []

    async def action() -> Result:
        """记录调用次数并返回结果。"""
        calls.append(1)
        return Result(value=1)

    with pytest.raises(ValidationFailed):
        normalize_idempotency_key(bad_key)
    with pytest.raises(ValidationFailed):
        await store.run_once(
            endpoint="create",
            key=bad_key,
            caller=CALLER,
            model=Result,
            action=action,
        )
    assert calls == []


async def test_padded_idempotency_key_strips_surrounding_whitespace() -> None:
    """验证带首尾空白的幂等键会去除空白后与去空白键匹配。"""
    store = build_store()
    calls: list[int] = []

    async def action() -> Result:
        """记录调用次数并返回序号结果。"""
        calls.append(1)
        return Result(value=len(calls))

    first = await store.run_once(
        endpoint="create",
        key="  padded-key  ",
        caller=CALLER,
        model=Result,
        action=action,
    )
    second = await store.run_once(
        endpoint="create",
        key="padded-key",
        caller=CALLER,
        model=Result,
        action=action,
    )
    assert (first.value, second.value, calls) == (1, 1, [1])


async def test_run_once_normalizes_idempotency_key_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单次幂等执行仅对幂等键执行一次规整校验。

    Args: monkeypatch。
    """
    clean_calls: list[str] = []
    original = idempotency_module._clean_key

    def tracked(raw: str) -> str:
        """记录规整调用次数并委托规整函数。Args: raw。"""
        clean_calls.append(raw)
        return original(raw)

    monkeypatch.setattr(idempotency_module, "_clean_key", tracked)
    store = build_store()

    async def action() -> Result:
        """返回固定结果用于单次规整验证。"""
        return Result(value=42)

    result = await store.run_once(
        endpoint="create",
        key="  single-pass  ",
        caller=CALLER,
        model=Result,
        action=action,
    )
    assert result == Result(value=42)
    assert clean_calls == ["  single-pass  "]
