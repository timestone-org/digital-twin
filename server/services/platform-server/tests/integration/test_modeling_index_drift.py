"""建模表索引在迁移与 ORM 模型声明之间保持一致。"""

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.models import Base

pytestmark = pytest.mark.requires_postgres


def _dropped_indexes(connection: Connection) -> list[str]:
    """自动生成会提议删掉的建模表索引名。

    Args: connection。
    """
    context = MigrationContext.configure(
        connection, opts={"include_schemas": True}
    )
    return [
        diff[1].name
        for diff in compare_metadata(context, Base.metadata)
        if isinstance(diff, tuple)
        and diff[0] == "remove_index"
        and str(diff[1].table.name).startswith("modeling_")
    ]


async def test_no_modeling_index_would_be_dropped_by_autogenerate(
    db_session: AsyncSession,
) -> None:
    """验证自动生成迁移不会提议删除任何建模表索引。

    Args: db_session。
    """
    connection = await db_session.connection()
    assert await connection.run_sync(_dropped_indexes) == []
