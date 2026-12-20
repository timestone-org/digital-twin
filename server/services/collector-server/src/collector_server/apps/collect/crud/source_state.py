"""提供采集运行态表的数据访问能力。"""

from typing import Any

from sqlalchemy import func, or_, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from collector_server.apps.collect.models.source_state import SourceState
from collector_server.apps.collect.runtime.session import SourceStatus


class SourceStateCrud:
    """封装采集运行态表的数据访问操作。"""

    async def reserve_report_order(self, session: AsyncSession) -> int:
        """获取全局递增的运行态上报顺序号。Args: session。"""
        order = await session.scalar(
            text("SELECT pg_current_xact_id()::text::bigint")
        )
        if not isinstance(order, int):
            raise RuntimeError("无法取得采集运行态上报顺序")
        return order

    async def upsert(
        self,
        session: AsyncSession,
        status: SourceStatus,
        *,
        instance: str,
        order: int,
    ) -> None:
        """按数据源写入或更新运行态记录。

        Args: session, status, instance, order。
        """
        values = {
            "source_id": status.source_id,
            "state": status.state,
            "point_count": status.point_count,
            "error_category": status.error_category,
            "error_detail": status.error_detail,
            "leader_instance": instance,
            "report_order": order,
        }
        statement = insert(SourceState).values(**values)
        updated: dict[str, Any] = {
            name: statement.excluded[name]
            for name in values
            if name != "source_id"
        }
        updated["updated_at"] = func.now()
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=[SourceState.source_id],
                set_=updated,
                where=or_(
                    SourceState.report_order.is_(None),
                    SourceState.report_order < order,
                ),
            )
        )
