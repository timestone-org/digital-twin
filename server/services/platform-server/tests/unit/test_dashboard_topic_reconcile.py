"""校验大屏主题对账器的声明、注销、容错跳过与计数契约。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field

from platform_server.apps.dashboard.catalog import DASHBOARD_VIEW
from platform_server.apps.dashboard.services import TopicReconciler
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME,
    topic_of,
)
from unit.publish_fakes import FakeRealtime

FIRST = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a1")  # 第一张测试大屏 ID
SECOND = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a2")  # 第二张测试大屏 ID


@dataclass
class FakeDashboardIndex:
    """提供预设大屏 ID 列表的测试替身。"""

    ids: list[uuid.UUID] = field(default_factory=list[uuid.UUID])

    async def live_ids(self) -> list[uuid.UUID]:
        """返回当前存在的大屏 ID 列表。"""
        return list(self.ids)


def build_reconciler(
    dashboards: Sequence[uuid.UUID], realtime: FakeRealtime
) -> TopicReconciler:
    """装配大屏主题对账器。

    Args: dashboards, realtime。
    """
    return TopicReconciler(
        dashboards=FakeDashboardIndex(list(dashboards)), realtime=realtime
    )


async def test_a_dashboard_without_a_topic_gets_one_declared() -> None:
    """验证缺失主题的大屏会被声明注册。"""
    realtime = FakeRealtime()
    declared, revoked = await build_reconciler([FIRST], realtime).reconcile()
    assert realtime.declared == [
        (topic_of(FIRST), DASHBOARD_VIEW, PUBLISHER_NAME)
    ]
    assert (declared, revoked) == (1, 0)


async def test_a_topic_whose_dashboard_is_gone_is_revoked() -> None:
    """验证对应大屏已不存在的主题会被注销。"""
    realtime = FakeRealtime(known_topics=[topic_of(FIRST), topic_of(SECOND)])
    declared, revoked = await build_reconciler([FIRST], realtime).reconcile()
    assert realtime.revoked == [topic_of(SECOND)]
    assert (declared, revoked) == (0, 1)


async def test_an_already_declared_topic_is_left_alone() -> None:
    """验证已存在且有效的主题不会被重复声明或注销。"""
    realtime = FakeRealtime(known_topics=[topic_of(FIRST)])
    declared, revoked = await build_reconciler([FIRST], realtime).reconcile()
    assert realtime.declared == []
    assert (declared, revoked) == (0, 0)


async def test_an_unreachable_hub_revokes_nothing() -> None:
    """验证实时中心不可达时不注销任何已有主题。"""
    realtime = FakeRealtime(known_topics=[topic_of(SECOND)], is_reachable=False)
    declared, revoked = await build_reconciler([FIRST], realtime).reconcile()
    assert realtime.revoked == []
    assert (declared, revoked) == (0, 0)


async def test_an_unanswered_list_skips_the_round_instead_of_declaring() -> (
    None
):
    """验证无法获取主题列表时跳过本轮对账且不发起声明。"""
    realtime = FakeRealtime(is_reachable=False)
    assert await build_reconciler([FIRST], realtime).reconcile() == (0, 0)
    assert realtime.declared == []


async def test_a_skipped_round_is_made_up_once_the_list_answers_again() -> None:
    """验证实时中心恢复可达后下一轮会补齐差异。"""
    realtime = FakeRealtime(known_topics=[topic_of(SECOND)], is_reachable=False)
    reconciler = build_reconciler([FIRST], realtime)
    await reconciler.reconcile()
    realtime.is_reachable = True
    assert await reconciler.reconcile() == (1, 1)
    assert realtime.known_topics == [topic_of(FIRST)]


async def test_a_failed_declare_is_not_counted_as_declared() -> None:
    """验证声明失败的主题不计入已声明计数。"""
    realtime = FakeRealtime(is_reachable=False, is_listable_when_down=True)
    declared, _revoked = await build_reconciler([FIRST], realtime).reconcile()
    assert realtime.declared == [
        (topic_of(FIRST), DASHBOARD_VIEW, PUBLISHER_NAME)
    ]
    assert declared == 0
