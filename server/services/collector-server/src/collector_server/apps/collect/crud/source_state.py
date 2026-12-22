"""提供采集运行态表的数据访问能力。"""

from typing import Any

from sqlalchemy import case, func, or_, text
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from collector_server.apps.collect.models.source_state import SourceState
from collector_server.apps.collect.runtime.session import SourceStatus
from lib.db import dialect_name_of, utc_now


class SourceStateCrud:
    """封装采集运行态表的数据访问操作。"""

    async def reserve_report_order(self, session: AsyncSession) -> int:
        """获取跨重启与故障切换单调递增的运行态上报顺序号。Args: session。"""
        if dialect_name_of(session) == "postgresql":
            order = await session.scalar(
                text("SELECT pg_current_xact_id()::text::bigint")
            )
        else:
            order = await session.scalar(
                text(
                    "SELECT "
                    "(CAST(ROUND(UNIX_TIMESTAMP(SYSDATE(6)) * 1000000) "
                    "AS UNSIGNED) * 1024) + (UUID_SHORT() & 1023)"
                )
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
        """按数据源以单条原子语句写入或条件更新运行态记录。

        Args: session, status, instance, order。
        """
        values: dict[str, Any] = {
            "source_id": status.source_id,
            "state": status.state,
            "point_count": status.point_count,
            "error_category": status.error_category,
            "error_detail": status.error_detail,
            "leader_instance": instance,
            "report_order": order,
        }
        if dialect_name_of(session) == "postgresql":
            statement = pg_insert(SourceState).values(**values)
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
            return
        is_newer = or_(
            SourceState.report_order.is_(None),
            SourceState.report_order < order,
        )
        now_expr = utc_now()
        mysql_stmt = mysql_insert(SourceState).values(**values)
        await session.execute(
            mysql_stmt.on_duplicate_key_update(
                state=case((is_newer, status.state), else_=SourceState.state),
                point_count=case(
                    (is_newer, status.point_count),
                    else_=SourceState.point_count,
                ),
                error_category=case(
                    (is_newer, status.error_category),
                    else_=SourceState.error_category,
                ),
                error_detail=case(
                    (is_newer, status.error_detail),
                    else_=SourceState.error_detail,
                ),
                leader_instance=case(
                    (is_newer, instance),
                    else_=SourceState.leader_instance,
                ),
                updated_at=case(
                    (is_newer, now_expr), else_=SourceState.updated_at
                ),
                report_order=case(
                    (is_newer, order), else_=SourceState.report_order
                ),
            )
        )
