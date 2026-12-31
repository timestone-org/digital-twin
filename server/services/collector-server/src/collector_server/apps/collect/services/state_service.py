"""提供采集数据源运行态的上报与持久化服务。"""

from collector_server.apps.collect.crud.source_state import SourceStateCrud
from collector_server.apps.collect.runtime.session import SourceStatus
from collector_server.lease import RedisLease
from lib.db import Database
from lib.logging import get_logger

_logger = get_logger("collect.state")


class SourceStateService:
    """维护并持久化采集数据源运行态的业务服务。"""

    def __init__(
        self, *, database: Database, instance: str, lease: RedisLease
    ) -> None:
        """初始化运行态上报服务。Args: database, instance, lease。"""
        self._database = database
        self._instance = instance
        self._lease = lease
        self._token = lease.token
        self._crud = SourceStateCrud()

    async def report(self, status: SourceStatus) -> None:
        """按租约有效性与全局上报顺序记录数据源运行态。Args: status。"""
        token = self._token
        if token is None or token != self._lease.token:
            return
        try:
            async with self._database.session() as session:
                order = await self._crud.reserve_report_order(session)
            if not await self._lease.is_current(token):
                return
            async with self._database.session() as session:
                await self._crud.upsert(
                    session, status, instance=self._instance, order=order
                )
        except Exception as error:
            _logger.error(
                "source_state_write_failed",
                "运行态写库失败，采集继续",
                source_id=str(status.source_id),
                state=status.state,
                error_type=type(error).__name__,
            )
