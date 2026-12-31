"""OPC UA 实例与节点搜索的 LIKE 转义及前导零数值 NodeId 检索单测。"""

import uuid
from typing import Any

import sqlalchemy as sa
from sqlalchemy import Column, MetaData, Select, String, Table
from sqlalchemy.dialects import postgresql

from opcua_server.apps.instance.crud import instance_crud, node_crud
from opcua_server.apps.instance.models import Node
from opcua_server.apps.instance.services.presenter import node_id_of


def _compile_pg(statement: Select[Any]) -> tuple[str, dict[str, object]]:
    """将查询语句编译为 PostgreSQL SQL 与参数字典。Args: statement。"""
    compiled = statement.compile(dialect=postgresql.asyncpg.dialect())
    return str(compiled), dict(compiled.params)


def test_instance_and_node_search_escape_like_wildcards() -> None:
    """验证实例与节点关键词搜索会转义 LIKE 通配符与转义符。"""
    keyword = r"line_01%50\a"
    expected_pattern = r"%line\_01\%50\\a%"

    queries: tuple[Select[Any], ...] = (
        instance_crud.build_query(keyword=keyword),
        node_crud.build_query(instance_id=uuid.uuid4(), keyword=keyword),
    )
    for statement in queries:
        sql, params = _compile_pg(statement)
        assert "ESCAPE '\\\\'" in sql
        assert expected_pattern in params.values()


def test_canonical_numeric_node_id_search_matches_legacy_leading_zeros() -> (
    None
):
    """按展示口径 `ns=2;i=7` 搜索可命中历史前导零 `007`，且不误匹配字符串。"""
    instance_id = uuid.uuid4()
    metadata = MetaData()
    nodes = Table(
        "opcua_nodes",
        metadata,
        Column("id", String(36), primary_key=True),
        Column("instance_id", String(36), nullable=False),
        Column("browse_name", String(128), nullable=False),
        Column("identifier", String(128), nullable=False),
        Column("identifier_kind", String(16), nullable=False),
    )
    engine = sa.create_engine("sqlite:///:memory:")
    metadata.create_all(engine)

    legacy_seven = Node(
        id=uuid.uuid4(),
        instance_id=instance_id,
        browse_name="TempSensor",
        node_class="variable",
        identifier="007",
        identifier_kind="numeric",
    )
    assert node_id_of(legacy_seven) == "ns=2;i=7"

    seed_rows = [
        ("legacy-007", "TempSensor", "007", "numeric"),
        ("legacy-000", "ZeroNode", "000", "numeric"),
        ("string-007", "StringSameId", "007", "string"),
        ("numeric-70", "SeventyNode", "070", "numeric"),
        ("bad-legacy", "CorruptNode", "not_a_number", "numeric"),
    ]
    with engine.begin() as connection:
        for row_id, browse_name, identifier, kind in seed_rows:
            connection.execute(
                nodes.insert().values(
                    id=row_id,
                    instance_id=str(instance_id),
                    browse_name=browse_name,
                    identifier=identifier,
                    identifier_kind=kind,
                )
            )

        def query_ids(keyword: str) -> list[str]:
            """按关键字查询匹配的节点标识列表。Args: keyword。"""
            statement = node_crud.build_query(
                instance_id=instance_id, keyword=keyword
            ).with_only_columns(Node.id)
            compiled = statement.compile(
                dialect=sa.dialects.sqlite.dialect(paramstyle="named")
            )
            params = dict(compiled.params)
            params["instance_id_1"] = str(instance_id)
            sql = str(compiled).replace("opcua.opcua_nodes", "opcua_nodes")
            rows = connection.execute(sa.text(sql), params).mappings().all()
            return [str(row["id"]) for row in rows]

        assert query_ids("ns=2;i=7") == ["legacy-007"]
        assert query_ids("ns=2;i=007") == ["legacy-007"]
        assert query_ids("ns=2;i=0") == ["legacy-000"]
        assert query_ids("ns=2;s=007") == ["string-007"]
        assert query_ids("ns=2;i=not_a_number") == ["bad-legacy"]
        assert query_ids("ns=2;i=4294967296") == []
        assert query_ids("ns=2;i=") == []


async def test_has_numeric_alias_matches_leading_zeros_only_for_numeric() -> (
    None
):
    """验证数值标识别名查询仅命中同实例的数值节点且兼容三方言 SQL。"""
    instance_id = uuid.uuid4()
    other_instance_id = uuid.uuid4()
    metadata = MetaData()
    nodes = Table(
        "opcua_nodes",
        metadata,
        Column("id", String(36), primary_key=True),
        Column("instance_id", String(36), nullable=False),
        Column("identifier", String(128), nullable=False),
        Column("identifier_kind", String(16), nullable=False),
    )
    engine = sa.create_engine("sqlite:///:memory:")
    metadata.create_all(engine)

    with engine.begin() as connection:
        for row_id, owner_id, identifier, kind in (
            ("legacy-007", str(instance_id), "007", "numeric"),
            ("legacy-000", str(instance_id), "000", "numeric"),
            ("string-009", str(instance_id), "009", "string"),
            ("numeric-70", str(instance_id), "070", "numeric"),
            ("other-008", str(other_instance_id), "008", "numeric"),
        ):
            connection.execute(
                nodes.insert().values(
                    id=row_id,
                    instance_id=owner_id,
                    identifier=identifier,
                    identifier_kind=kind,
                )
            )

        compiled_pg_sql: list[str] = []

        class _SqliteAsyncSession:
            """将异步 execute 转发到内存 SQLite 并记录 PG 编译语句。"""

            async def execute(self, statement: Select[Any]) -> Any:
                """在内存 SQLite 中执行查询并返回结果代理。Args: statement。"""
                pg_sql, _ = _compile_pg(statement)
                compiled_pg_sql.append(pg_sql)
                compiled = statement.compile(
                    dialect=sa.dialects.sqlite.dialect(paramstyle="named")
                )
                params = {
                    key: str(value) if isinstance(value, uuid.UUID) else value
                    for key, value in compiled.params.items()
                }
                sql = str(compiled).replace("opcua.opcua_nodes", "opcua_nodes")
                return connection.execute(sa.text(sql), params)

        session: Any = _SqliteAsyncSession()
        assert (
            await node_crud.has_numeric_alias(
                session, instance_id=instance_id, canonical_identifier="7"
            )
            is True
        )
        assert (
            await node_crud.has_numeric_alias(
                session, instance_id=instance_id, canonical_identifier="9"
            )
            is False
        )
        assert (
            await node_crud.has_numeric_alias(
                session, instance_id=instance_id, canonical_identifier="8"
            )
            is False
        )
        assert (
            await node_crud.has_numeric_alias(
                session, instance_id=instance_id, canonical_identifier="70"
            )
            is True
        )
        assert "TRIM(LEADING" in compiled_pg_sql[0]
