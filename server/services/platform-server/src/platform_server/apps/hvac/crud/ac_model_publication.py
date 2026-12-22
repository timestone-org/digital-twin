"""提供模型发布配置与运行组合绑定点位的数据访问能力。"""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta

from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    CrudBase,
    dialect_name_of,
    update_matching,
    upsert_do_nothing,
    utc_now,
)
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import (
    AcModelPublication,
    AcModelSetBinding,
)


class AcModelPublicationCrud(CrudBase[AcModelPublication]):
    """提供模型发布配置记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化模型发布配置数据访问对象。"""
        super().__init__(AcModelPublication)

    async def find(
        self, session: AsyncSession, model_id: uuid.UUID
    ) -> AcModelPublication | None:
        """查询指定模型的发布配置，未配置时返回 None。

        Args: session, model_id。
        """
        return await session.get(AcModelPublication, model_id)

    async def list_enabled(
        self, session: AsyncSession
    ) -> list[AcModelPublication]:
        """按模型标识升序查询全部已启用的发布配置。

        Args: session。
        """
        result = await session.execute(
            select(AcModelPublication)
            .where(AcModelPublication.is_enabled)
            .order_by(AcModelPublication.model_id.asc())
        )
        return list(result.scalars().all())

    async def claim_write(
        self, session: AsyncSession, model_id: uuid.UUID
    ) -> datetime | None:
        """申请并保留指定模型的正式发布写入租约。

        Args: session, model_id。
        """
        if dialect_name_of(session) == "postgresql":
            return await session.scalar(
                update(AcModelPublication)
                .where(
                    AcModelPublication.model_id == model_id,
                    or_(
                        AcModelPublication.writing_until.is_(None),
                        AcModelPublication.writing_until <= func.now(),
                    ),
                )
                .values(writing_until=func.now() + timedelta(seconds=60))
                .returning(AcModelPublication.writing_until)
            )
        deadline = func.date_add(utc_now(), text("INTERVAL 60 SECOND"))
        updated = await update_matching(
            session,
            AcModelPublication,
            (
                AcModelPublication.model_id == model_id,
                or_(
                    AcModelPublication.writing_until.is_(None),
                    AcModelPublication.writing_until <= utc_now(),
                ),
            ),
            {"writing_until": deadline},
        )
        if updated == 0:
            return None
        return await session.scalar(
            select(AcModelPublication.writing_until).where(
                AcModelPublication.model_id == model_id
            )
        )

    async def delete_by_model(
        self, session: AsyncSession, model_id: uuid.UUID
    ) -> bool:
        """删除指定模型的发布配置并返回此前是否存在。

        Args: session, model_id。
        """
        found = await session.get(AcModelPublication, model_id)
        if found is None:
            return False
        await session.delete(found)
        await session.flush()
        return True


class AcModelSetBindingCrud(CrudBase[AcModelSetBinding]):
    """提供模型组合时间点位绑定记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化模型组合绑定数据访问对象。"""
        super().__init__(AcModelSetBinding)

    async def list_of_model(
        self, session: AsyncSession, model_id: uuid.UUID
    ) -> list[AcModelSetBinding]:
        """按组合键升序查询指定模型的全部有效组合绑定。

        Args: session, model_id。
        """
        result = await session.execute(
            select(AcModelSetBinding)
            .where(AcModelSetBinding.model_id == model_id)
            .where(AcModelSetBinding.observed_until.is_(None))
            .order_by(AcModelSetBinding.set_key.asc())
        )
        return list(result.scalars().all())

    async def list_of_models(
        self, session: AsyncSession, model_ids: Sequence[uuid.UUID]
    ) -> list[AcModelSetBinding]:
        """按组合键升序批量查询多个模型的有效组合绑定。

        Args: session, model_ids。
        """
        if not model_ids:
            return []
        result = await session.execute(
            select(AcModelSetBinding)
            .where(AcModelSetBinding.model_id.in_(set(model_ids)))
            .where(AcModelSetBinding.observed_until.is_(None))
            .order_by(AcModelSetBinding.set_key.asc())
        )
        return list(result.scalars().all())

    async def expire_claims(self, session: AsyncSession) -> None:
        """清理已过期的点位写入占用记录。

        Args: session。
        """
        await session.execute(
            delete(AcModelSetBinding).where(
                AcModelSetBinding.observed_until <= utc_now()
            )
        )

    async def has_claim(
        self, session: AsyncSession, model_id: uuid.UUID
    ) -> bool:
        """判断指定模型当前是否存在有效写入占用。

        Args: session, model_id。
        """
        if await session.scalar(
            select(AcModelPublication.model_id).where(
                AcModelPublication.model_id == model_id,
                AcModelPublication.writing_until > utc_now(),
            )
        ):
            return True
        return (
            await session.scalar(
                select(AcModelSetBinding.id)
                .where(
                    AcModelSetBinding.model_id == model_id,
                    AcModelSetBinding.observed_until > utc_now(),
                )
                .limit(1)
            )
            is not None
        )

    async def claim(
        self, session: AsyncSession, rows: Sequence[AcModelSetBinding]
    ) -> dict[uuid.UUID, uuid.UUID]:
        """为指定组合点位申请写入占用并返回已占用的点位映射。

        Args: session, rows。
        """
        if not rows:
            return {}
        await self.expire_claims(session)
        reserved = await session.scalars(
            select(AcModelPublication.recommendation_node_id).where(
                AcModelPublication.opcua_instance_id
                == rows[0].opcua_instance_id,
                AcModelPublication.recommendation_node_id.in_(
                    [r.node_id for r in rows]
                ),
            )
        )
        blocked = set(reserved)
        dialect_name = dialect_name_of(session)
        observed_until = (
            func.now() + timedelta(seconds=60)
            if dialect_name == "postgresql"
            else func.date_add(utc_now(), text("INTERVAL 60 SECOND"))
        )
        entries = [
            {
                "id": uuid7(),
                "model_id": r.model_id,
                "opcua_instance_id": r.opcua_instance_id,
                "node_id": r.node_id,
                "identifier": r.identifier,
                "set_key": r.set_key,
                "observed_until": observed_until,
            }
            for r in sorted(rows, key=lambda item: item.node_id)
            if r.node_id not in blocked
        ]
        if not entries:
            return {}
        if dialect_name == "postgresql":
            result = await session.execute(
                insert(AcModelSetBinding)
                .values(entries)
                .on_conflict_do_nothing()
                .returning(AcModelSetBinding.node_id, AcModelSetBinding.id)
            )
            return dict(result.tuples().all())
        await upsert_do_nothing(session, AcModelSetBinding, entries)
        candidate_ids = [entry["id"] for entry in entries]
        claimed = await session.execute(
            select(AcModelSetBinding.node_id, AcModelSetBinding.id).where(
                AcModelSetBinding.id.in_(candidate_ids)
            )
        )
        return dict(claimed.tuples().all())

    async def release(
        self, session: AsyncSession, keys: Sequence[uuid.UUID]
    ) -> None:
        """释放指定的临时点位写入占用记录。

        Args: session, keys。
        """
        await session.execute(
            delete(AcModelSetBinding).where(
                AcModelSetBinding.id.in_(keys),
                AcModelSetBinding.observed_until.is_not(None),
            )
        )

    async def clear(self, session: AsyncSession, model_id: uuid.UUID) -> None:
        """删除指定模型的全部组合绑定记录。

        Args: session, model_id。
        """
        await session.execute(
            delete(AcModelSetBinding).where(
                AcModelSetBinding.model_id == model_id
            )
        )
        await session.flush()

    async def add_all(
        self, session: AsyncSession, rows: Sequence[AcModelSetBinding]
    ) -> None:
        """批量添加组合绑定记录。

        Args: session, rows。
        """
        session.add_all(rows)


ac_model_publication_crud = AcModelPublicationCrud()
ac_model_set_binding_crud = AcModelSetBindingCrud()
