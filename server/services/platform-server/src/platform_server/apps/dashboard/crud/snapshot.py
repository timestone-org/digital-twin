"""提供大屏版本快照记录的数据访问方法。"""

import uuid

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.models.snapshot import DashboardSnapshot


class SnapshotCrud:
    """封装大屏快照表的增查与过期清理操作。"""

    def add(
        self, session: AsyncSession, snapshot: DashboardSnapshot
    ) -> DashboardSnapshot:
        """向当前会话注册新的大屏快照记录。

        Args: session, snapshot。
        """
        session.add(snapshot)
        return snapshot

    async def get(
        self,
        session: AsyncSession,
        *,
        dashboard_id: uuid.UUID,
        snapshot_id: uuid.UUID,
    ) -> DashboardSnapshot | None:
        """按大屏与快照标识读取单条快照记录。

        Args: session, dashboard_id, snapshot_id。
        """
        statement = select(DashboardSnapshot).where(
            DashboardSnapshot.dashboard_id == dashboard_id,
            DashboardSnapshot.id == snapshot_id,
        )
        return (await session.execute(statement)).scalar_one_or_none()

    async def list_by_dashboard(
        self,
        session: AsyncSession,
        *,
        dashboard_id: uuid.UUID,
        limit: int,
        before_id: uuid.UUID | None = None,
    ) -> list[DashboardSnapshot]:
        """按创建时间与 UUIDv7 倒序游标分页查询指定大屏的快照列表。

        Args: session, dashboard_id, limit, before_id。
        """
        statement = select(DashboardSnapshot).where(
            DashboardSnapshot.dashboard_id == dashboard_id
        )
        if before_id is not None:
            statement = statement.where(DashboardSnapshot.id < before_id)
        statement = statement.order_by(
            DashboardSnapshot.created_at.desc(),
            DashboardSnapshot.id.desc(),
        ).limit(limit)
        return list((await session.execute(statement)).scalars().all())

    async def prune_auto_snapshots(
        self,
        session: AsyncSession,
        *,
        dashboard_id: uuid.UUID,
        keep: int,
    ) -> None:
        """保留指定数量最新的自动快照并清理更早的自动记录。

        Args: session, dashboard_id, keep。
        """
        kept_ids: list[uuid.UUID] = []
        if keep > 0:
            kept_ids = list(
                (
                    await session.scalars(
                        select(DashboardSnapshot.id)
                        .where(
                            DashboardSnapshot.dashboard_id == dashboard_id,
                            DashboardSnapshot.source_action != "manual",
                        )
                        .order_by(
                            DashboardSnapshot.created_at.desc(),
                            DashboardSnapshot.id.desc(),
                        )
                        .limit(keep)
                    )
                ).all()
            )
        statement = delete(DashboardSnapshot).where(
            DashboardSnapshot.dashboard_id == dashboard_id,
            DashboardSnapshot.source_action != "manual",
        )
        if kept_ids:
            statement = statement.where(DashboardSnapshot.id.not_in(kept_ids))
        await session.execute(statement)


snapshot_crud = SnapshotCrud()  # 大屏快照数据访问单例
