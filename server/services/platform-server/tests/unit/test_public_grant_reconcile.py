"""验证匿名授权对账与发布态及撤回态保持双向一致。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field

from platform_server.apps.dashboard.services.public_grants import (
    PublicGrantReconciler,
    ticket_fingerprint,
)
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME,
    topic_of,
)
from unit.publish_fakes import FakeRealtime

FIRST = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a1")  # 测试大屏一标识
SECOND = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a2")  # 测试大屏二标识
TOKEN = "tok-first"  # 测试公开令牌一
OTHER_TOKEN = "tok-second"  # 测试公开令牌二


@dataclass
class FakePublishedIndex:
    """提供固定公开大屏名单与令牌的假索引。"""

    rows: list[tuple[uuid.UUID, str]] = field(
        default_factory=list[tuple[uuid.UUID, str]]
    )

    async def published(self) -> list[tuple[uuid.UUID, str]]:
        """返回预设的公开大屏与令牌列表。"""
        return list(self.rows)


def build_reconciler(
    published: Sequence[tuple[uuid.UUID, str]], realtime: FakeRealtime
) -> PublicGrantReconciler:
    """构造使用固定公开名单的对账器。Args: published, realtime。"""
    return PublicGrantReconciler(
        dashboards=FakePublishedIndex(list(published)), realtime=realtime
    )


async def test_a_published_screen_gets_its_grant_declared() -> None:
    """验证已公开大屏会向通道登记对应授权。"""
    realtime = FakeRealtime()
    declared, revoked = await build_reconciler(
        [(FIRST, TOKEN)], realtime
    ).reconcile()
    assert realtime.granted == [
        (ticket_fingerprint(TOKEN), topic_of(FIRST), PUBLISHER_NAME)
    ]
    assert (declared, revoked) == (1, 0)


async def test_the_token_itself_never_leaves_this_service() -> None:
    """验证对账登记仅发送指纹而不传递原始令牌。"""
    realtime = FakeRealtime()
    await build_reconciler([(FIRST, TOKEN)], realtime).reconcile()
    assert TOKEN not in [item[0] for item in realtime.granted]


async def test_a_revoked_link_loses_its_grant() -> None:
    """验证已撤回链接对应的授权会被注销。"""
    stale = ticket_fingerprint(OTHER_TOKEN)
    realtime = FakeRealtime(known_grants=[ticket_fingerprint(TOKEN), stale])
    declared, revoked = await build_reconciler(
        [(FIRST, TOKEN)], realtime
    ).reconcile()
    assert realtime.revoked_grants == [stale]
    assert (declared, revoked) == (0, 1)


async def test_republishing_rotates_the_grant() -> None:
    """验证重新发布更换令牌时会注销旧授权并登记新授权。"""
    old = ticket_fingerprint("tok-old")
    realtime = FakeRealtime(known_grants=[old])
    await build_reconciler([(FIRST, TOKEN)], realtime).reconcile()
    assert realtime.revoked_grants == [old]
    assert realtime.granted == [
        (ticket_fingerprint(TOKEN), topic_of(FIRST), PUBLISHER_NAME)
    ]


async def test_an_already_declared_grant_is_left_alone() -> None:
    """验证已存在的有效授权不会重复登记或注销。"""
    realtime = FakeRealtime(known_grants=[ticket_fingerprint(TOKEN)])
    declared, revoked = await build_reconciler(
        [(FIRST, TOKEN)], realtime
    ).reconcile()
    assert realtime.granted == []
    assert (declared, revoked) == (0, 0)


async def test_an_unreachable_hub_revokes_nothing() -> None:
    """验证通道不可达时不注销任何既有授权。"""
    realtime = FakeRealtime(
        known_grants=[ticket_fingerprint(OTHER_TOKEN)], is_reachable=False
    )
    declared, revoked = await build_reconciler(
        [(FIRST, TOKEN)], realtime
    ).reconcile()
    assert realtime.revoked_grants == []
    assert (declared, revoked) == (0, 0)


async def test_an_unanswered_list_skips_the_round_instead_of_declaring() -> (
    None
):
    """验证清单查询无响应时跳过本轮登记。"""
    realtime = FakeRealtime(is_reachable=False)
    reconciler = build_reconciler([(FIRST, TOKEN)], realtime)
    assert await reconciler.reconcile() == (0, 0)
    assert realtime.granted == []


async def test_a_skipped_round_is_made_up_once_the_list_answers_again() -> None:
    """验证通道恢复后下一轮对账会补齐差异。"""
    stale = ticket_fingerprint(OTHER_TOKEN)
    realtime = FakeRealtime(known_grants=[stale], is_reachable=False)
    reconciler = build_reconciler([(FIRST, TOKEN)], realtime)
    await reconciler.reconcile()
    realtime.is_reachable = True
    assert await reconciler.reconcile() == (1, 1)
    assert realtime.known_grants == [ticket_fingerprint(TOKEN)]


async def test_two_published_screens_get_one_grant_each() -> None:
    """验证多张已公开大屏会各自登记一条授权。"""
    realtime = FakeRealtime()
    declared, _revoked = await build_reconciler(
        [(FIRST, TOKEN), (SECOND, OTHER_TOKEN)], realtime
    ).reconcile()
    assert {item[1] for item in realtime.granted} == {
        topic_of(FIRST),
        topic_of(SECOND),
    }
    assert declared == 2


def test_the_fingerprint_matches_the_hub_side_one() -> None:
    """验证令牌指纹计算结果与通道端固定测试向量一致。"""
    assert ticket_fingerprint("dt-public-ticket") == (
        "2c00fdc19fd6fb060a890ab340b565395c6c8b18d4a1ddfb7761373d23f7dffb"
    )
