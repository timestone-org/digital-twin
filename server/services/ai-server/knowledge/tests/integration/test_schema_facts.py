"""向量列维数读取与配置回退契约（ADR-0045）。"""

import pytest

from knowledge_server.schema import SchemaFacts, read_schema_facts
from knowledge_server.settings import Settings
from lib.db import Database, PoolProfile

pytestmark = pytest.mark.requires_postgres

CONFIGURED = 4  # 测试默认向量维数


class _DeadDatabase:
    """模拟不可达的数据库会话工厂。"""

    def session(self) -> object:
        """抛出连接拒绝错误。"""
        raise ConnectionRefusedError("库此刻连不上")


async def test_the_real_column_width_is_read(
    db_settings: Settings, db_dimensions: int
) -> None:
    """验证读取到的向量列维数与数据库一致。Args: db_settings, db_dimensions。"""
    database = Database(
        dsn=db_settings.dsn(),
        profile=PoolProfile(pool_size=1, max_overflow=0),
        search_path=db_settings.postgres_schema,
    )
    facts = SchemaFacts()
    try:
        await read_schema_facts(database, facts)
    finally:
        await database.dispose()
    assert facts.vector_dimensions == db_dimensions


async def test_an_unreachable_database_falls_back_to_the_configured_value() -> (
    None
):
    """验证数据库不可达时回退到配置维数。"""
    facts = SchemaFacts()
    await read_schema_facts(
        _DeadDatabase(),  # pyright: ignore[reportArgumentType]
        facts,
    )
    assert facts.vector_dimensions == 0
    assert facts.dimensions_or(CONFIGURED) == CONFIGURED


def test_a_read_value_wins_over_the_configured_one() -> None:
    """验证已读取维数优先于配置默认值。"""
    assert SchemaFacts(vector_dimensions=1024).dimensions_or(1536) == 1024
