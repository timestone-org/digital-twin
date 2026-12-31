"""提供数据源实时点位清单的查询协议与数据库实现。"""

import uuid
from dataclasses import dataclass
from typing import Protocol

from lib.db import Database
from platform_server.apps.collect.crud import point_crud, source_crud
from timeseries import compose_node_key


@dataclass(frozen=True)
class LivePlan:
    """单个数据源当前需推送的点位清单。"""

    node_keys: tuple[str, ...]


class LivePlanSource(Protocol):
    """点位清单查询协议。"""

    async def load(
        self, source_id: uuid.UUID, *, batch_size: int
    ) -> LivePlan | None:
        """按数据源加载实时点位清单。Args: source_id, batch_size。"""
        ...


@dataclass(frozen=True)
class DatabaseLivePlanSource:
    """基于数据库查询点位清单的实现。"""

    database: Database

    async def load(
        self, source_id: uuid.UUID, *, batch_size: int
    ) -> LivePlan | None:
        """分批加载数据源的全部点位标识。Args: source_id, batch_size。"""
        async with self.database.session() as session:
            if await source_crud.get(session, source_id) is None:
                return None
            codes = await point_crud.codes_of(
                session, source_id, batch_size=batch_size
            )
        return LivePlan(
            node_keys=tuple(
                compose_node_key(source_id, code) for code in codes
            ),
        )
