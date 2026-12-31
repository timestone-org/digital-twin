"""用独立事务验证正式点位与额外组合的归属。"""

from collections.abc import AsyncIterator, Sequence
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from unit.opcua_fakes import FakeNodeWriter

from lib.db import Database, PoolProfile
from platform_server.apps.hvac.errors import PublicationNodeTaken
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcModelSetBinding,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import PublicationPutIn, SetBindingIn
from platform_server.apps.hvac.schemas.ac_observed_publication import (
    ObservedNode,
    ObservedRoom,
)
from platform_server.apps.hvac.services.ac_observed_publication import (
    ObservedPublisher,
)
from platform_server.apps.hvac.services.ac_publication_service import (
    delete_publication,
    get_view,
    put_publication,
)
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
)
from platform_server.opcua import NodeWrite, WriteResult

pytestmark = pytest.mark.requires_postgres


async def _seed(db: Database, workshop: UUID) -> ObservedRoom:
    """创建用于点位归属验证的房间、模型与节点配置。Args: db, workshop。"""
    room, instance = uuid4(), uuid4()
    first, second = uuid4(), uuid4()
    async with db.session() as session:
        session.add(Workshop(id=workshop, name=workshop.hex))
        await session.flush()
        session.add(Room(id=room, workshop_id=workshop, name="测试"))
        await session.flush()
        for key in (first, second):
            session.add(
                AcModel(
                    id=key,
                    name=key.hex,
                    room_id=room,
                    half_life_days=180,
                    serving_sets=[["A"]],
                    created_by="test",
                )
            )
        await session.flush()
        for key in (first, second):
            session.add(
                AcModelPublication(
                    model_id=key, opcua_instance_id=instance, is_enabled=True
                )
            )
        await session.flush()
        taken = uuid4()
        session.add(
            AcModelSetBinding(
                model_id=second,
                opcua_instance_id=instance,
                set_key="A",
                node_id=taken,
                identifier="other",
            )
        )
    return ObservedRoom(
        model=first,
        instance=instance,
        room=room,
        name="测试",
        nodes=(
            ObservedNode(group="B", id=taken, identifier="other"),
            ObservedNode(group="C", id=uuid4(), identifier="free"),
        ),
    )


@pytest.fixture
async def ownership(
    db_session: AsyncSession,
) -> AsyncIterator[tuple[Database, ObservedRoom]]:
    """提供独立数据库连接及清理后的观测点位测试数据。Args: db_session。"""
    db = Database(
        dsn=db_session.get_bind().engine.url.render_as_string(
            hide_password=False
        ),
        profile=PoolProfile(),
        search_path="platform",
    )
    workshop = uuid4()
    try:
        spec = await _seed(db, workshop)
        try:
            yield db, spec
        finally:
            async with db.session() as session:
                await session.execute(
                    delete(AcModel).where(AcModel.room_id == spec.room)
                )
                await session.execute(delete(Room).where(Room.id == spec.room))
                await session.execute(
                    delete(Workshop).where(Workshop.id == workshop)
                )
    finally:
        await db.dispose()


async def test_other_models_point_never_receives_even_a_missing_value(
    ownership: tuple[Database, ObservedRoom],
) -> None:
    """验证不向归属其他模型的点位写入任何值。Args: ownership。"""
    db, spec = ownership
    writer = FakeNodeWriter()
    pub = ObservedPublisher(db, MagicMock(timezone="UTC"), writer, MagicMock())
    receipt = await pub.publish_room(spec)
    assert [(row.id, row.value) for row in writer.writes[0][1]] == [
        (spec.nodes[1].id, -1.0)
    ]
    assert receipt.minutes == {"C": -1.0}


async def test_unused_formal_group_does_not_block_another_node(
    ownership: tuple[Database, ObservedRoom],
) -> None:
    """验证未使用的正式组合绑定不阻塞其他节点写入。Args: ownership。"""
    db, spec = ownership
    async with db.session() as session:
        session.add(
            AcModelSetBinding(
                model_id=spec.model,
                opcua_instance_id=spec.instance,
                node_id=uuid4(),
                set_key="C",
                identifier="unused",
            )
        )
    writer = FakeNodeWriter()
    pub = ObservedPublisher(db, MagicMock(timezone="UTC"), writer, MagicMock())
    receipt = await pub.publish_room(spec)
    assert receipt.minutes == {"C": -1.0}


async def test_claim_is_private_and_released_after_write(
    ownership: tuple[Database, ObservedRoom],
) -> None:
    """验证写入期间节点占用保持互斥并在完成后释放。Args: ownership。"""
    db, spec = ownership
    spec = spec.model_copy(update={"nodes": (spec.nodes[1],)})
    free = spec.nodes[0].id
    async with db.session() as session:
        other = await session.scalar(
            select(AcModel.id).where(
                AcModel.room_id == spec.room,
                AcModel.id != spec.model,
            )
        )
    assert other is not None
    payload = PublicationPutIn(
        opcua_instance_id=spec.instance,
        set_bindings=[SetBindingIn(set_key="A", node_id=free)],
    )

    class CompetingWriter(FakeNodeWriter):
        """在写入期间模拟并发删除与抢绑请求的测试写入器。"""

        async def write(
            self,
            *,
            instance_id: UUID,
            items: Sequence[NodeWrite],
            idempotency_key: str | None = None,
        ) -> list[WriteResult]:
            """校验并发操作被拒后转发写入。

            Args: instance_id, items, idempotency_key。
            """
            async with db.session() as session:
                assert not (await get_view(session, spec.model)).bindings
            with pytest.raises(PublicationNodeTaken):
                async with db.session() as session:
                    await delete_publication(session, spec.model)
            with pytest.raises(PublicationNodeTaken):
                await put_publication(db, self, model_id=other, payload=payload)
            return await super().write(
                instance_id=instance_id,
                items=items,
                idempotency_key=idempotency_key,
            )

    writer = CompetingWriter()
    writer.add(spec.instance, free, data_type="double")
    pub = ObservedPublisher(db, MagicMock(timezone="UTC"), writer, MagicMock())
    assert (await pub.publish_room(spec)).written == 1
    changed = await put_publication(db, writer, model_id=other, payload=payload)
    assert changed.bindings[0].node_id == free
    assert (await pub.publish_room(spec)).is_paused
    assert len(writer.writes) == 1


async def test_reserved_recommendation_is_not_an_extra_numeric_point(
    ownership: tuple[Database, ObservedRoom],
) -> None:
    """验证已被推荐点位占用的节点不会被用作额外数值点位。Args: ownership。"""
    db, spec = ownership
    node = spec.nodes[1]
    async with db.session() as session:
        other = await session.scalar(
            select(AcModelPublication).where(
                AcModelPublication.model_id != spec.model,
                AcModelPublication.opcua_instance_id == spec.instance,
            )
        )
        assert other is not None
        other.recommendation_node_id = node.id
        other.recommendation_identifier = "reserved"
    writer = FakeNodeWriter()
    pub = ObservedPublisher(db, MagicMock(timezone="UTC"), writer, MagicMock())
    receipt = await pub.publish_room(spec.model_copy(update={"nodes": (node,)}))
    assert receipt.is_paused
    assert not writer.writes


async def test_disabled_during_forecast_drops_the_entire_write(
    ownership: tuple[Database, ObservedRoom],
) -> None:
    """验证计算期间禁用发布时放弃整批写入。Args: ownership。"""
    db, spec = ownership

    writer = FakeNodeWriter()
    pub = ObservedPublisher(db, MagicMock(timezone="UTC"), writer, MagicMock())

    async def disable(*_args: object) -> None:
        """在取数阶段禁用发布配置并抛出训练异常。Args: _args。"""
        async with db.session() as session:
            row = await session.get(AcModelPublication, spec.model)
            assert row is not None
            row.is_enabled = False
        raise TrainingRejected("training error")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(pub.coverage, "counts", disable)
        assert (await pub.publish_room(spec)).is_paused
    assert not writer.writes
