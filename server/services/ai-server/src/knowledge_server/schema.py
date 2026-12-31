"""启动时探测并记录知识库物理向量列维数。"""

from dataclasses import dataclass

from sqlalchemy import text

from knowledge_server.apps.knowledge.crud.milvus_schema import (
    KB_CHUNK_PREFIX,
    parse_kb_collection_dim,
)
from knowledge_server.apps.knowledge.crud.vector_format import vector_table
from knowledge_server.apps.knowledge.services.indexing import VECTOR_TABLE
from knowledge_server.settings import DB_SCHEMA, WIDE_EMBEDDING_DIMENSIONS
from lib.db import MILVUS_CAPABILITIES, AsyncMilvusClient, Database
from lib.logging import get_logger

_logger = get_logger("knowledge.schema")

# 查询向量列维数的元数据语句
_DIMENSIONS = text(
    "SELECT a.atttypmod FROM pg_attribute a "
    "JOIN pg_class c ON c.oid = a.attrelid "
    "JOIN pg_namespace n ON n.oid = c.relnamespace "
    "WHERE n.nspname = :schema AND c.relname = :table "
    "AND a.attname = 'embedding'"
)


@dataclass
class SchemaFacts:
    """已探测到的数据库物理向量布局信息。"""

    # 主向量列维数，未探测时为 0
    vector_dimensions: int = 0
    # 数据库已建物理向量布局维数集合
    supported_dimensions: frozenset[int] = frozenset()
    # 向量存储引擎允许的最大维数，0 表示按固定物理表集合约束
    max_dimensions: int = 0

    def dimensions_or(self, configured: int) -> int:
        """返回已探测的主向量维数，未探测时返回配置值。

        Args: configured。
        """
        return self.vector_dimensions or configured

    def supported_or(self, configured: int) -> frozenset[int]:
        """返回已探测的全部物理向量维数，未探测时返回配置值集合。

        Args: configured。
        """
        if self.supported_dimensions:
            return self.supported_dimensions
        return frozenset({self.dimensions_or(configured)})


async def read_schema_facts(
    database: Database, facts: SchemaFacts, dimensions: int = 0
) -> None:
    """探测数据库已建物理向量表维数并写入布局信息对象。

    Args: database, facts, dimensions。
    """
    primary_table = vector_table(VECTOR_TABLE, dimensions)
    candidates = dict.fromkeys(
        (
            primary_table,
            VECTOR_TABLE,
            vector_table(VECTOR_TABLE, WIDE_EMBEDDING_DIMENSIONS),
        )
    )
    discovered: dict[str, int] = {}
    try:
        async with database.session() as session:
            for table in candidates:
                found = await session.execute(
                    _DIMENSIONS, {"schema": DB_SCHEMA, "table": table}
                )
                row = found.first()
                if row is not None:
                    discovered[table] = int(row[0])
    except Exception as error:
        _logger.warning(
            "schema_facts_unread",
            "读不到向量列的维数，暂按配置值算",
            error=error,
        )
        return
    if not discovered:
        _logger.warning(
            "schema_facts_missing",
            "库里没有向量表，迁移可能没跑完",
            table=primary_table,
        )
        return
    facts.supported_dimensions = frozenset(discovered.values())
    facts.vector_dimensions = discovered.get(
        primary_table, next(iter(discovered.values()))
    )
    _logger.info(
        "schema_facts_read",
        "向量列的维数已读到",
        dimensions=facts.vector_dimensions,
        supported=sorted(facts.supported_dimensions),
    )


async def read_milvus_schema_facts(
    client: AsyncMilvusClient, facts: SchemaFacts, dimensions: int = 0
) -> None:
    """探测 Milvus 已有分块向量集合维度并写入布局信息对象。

    Args: client, facts, dimensions。
    """
    try:
        collections = await client.list_collections()
    except Exception as error:
        _logger.warning(
            "schema_facts_unread",
            "读不到 Milvus 向量集合维数，暂按配置值算",
            error=error,
        )
        return
    discovered = {
        parsed
        for name in collections
        if (parsed := parse_kb_collection_dim(name, KB_CHUNK_PREFIX))
        is not None
    }
    facts.supported_dimensions = frozenset(discovered)
    facts.max_dimensions = MILVUS_CAPABILITIES.max_dimensions
    facts.vector_dimensions = dimensions
    _logger.info(
        "schema_facts_read",
        "Milvus 向量集合维数已读到",
        dimensions=facts.vector_dimensions,
        supported=sorted(facts.supported_dimensions),
        max_dimensions=facts.max_dimensions,
    )
