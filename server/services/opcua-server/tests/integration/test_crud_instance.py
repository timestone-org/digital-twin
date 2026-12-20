"""验证实例与节点的数据访问契约：唯一约束、级联删除、端口占用与树查询。"""

import uuid
from collections.abc import AsyncIterator

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lib.config import load_settings
from lib.db import Database
from opcua_server.apps.instance.crud import instance_crud, node_crud
from opcua_server.apps.instance.models import Instance, Node
from opcua_server.settings import Settings

pytestmark = pytest.mark.requires_postgres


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


def _node(
    *, instance_id: uuid.UUID, identifier: str, **overrides: object
) -> Node:
    """构造测试节点模型。

    Args: instance_id, identifier, overrides。
    """
    fields: dict[str, object] = {
        "instance_id": instance_id,
        "browse_name": identifier,
        "node_class": "variable",
        "identifier": identifier,
        "identifier_kind": "string",
        "data_type": "double",
    }
    fields.update(overrides)
    return Node(**fields)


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


async def test_instance_name_is_rejected_when_already_taken(
    session: AsyncSession,
) -> None:
    """验证重复实例名称会被唯一约束拒绝。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    instance_crud.add(session, _instance(name="alpha", port=4841))
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_instance_port_is_rejected_when_already_taken(
    session: AsyncSession,
) -> None:
    """验证重复实例端口会被唯一约束拒绝。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    instance_crud.add(session, _instance(name="beta", port=4840))
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_taken_ports_reports_every_allocated_port(
    session: AsyncSession,
) -> None:
    """验证已占用端口查询返回全部已分配端口。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    instance_crud.add(session, _instance(name="beta", port=4842))
    await session.flush()
    taken = await instance_crud.taken_ports(session)
    assert {4840, 4842} <= taken


async def test_instance_defaults_to_stopped_without_pending_restart(
    session: AsyncSession,
) -> None:
    """验证新建实例默认处于停止状态且无待重启变更。

    Args: session。
    """
    created = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    await session.refresh(created)
    assert created.desired_state == "stopped"
    assert created.has_pending_restart is False
    assert created.is_anonymous_allowed is False


async def test_unknown_security_policy_is_rejected(
    session: AsyncSession,
) -> None:
    """验证未知安全策略名会被约束拒绝。

    Args: session。
    """
    rejected = _instance(name="alpha", port=4840)
    rejected.security_policies = ["Basic128Rsa15_Sign"]
    instance_crud.add(session, rejected)
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_empty_security_policy_set_is_rejected(
    session: AsyncSession,
) -> None:
    """验证空安全策略集合会被约束拒绝。

    Args: session。
    """
    rejected = _instance(name="alpha", port=4840)
    rejected.security_policies = []
    instance_crud.add(session, rejected)
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_get_by_name_finds_the_instance(session: AsyncSession) -> None:
    """验证可按名称查回实例。

    Args: session。
    """
    instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    found = await instance_crud.get_by_name(session, "alpha")
    assert found is not None
    assert found.port == 4840


async def test_autostart_set_lists_only_flagged_instances(
    session: AsyncSession,
) -> None:
    """验证自启动集合仅返回标记了自启动的实例。

    Args: session。
    """
    flagged = _instance(name="alpha", port=4840)
    flagged.is_autostart = True
    instance_crud.add(session, flagged)
    instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    names = {item.name for item in await instance_crud.autostart_set(session)}
    assert "alpha" in names
    assert "beta" not in names


async def test_node_identifier_is_unique_within_one_instance(
    session: AsyncSession,
) -> None:
    """验证同一实例内节点标识唯一。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    node_crud.add(session, _node(instance_id=owner.id, identifier="Temp"))
    await session.flush()
    node_crud.add(session, _node(instance_id=owner.id, identifier="Temp"))
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_same_identifier_is_allowed_in_another_instance(
    session: AsyncSession,
) -> None:
    """验证不同实例允许使用相同节点标识。

    Args: session。
    """
    first = instance_crud.add(session, _instance(name="alpha", port=4840))
    second = instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    node_crud.add(session, _node(instance_id=first.id, identifier="Temp"))
    node_crud.add(session, _node(instance_id=second.id, identifier="Temp"))
    await session.flush()
    assert await node_crud.count_of_instance(session, first.id) == 1


async def test_numeric_identifier_must_be_digits(
    session: AsyncSession,
) -> None:
    """验证数字类型标识非纯数字时会被约束拒绝。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    node_crud.add(
        session,
        _node(
            instance_id=owner.id,
            identifier="not-a-number",
            identifier_kind="numeric",
        ),
    )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_unknown_data_type_is_rejected(session: AsyncSession) -> None:
    """验证未知节点数据类型会被约束拒绝。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    node_crud.add(
        session,
        _node(instance_id=owner.id, identifier="Temp", data_type="decimal128"),
    )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_deleting_an_instance_takes_its_nodes_with_it(
    session: AsyncSession,
) -> None:
    """验证删除实例会级联删除其所有节点。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    node_crud.add(session, _node(instance_id=owner.id, identifier="Temp"))
    await session.flush()
    await instance_crud.delete(session, owner)
    await session.flush()
    assert await node_crud.count_of_instance(session, owner.id) == 0


async def test_children_of_returns_direct_children_only(
    session: AsyncSession,
) -> None:
    """验证直接子节点查询不包含更深层后代节点。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    root = node_crud.add(
        session,
        _node(instance_id=owner.id, identifier="Root", node_class="object"),
    )
    await session.flush()
    child = node_crud.add(
        session,
        _node(instance_id=owner.id, identifier="Child", parent_id=root.id),
    )
    await session.flush()
    node_crud.add(
        session,
        _node(
            instance_id=owner.id, identifier="Grandchild", parent_id=child.id
        ),
    )
    await session.flush()
    names = {
        item.identifier
        for item in await node_crud.children_of(session, root.id)
    }
    assert names == {"Child"}


async def test_list_of_instance_returns_the_whole_address_space(
    session: AsyncSession,
) -> None:
    """验证查询实例全量节点返回完整地址空间。

    Args: session。
    """
    owner = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    for index in range(3):
        node_crud.add(
            session, _node(instance_id=owner.id, identifier=f"Node{index}")
        )
    await session.flush()
    loaded = await node_crud.list_of_instance(session, owner.id)
    assert len(loaded) == 3


async def test_get_by_identifier_scopes_the_lookup_to_one_instance(
    session: AsyncSession,
) -> None:
    """验证按标识查询节点严格限定在指定实例内。

    Args: session。
    """
    first = instance_crud.add(session, _instance(name="alpha", port=4840))
    second = instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    node_crud.add(session, _node(instance_id=first.id, identifier="Temp"))
    await session.flush()
    missing = await node_crud.get_by_identifier(
        session, instance_id=second.id, identifier="Temp"
    )
    assert missing is None
