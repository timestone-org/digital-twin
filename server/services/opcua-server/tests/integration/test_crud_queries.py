"""验证实例、节点、类型与信任证书列表查询及端口反查契约。"""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lib.config import load_settings
from lib.db import Database
from opcua_server.apps.instance.crud import (
    instance_crud,
    node_crud,
    trusted_certificate_crud,
    type_definition_crud,
)
from opcua_server.apps.instance.models import (
    Instance,
    Node,
    TrustedCertificate,
    TypeDefinition,
)
from opcua_server.settings import Settings

pytestmark = pytest.mark.requires_postgres

PAGE_LIMIT = 50  # 分页查询上限


def _instance(*, name: str, port: int) -> Instance:
    """构造测试实例模型。

    Args: name, port。
    """
    return Instance(
        name=name,
        port=port,
        namespace_uri=f"urn:digitaltwin:{name}",
        security_policies=["NoSecurity"],
    )


@pytest.fixture(scope="module")
def settings() -> Settings:
    """加载当前服务配置。"""
    return load_settings(Settings)


@pytest.fixture
async def session(settings: Settings) -> AsyncIterator[AsyncSession]:
    """提供隔离的测试数据库会话。

    Args: settings。
    """
    database = Database(
        dsn=settings.dsn(), search_path=settings.postgres_schema
    )
    connection = await database.engine.connect()
    transaction = await connection.begin()
    maker = async_sessionmaker(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    async with maker() as opened:
        yield opened
    await transaction.rollback()
    await connection.close()
    await database.dispose()


async def test_get_by_port_finds_the_instance_holding_it(
    session: AsyncSession,
) -> None:
    """验证按已占用端口可反查到对应实例。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    found = await instance_crud.get_by_port(session, 4841)
    assert found is not None
    assert found.name == "beta"


async def test_get_by_port_returns_nothing_for_a_free_port(
    session: AsyncSession,
) -> None:
    """验证按空闲端口查询返回空。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    assert await instance_crud.get_by_port(session, 4859) is None


async def test_count_all_tracks_the_instance_total(
    session: AsyncSession,
) -> None:
    """验证实例总数计数随新增实例递增。

    Args: session。
    """
    before = await instance_crud.count_all(session)
    instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    assert await instance_crud.count_all(session) == before + 1


async def test_instance_keyword_filter_ignores_letter_case(
    session: AsyncSession,
) -> None:
    """验证实例关键字过滤忽略大小写。

    Args: session。
    """
    instance_crud.add(session, _instance(name="Alpha", port=4840))
    instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    statement = instance_crud.build_query(keyword="ALP")
    rows, total = await instance_crud.list_page(
        session, statement=statement, offset=0, limit=PAGE_LIMIT
    )
    assert total == 1
    assert rows[0].name == "Alpha"


async def test_instance_query_without_keyword_returns_everything(
    session: AsyncSession,
) -> None:
    """验证未传入关键字时返回全部实例。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    statement = instance_crud.build_query(keyword=None)
    _, total = await instance_crud.list_page(
        session, statement=statement, offset=0, limit=PAGE_LIMIT
    )
    assert total >= 2


async def test_node_query_is_scoped_to_one_instance(
    session: AsyncSession,
) -> None:
    """验证节点列表查询严格限定在指定实例内。

    Args: session。
    """
    first = instance_crud.add(session, _instance(name="alpha", port=4840))
    second = instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    node_crud.add(
        session,
        Node(
            instance_id=first.id,
            browse_name="Temperature",
            node_class="variable",
            identifier="Temperature",
            data_type="double",
        ),
    )
    node_crud.add(
        session,
        Node(
            instance_id=second.id,
            browse_name="Temperature",
            node_class="variable",
            identifier="Temperature",
            data_type="double",
        ),
    )
    await session.flush()
    statement = node_crud.build_query(instance_id=first.id, keyword=None)
    _, total = await node_crud.list_page(
        session, statement=statement, offset=0, limit=PAGE_LIMIT
    )
    assert total == 1


async def test_node_keyword_filter_matches_browse_name(
    session: AsyncSession,
) -> None:
    """验证节点关键字过滤可匹配浏览名与标识。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    for name in ("Temperature", "Pressure"):
        node_crud.add(
            session,
            Node(
                instance_id=owner.id,
                browse_name=name,
                node_class="variable",
                identifier=f"sensor-{name}",
                data_type="double",
            ),
        )
    await session.flush()
    for keyword in ("temp", "sensor-temperature", "ns=2;s=sensor-Temperature"):
        statement = node_crud.build_query(instance_id=owner.id, keyword=keyword)
        rows, total = await node_crud.list_page(
            session, statement=statement, offset=0, limit=PAGE_LIMIT
        )
        assert total == 1, keyword
        assert rows[0].browse_name == "Temperature"


async def test_type_query_filters_by_kind(session: AsyncSession) -> None:
    """验证自定义类型查询可按种类过滤。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    for kind, name in (
        ("object_type", "MotorType"),
        ("variable_type", "SpeedType"),
    ):
        type_definition_crud.add(
            session,
            TypeDefinition(
                instance_id=owner.id,
                kind=kind,
                browse_name=name,
                identifier=name,
            ),
        )
    await session.flush()
    statement = type_definition_crud.build_query(
        instance_id=owner.id, kind="object_type"
    )
    rows, total = await type_definition_crud.list_page(
        session, statement=statement, offset=0, limit=PAGE_LIMIT
    )
    assert total == 1
    assert rows[0].identifier == "MotorType"


async def test_type_query_without_kind_returns_every_kind(
    session: AsyncSession,
) -> None:
    """验证未指定种类时返回全部类型。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    for kind, name in (
        ("object_type", "MotorType"),
        ("data_type", "AlarmCode"),
    ):
        type_definition_crud.add(
            session,
            TypeDefinition(
                instance_id=owner.id,
                kind=kind,
                browse_name=name,
                identifier=name,
            ),
        )
    await session.flush()
    statement = type_definition_crud.build_query(
        instance_id=owner.id, kind=None
    )
    _, total = await type_definition_crud.list_page(
        session, statement=statement, offset=0, limit=PAGE_LIMIT
    )
    assert total == 2


async def test_type_lookup_by_identifier_is_scoped_to_its_instance(
    session: AsyncSession,
) -> None:
    """验证按标识查询自定义类型严格限定在指定实例内。

    Args: session。
    """
    first = instance_crud.add(session, _instance(name="alpha", port=4840))
    second = instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    type_definition_crud.add(
        session,
        TypeDefinition(
            instance_id=first.id,
            kind="object_type",
            browse_name="MotorType",
            identifier="MotorType",
        ),
    )
    await session.flush()
    found = await type_definition_crud.get_by_identifier(
        session, instance_id=first.id, identifier="MotorType"
    )
    missing = await type_definition_crud.get_by_identifier(
        session, instance_id=second.id, identifier="MotorType"
    )
    assert found is not None
    assert missing is None


async def test_trusted_certificates_list_per_instance(
    session: AsyncSession,
) -> None:
    """验证按实例查询全部信任证书列表。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    expiry = datetime.now(UTC) + timedelta(days=30)
    for index, subject in enumerate(("CN=scada", "CN=mes")):
        trusted_certificate_crud.add(
            session,
            TrustedCertificate(
                instance_id=owner.id,
                fingerprint=f"{index:02x}" * 32,
                subject=subject,
                expires_at=expiry,
            ),
        )
    await session.flush()
    loaded = await trusted_certificate_crud.list_of_instance(session, owner.id)
    assert [item.subject for item in loaded] == ["CN=mes", "CN=scada"]
