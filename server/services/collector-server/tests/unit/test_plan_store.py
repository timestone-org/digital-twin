"""验证采集计划存储的版本比对、失败清空与连续失败计数契约。"""

from typing import Any

from collector_server.apps.collect.errors import PlanUnavailable
from collector_server.apps.collect.plan.store import PlanStore


class ScriptedFetcher:
    """按脚本轮流给出计划或抛错。"""

    def __init__(self, script: list[Any]) -> None:
        """初始化脚本化的计划获取器。Args: script。"""
        self.script = script
        self.calls = 0

    async def fetch(self) -> Any:
        """按脚本顺序返回计划或抛出预设异常。"""
        self.calls += 1
        step = self.script[min(self.calls - 1, len(self.script) - 1)]
        if isinstance(step, Exception):
            raise step
        return step


async def test_a_store_that_never_fetched_has_no_plan() -> None:
    """验证未拉取过计划时当前计划为空。"""
    store = PlanStore(fetcher=ScriptedFetcher([]))
    assert store.current is None


async def test_the_first_plan_always_counts_as_a_change(
    build_plan: Any,
) -> None:
    """验证首次拉取计划视为发生变更。Args: build_plan。"""
    store = PlanStore(fetcher=ScriptedFetcher([build_plan()]))
    assert await store.refresh() is True
    assert store.current is not None


async def test_the_same_version_is_not_a_change(build_plan: Any) -> None:
    """验证相同版本重复拉取不视为变更。Args: build_plan。"""
    store = PlanStore(fetcher=ScriptedFetcher([build_plan(), build_plan()]))
    await store.refresh()
    assert await store.refresh() is False


async def test_a_new_version_is_a_change(build_plan: Any) -> None:
    """验证新版本计划视为发生变更并更新当前值。Args: build_plan。"""
    store = PlanStore(
        fetcher=ScriptedFetcher([build_plan(), build_plan(version="v2")])
    )
    await store.refresh()
    assert await store.refresh() is True
    assert store.current is not None
    assert store.current.version == "v2"


async def test_a_failed_fetch_invalidates_the_plan_that_was_running(
    build_plan: Any,
) -> None:
    """验证拉取失败会清空已缓存的旧计划。Args: build_plan。"""
    store = PlanStore(
        fetcher=ScriptedFetcher([build_plan(), PlanUnavailable("拉不到")])
    )
    await store.refresh()
    assert await store.refresh() is True
    assert store.current is None


async def test_failures_are_counted_until_one_succeeds(build_plan: Any) -> None:
    """验证连续失败次数累加并在成功后清零。Args: build_plan。"""
    store = PlanStore(
        fetcher=ScriptedFetcher(
            [PlanUnavailable("一"), PlanUnavailable("二"), build_plan()]
        )
    )
    await store.refresh()
    await store.refresh()
    assert store.consecutive_failures == 2
    await store.refresh()
    assert store.consecutive_failures == 0


async def test_a_store_that_never_succeeded_stays_empty() -> None:
    """验证持续拉取失败时当前计划保持为空。"""
    store = PlanStore(fetcher=ScriptedFetcher([PlanUnavailable("拉不到")]))
    await store.refresh()
    assert store.current is None
