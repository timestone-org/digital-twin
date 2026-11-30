"""pgvector 绑定参数使用的数值字面量。"""

from collections.abc import Sequence

from sqlalchemy import text
from sqlalchemy.sql.elements import TextClause

from knowledge_server.settings import WIDE_EMBEDDING_DIMENSIONS

_VECTOR_TABLES = (
    "kb_chunk_embeddings",
    "kb_generation_embeddings",
    "kb_ingest_vectors",
)


def vector_table(table: str, dimensions: int) -> str:
    """按物理向量宽度选择迁移创建的表。Args: table, dimensions。"""
    if dimensions == WIDE_EMBEDDING_DIMENSIONS:
        return f"{table}_2048"
    return table


def vector_statement(statement: TextClause, dimensions: int) -> TextClause:
    """切换固定 SQL 模板中的向量布局。Args: statement, dimensions。"""
    if dimensions != WIDE_EMBEDDING_DIMENSIONS:
        return statement
    sql = statement.text
    for table in _VECTOR_TABLES:
        sql = sql.replace(table, vector_table(table, dimensions))
    return text(
        sql.replace("knowledge.vector", "knowledge.halfvec").replace(
            '"knowledge".vector', '"knowledge".halfvec'
        )
    )


def literal(vector: Sequence[float]) -> str:
    """将向量编码成驱动可绑定的文本。Args: vector。"""
    return "[" + ",".join(repr(float(value)) for value in vector) + "]"
