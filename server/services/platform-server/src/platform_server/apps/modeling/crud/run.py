"""运行与节点级执行记录的数据访问。"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import delete, exists, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from lib.db import CrudBase, dialect_name_of, nulls_first
from platform_server.apps.modeling.errors import RunAlreadyActive
from platform_server.apps.modeling.models import (
    ModelingModelVersion,
    ModelingNodeRun,
    ModelingRuleVersion,
    ModelingRun,
)
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES

# 运行列表按发起时间倒序的默认排序。
NEWEST_FIRST = (ModelingRun.created_at.desc(), ModelingRun.id.desc())
# 节点明细按拓扑序号升序排列。
BY_ORDINAL = (ModelingNodeRun.ordinal.asc(),)


class RunCrud(CrudBase[ModelingRun]):
    """运行记录的数据访问。"""

    def __init__(self) -> None:
        """初始化运行记录数据访问器。"""
        super().__init__(ModelingRun)

    async def pending_dispatch(
        self, session: AsyncSession, now: datetime
    ) -> ModelingRun | None:
        """认领一条待派发或待取消的运行记录。Args: session, now。"""
        return await session.scalar(
            select(ModelingRun)
            .where(
                or_(
                    ModelingRun.status == "pending",
                    (ModelingRun.status == "cancelling")
                    & (ModelingRun.attempt == 0),
                ),
                or_(
                    ModelingRun.dispatch_after.is_(None),
                    ModelingRun.dispatch_after <= now,
                ),
            )
            .order_by(
                *nulls_first(
                    ModelingRun.dispatch_after,
                    dialect_name=dialect_name_of(session),
                ),
                ModelingRun.id,
            )
            .limit(1)
            .with_for_update(skip_locked=True)
        )

    async def get_for_update(
        self, session: AsyncSession, identity: uuid.UUID
    ) -> ModelingRun | None:
        """读取并锁定指定运行记录。Args: session, identity。"""
        return await session.get(
            ModelingRun,
            identity,
            with_for_update=True,
            populate_existing=True,
        )

    async def list_for_update(
        self, session: AsyncSession, run_ids: list[uuid.UUID]
    ) -> list[ModelingRun]:
        """批量读取并锁定指定运行记录。Args: session, run_ids。"""
        if not run_ids:
            return []
        rows = await session.execute(
            select(ModelingRun)
            .where(ModelingRun.id.in_(run_ids))
            .order_by(ModelingRun.id.asc())
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
        return list(rows.scalars().all())

    async def add_active(
        self, session: AsyncSession, run: ModelingRun
    ) -> ModelingRun:
        """新增在途运行记录，若已有在途运行则冲突失败。Args: session, run。"""
        self.add(session, run)
        try:
            await session.flush()
        except IntegrityError as error:
            raise RunAlreadyActive(
                "这条流水线已经有一次运行在进行中"
            ) from error
        return run

    async def active_of(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> ModelingRun | None:
        """查询流水线当前在途的运行记录。Args: session, pipeline_id。"""
        rows = await session.execute(
            select(ModelingRun).where(
                ModelingRun.pipeline_id == pipeline_id,
                ModelingRun.status.in_(ACTIVE_RUN_STATUSES),
            )
        )
        return rows.scalars().first()

    async def pending_publication_of(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> ModelingRun | None:
        """查询流水线最新的待发布运行记录。Args: session, pipeline_id。"""
        return await session.scalar(
            select(ModelingRun)
            .where(
                ModelingRun.pipeline_id == pipeline_id,
                ModelingRun.publication_status == "pending",
            )
            .order_by(*NEWEST_FIRST)
            .limit(1)
        )

    async def ids_of_pipeline(
        self, session: AsyncSession, pipeline_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """按稳定顺序查询流水线下的全部运行标识。Args: session, pipeline_id。"""
        rows = await session.scalars(
            select(ModelingRun.id)
            .where(ModelingRun.pipeline_id == pipeline_id)
            .order_by(ModelingRun.id.asc())
        )
        return list(rows.all())

    async def stale_ids(
        self, session: AsyncSession, *, before: datetime, limit: int
    ) -> list[uuid.UUID]:
        """查询心跳超时且仍处于在途状态的运行标识。

        Args: session, before, limit。
        """
        rows = await session.execute(
            select(ModelingRun.id)
            .where(
                ModelingRun.status.in_(ACTIVE_RUN_STATUSES),
                ModelingRun.heartbeat_at.is_not(None),
                ModelingRun.heartbeat_at < before,
            )
            .order_by(ModelingRun.heartbeat_at.asc())
            .limit(limit)
        )
        return list(rows.scalars().all())

    async def ids_beyond_keep(
        self,
        session: AsyncSession,
        *,
        pipeline_id: uuid.UUID,
        keep: int,
        exclude: frozenset[uuid.UUID],
        leftover_reasons: frozenset[str],
    ) -> list[uuid.UUID]:
        """查询超出保留数量且仍需收敛的运行标识。

        Args: session, pipeline_id, keep, exclude, leftover_reasons。
        """
        statement = select(ModelingRun.id, ModelingRun.error_text).where(
            ModelingRun.pipeline_id == pipeline_id,
            ModelingRun.status.not_in(ACTIVE_RUN_STATUSES),
            or_(
                ModelingRun.publication_status.is_(None),
                ModelingRun.publication_status != "pending",
            ),
        )
        if exclude:
            statement = statement.where(ModelingRun.id.not_in(exclude))
        ordered = statement.order_by(*NEWEST_FIRST).offset(max(0, keep))
        if dialect_name_of(session) != "postgresql":
            ordered = ordered.limit(2**63 - 1)
        beyond = ordered.subquery()
        rows = await session.execute(
            select(beyond.c.id).where(
                or_(
                    exists().where(ModelingNodeRun.run_id == beyond.c.id),
                    beyond.c.error_text.in_(leftover_reasons),
                )
            )
        )
        return list(rows.scalars().all())

    async def expired_ids(
        self,
        session: AsyncSession,
        *,
        before: datetime,
        limit: int,
    ) -> list[uuid.UUID]:
        """查询已过保留期且未发布、非在途的运行标识。

        Args: session, before, limit。
        """
        statement = select(ModelingRun.id).where(
            ModelingRun.created_at < before,
            ModelingRun.status.not_in(ACTIVE_RUN_STATUSES),
            ~exists().where(ModelingModelVersion.run_id == ModelingRun.id),
            ~exists().where(ModelingRuleVersion.run_id == ModelingRun.id),
        )
        rows = await session.execute(
            statement.order_by(ModelingRun.created_at.asc()).limit(limit)
        )
        return list(rows.scalars().all())

    async def expired_detail_ids(
        self,
        session: AsyncSession,
        *,
        before: datetime,
        exclude: frozenset[uuid.UUID],
        limit: int,
    ) -> list[uuid.UUID]:
        """查询已过保留期且仍保留节点明细的运行标识。

        Args: session, before, exclude, limit。
        """
        statement = select(ModelingRun.id).where(
            ModelingRun.created_at < before,
            ModelingRun.status.not_in(ACTIVE_RUN_STATUSES),
            or_(
                ModelingRun.publication_status.is_(None),
                ModelingRun.publication_status != "pending",
            ),
            exists().where(ModelingNodeRun.run_id == ModelingRun.id),
        )
        if exclude:
            statement = statement.where(ModelingRun.id.not_in(exclude))
        rows = await session.execute(
            statement.order_by(ModelingRun.created_at.asc()).limit(limit)
        )
        return list(rows.scalars().all())

    async def delete_by_ids(
        self, session: AsyncSession, run_ids: list[uuid.UUID]
    ) -> int:
        """按标识批量删除运行记录并返回删除数量。Args: session, run_ids。"""
        if not run_ids:
            return 0
        result = await session.execute(
            delete(ModelingRun).where(ModelingRun.id.in_(run_ids))
        )
        return int(getattr(result, "rowcount", 0) or 0)

    @staticmethod
    def touch(run: ModelingRun) -> None:
        """更新运行的最新心跳时间。Args: run。"""
        run.heartbeat_at = datetime.now(UTC)


class NodeRunCrud(CrudBase[ModelingNodeRun]):
    """节点执行记录的数据访问。"""

    def __init__(self) -> None:
        """初始化节点执行记录数据访问器。"""
        super().__init__(ModelingNodeRun)

    async def list_by_run(
        self, session: AsyncSession, run_id: uuid.UUID
    ) -> list[ModelingNodeRun]:
        """按拓扑顺序查询运行的全部节点记录。Args: session, run_id。"""
        rows = await session.execute(
            select(ModelingNodeRun)
            .where(ModelingNodeRun.run_id == run_id)
            .order_by(*BY_ORDINAL)
        )
        return list(rows.scalars().all())

    async def get_node(
        self, session: AsyncSession, *, run_id: uuid.UUID, node_id: str
    ) -> ModelingNodeRun | None:
        """查询运行中指定节点的执行记录。Args: session, run_id, node_id。"""
        rows = await session.execute(
            select(ModelingNodeRun).where(
                ModelingNodeRun.run_id == run_id,
                ModelingNodeRun.node_id == node_id,
            )
        )
        return rows.scalars().first()

    async def list_operator_results(
        self, session: AsyncSession, run_id: uuid.UUID
    ) -> list[ModelingNodeRun]:
        """查询运行摘要所需的节点结果记录。Args: session, run_id。"""
        rows = await session.execute(
            select(ModelingNodeRun)
            .where(ModelingNodeRun.run_id == run_id)
            .options(
                load_only(
                    ModelingNodeRun.node_id,
                    ModelingNodeRun.operator,
                    ModelingNodeRun.alias,
                    ModelingNodeRun.ordinal,
                    ModelingNodeRun.status,
                    ModelingNodeRun.duration_ms,
                    ModelingNodeRun.error_text,
                    ModelingNodeRun.preview_json,
                    ModelingNodeRun.preview_truncated,
                    ModelingNodeRun.report_json,
                )
            )
            .order_by(*BY_ORDINAL)
        )
        return list(rows.scalars().all())

    async def delete_by_run(
        self, session: AsyncSession, run_id: uuid.UUID
    ) -> int:
        """删除指定运行的全部节点记录并返回删除数量。Args: session, run_id。"""
        result = await session.execute(
            delete(ModelingNodeRun).where(ModelingNodeRun.run_id == run_id)
        )
        return int(getattr(result, "rowcount", 0) or 0)

    async def delete_by_runs(
        self, session: AsyncSession, run_ids: list[uuid.UUID]
    ) -> int:
        """批量删除多条运行的节点记录并返回删除数量。Args: session, run_ids。"""
        if not run_ids:
            return 0
        result = await session.execute(
            delete(ModelingNodeRun).where(ModelingNodeRun.run_id.in_(run_ids))
        )
        return int(getattr(result, "rowcount", 0) or 0)


run_crud = RunCrud()
node_run_crud = NodeRunCrud()
