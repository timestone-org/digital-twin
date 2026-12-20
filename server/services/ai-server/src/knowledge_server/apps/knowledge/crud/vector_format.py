"""提供向量存储布局选择与参数文本编码辅助能力。"""

from collections.abc import Sequence

from sqlalchemy import text
from sqlalchemy.sql.elements import TextClause

from knowledge_server.settings import WIDE_EMBEDDING_DIMENSIONS

_VECTOR_TABLES = (  # 随维度切换的向量表名
    "kb_chunk_embeddings",
    "kb_generation_embeddings",
    "kb_ingest_vectors",
)


def vector_table(table: str, dimensions: int) -> str:
    """按向量维度返回对应的目标表名。Args: table, dimensions。"""
    if dimensions == WIDE_EMBEDDING_DIMENSIONS:
        return f"{table}_2048"
    return table


def vector_statement(statement: TextClause, dimensions: int) -> TextClause:
    """按向量维度切换查询语句的向量布局。Args: statement, dimensions。"""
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
    """将向量序列编码为可绑定参数文本。Args: vector。"""
    return "[" + ",".join(repr(float(value)) for value in vector) + "]"
