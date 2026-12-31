"""验证采集主题对账的声明、注销与不可达降级契约。"""

import uuid
from dataclasses import dataclass, field

from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.services.topic_reconcile import (
    CollectTopicReconciler,
)
from platform_server.apps.collect.services.topics import (
    PUBLISHER_NAME,
    topic_of,
)
from unit.publish_fakes import FakeRealtime

SOURCE_A = uuid.UUID("0199a000-0000-7000-8000-00000000000a")  # 测试数据源 A
SOURCE_B = uuid.UUID("0199a000-0000-7000-8000-00000000000b")  # 测试数据源 B


@dataclass
class FakeSourceIndex:
    """数据源清单。用例直接给 id。"""

    ids: list[uuid.UUID] = field(default_factory=list[uuid.UUID])

    async def live_ids(self) -> list[uuid.UUID]:
        """返回预置的数据源 ID 列表。"""
        return list(self.ids)


def build(
    *, ids: list[uuid.UUID], known: list[str], is_reachable: bool = True
) -> tuple[CollectTopicReconciler, FakeRealtime]:
    """构造测试用采集主题对账器与实时服务桩。

    Args: ids, known, is_reachable。
    """
    realtime = FakeRealtime(known_topics=list(known), is_reachable=is_reachable)
    reconciler = CollectTopicReconciler(
        sources=FakeSourceIndex(ids=ids), realtime=realtime
    )
    return reconciler, realtime


async def test_a_new_source_gets_its_topic_declared() -> None:
    """校验新增数据源会声明对应采集主题。"""
    reconciler, realtime = build(ids=[SOURCE_A], known=[])
    declared, _ = await reconciler.reconcile()
    assert declared == 1
    assert realtime.declared == [
        (topic_of(SOURCE_A), COLLECT_VIEW, PUBLISHER_NAME)
    ]


async def test_an_already_declared_topic_is_left_alone() -> None:
    """校验已存在的采集主题不会被重复声明或注销。"""
    reconciler, realtime = build(ids=[SOURCE_A], known=[topic_of(SOURCE_A)])
    declared, revoked = await reconciler.reconcile()
    assert (declared, revoked) == (0, 0)
    assert realtime.declared == []


async def test_a_deleted_source_has_its_topic_revoked() -> None:
    """校验已删除数据源的采集主题会被注销。"""
    reconciler, realtime = build(ids=[SOURCE_A], known=[topic_of(SOURCE_B)])
    _, revoked = await reconciler.reconcile()
    assert revoked == 1
    assert realtime.revoked == [topic_of(SOURCE_B)]


async def test_an_unreachable_hub_revokes_nothing() -> None:
    """校验实时服务不可达时不注销任何主题。"""
    reconciler, realtime = build(
        ids=[SOURCE_A], known=[topic_of(SOURCE_B)], is_reachable=False
    )
    _, revoked = await reconciler.reconcile()
    assert (revoked, realtime.revoked) == (0, [])


async def test_an_unanswered_list_skips_the_round_instead_of_declaring() -> (
    None
):
    """校验无法读取主题清单时跳过本轮声明。"""
    reconciler, realtime = build(ids=[SOURCE_A], known=[], is_reachable=False)
    assert await reconciler.reconcile() == (0, 0)
    assert realtime.declared == []


async def test_a_skipped_round_is_made_up_once_the_list_answers_again() -> None:
    """校验实时服务恢复后下一轮补齐缺失主题并清理冗余主题。"""
    reconciler, realtime = build(
        ids=[SOURCE_A], known=[topic_of(SOURCE_B)], is_reachable=False
    )
    await reconciler.reconcile()
    realtime.is_reachable = True
    assert await reconciler.reconcile() == (1, 1)
    assert realtime.known_topics == [topic_of(SOURCE_A)]


async def test_a_disabled_source_still_keeps_its_topic() -> None:
    """校验清单中所有数据源均保留并声明采集主题。"""
    reconciler, _ = build(ids=[SOURCE_A, SOURCE_B], known=[])
    declared, _ = await reconciler.reconcile()
    assert declared == 2
