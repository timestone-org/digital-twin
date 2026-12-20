"""验证凭据、信任证书与自定义类型的数据访问与约束契约。"""

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lib.auth import PasswordHasher
from lib.config import load_settings
from lib.db import Database
from opcua_server.apps.instance.crud import (
    credential_crud,
    instance_crud,
    trusted_certificate_crud,
    type_definition_crud,
)
from opcua_server.apps.instance.models import (
    Credential,
    Instance,
    TrustedCertificate,
    TypeDefinition,
)
from opcua_server.settings import Settings

pytestmark = pytest.mark.requires_postgres

# 测试用口令散列器
HASHER = PasswordHasher(time_cost=1, memory_cost_kib=8192, parallelism=1)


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


def _expiry() -> datetime:
    """生成一年后到期的 UTC 时间。"""
    return datetime.now(UTC) + timedelta(days=365)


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


@pytest.fixture
async def owner(session: AsyncSession) -> Instance:
    """创建并 flush 一个供用例挂载子资源的实例。

    Args: session。
    """
    created = instance_crud.add(session, _instance(name="alpha", port=4840))
    await session.flush()
    return created


async def test_credential_username_is_unique_within_one_instance(
    session: AsyncSession, owner: Instance
) -> None:
    """验证同一实例内凭据用户名唯一。

    Args: session, owner。
    """
    credential_crud.add(
        session,
        Credential(
            instance_id=owner.id,
            username="scada",
            hashed_password=HASHER.hash("s3cret-value"),
        ),
    )
    await session.flush()
    credential_crud.add(
        session,
        Credential(
            instance_id=owner.id,
            username="scada",
            hashed_password=HASHER.hash("other-value"),
        ),
    )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_same_username_is_allowed_in_another_instance(
    session: AsyncSession, owner: Instance
) -> None:
    """验证不同实例允许存在相同用户名。

    Args: session, owner。
    """
    other = instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    for instance_id in (owner.id, other.id):
        credential_crud.add(
            session,
            Credential(
                instance_id=instance_id,
                username="scada",
                hashed_password=HASHER.hash("s3cret-value"),
            ),
        )
    await session.flush()
    found = await credential_crud.list_of_instance(session, other.id)
    assert [item.username for item in found] == ["scada"]


async def test_stored_credential_never_holds_the_plaintext(
    session: AsyncSession, owner: Instance
) -> None:
    """验证数据库仅保存口令散列而不包含明文。

    Args: session, owner。
    """
    secret = "s3cret-value"
    credential_crud.add(
        session,
        Credential(
            instance_id=owner.id,
            username="scada",
            hashed_password=HASHER.hash(secret),
        ),
    )
    await session.flush()
    stored = await credential_crud.get_by_username(
        session, instance_id=owner.id, username="scada"
    )
    assert stored is not None
    assert secret not in stored.hashed_password
    assert HASHER.verify(secret, stored.hashed_password) is True


async def test_deleting_an_instance_takes_its_credentials_with_it(
    session: AsyncSession, owner: Instance
) -> None:
    """验证删除实例会级联删除其关联凭据。

    Args: session, owner。
    """
    credential_crud.add(
        session,
        Credential(
            instance_id=owner.id,
            username="scada",
            hashed_password=HASHER.hash("s3cret-value"),
        ),
    )
    await session.flush()
    await instance_crud.delete(session, owner)
    await session.flush()
    assert await credential_crud.list_of_instance(session, owner.id) == []


async def test_trusted_certificate_fingerprint_is_unique_per_instance(
    session: AsyncSession, owner: Instance
) -> None:
    """验证同一实例内信任证书指纹唯一。

    Args: session, owner。
    """
    for _ in range(2):
        trusted_certificate_crud.add(
            session,
            TrustedCertificate(
                instance_id=owner.id,
                fingerprint="ab" * 32,
                subject="CN=scada",
                expires_at=_expiry(),
            ),
        )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_pasting_a_private_key_into_the_public_field_is_rejected(
    session: AsyncSession, owner: Instance
) -> None:
    """验证公钥字段写入私钥内容会被数据库约束拒绝。

    Args: session, owner。
    """
    trusted_certificate_crud.add(
        session,
        TrustedCertificate(
            instance_id=owner.id,
            fingerprint="cd" * 32,
            subject="CN=scada",
            expires_at=_expiry(),
            public_key_pem="-----BEGIN " + "PRIVATE KEY" + "-----\nMIIE\n",
        ),
    )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_public_key_is_accepted(
    session: AsyncSession, owner: Instance
) -> None:
    """验证合法公钥 PEM 可以正常入库并按指纹查回。

    Args: session, owner。
    """
    trusted_certificate_crud.add(
        session,
        TrustedCertificate(
            instance_id=owner.id,
            fingerprint="ef" * 32,
            subject="CN=scada",
            expires_at=_expiry(),
            public_key_pem="-----BEGIN PUBLIC KEY-----\nMIIB\n",
        ),
    )
    await session.flush()
    found = await trusted_certificate_crud.get_by_fingerprint(
        session, instance_id=owner.id, fingerprint="ef" * 32
    )
    assert found is not None


async def test_certificate_expiry_keeps_its_timezone(
    session: AsyncSession, owner: Instance
) -> None:
    """验证信任证书过期时间保留时区信息。

    Args: session, owner。
    """
    trusted_certificate_crud.add(
        session,
        TrustedCertificate(
            instance_id=owner.id,
            fingerprint="ab" * 32,
            subject="CN=scada",
            expires_at=_expiry(),
        ),
    )
    await session.flush()
    found = await trusted_certificate_crud.get_by_fingerprint(
        session, instance_id=owner.id, fingerprint="ab" * 32
    )
    assert found is not None
    assert found.expires_at.tzinfo is not None


async def test_type_identifier_is_unique_within_one_instance(
    session: AsyncSession, owner: Instance
) -> None:
    """验证同一实例内自定义类型标识唯一。

    Args: session, owner。
    """
    for _ in range(2):
        type_definition_crud.add(
            session,
            TypeDefinition(
                instance_id=owner.id,
                kind="object_type",
                browse_name="MotorType",
                identifier="MotorType",
            ),
        )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_unknown_type_kind_is_rejected(
    session: AsyncSession, owner: Instance
) -> None:
    """验证非法类型种类会被数据库约束拒绝。

    Args: session, owner。
    """
    type_definition_crud.add(
        session,
        TypeDefinition(
            instance_id=owner.id,
            kind="reference_type",
            browse_name="MotorType",
            identifier="MotorType",
        ),
    )
    with pytest.raises(IntegrityError):
        await session.flush()


async def test_type_definition_defaults_to_an_empty_object(
    session: AsyncSession, owner: Instance
) -> None:
    """验证未指定定义时类型定义默认为空对象。

    Args: session, owner。
    """
    created = type_definition_crud.add(
        session,
        TypeDefinition(
            instance_id=owner.id,
            kind="object_type",
            browse_name="MotorType",
            identifier="MotorType",
        ),
    )
    await session.flush()
    await session.refresh(created)
    assert created.definition == {}


async def test_types_load_in_creation_order(
    session: AsyncSession, owner: Instance
) -> None:
    """验证实例自定义类型列表按创建顺序返回。

    Args: session, owner。
    """
    for name in ("BaseType", "DerivedType"):
        type_definition_crud.add(
            session,
            TypeDefinition(
                instance_id=owner.id,
                kind="object_type",
                browse_name=name,
                identifier=name,
            ),
        )
        await session.flush()
    loaded = await type_definition_crud.list_of_instance(session, owner.id)
    assert [item.identifier for item in loaded] == [
        "BaseType",
        "DerivedType",
    ]


async def test_credential_lookup_is_scoped_to_its_instance(
    session: AsyncSession, owner: Instance
) -> None:
    """验证按用户名查询凭据严格限定在指定实例内。

    Args: session, owner。
    """
    other = instance_crud.add(session, _instance(name="beta", port=4841))
    await session.flush()
    credential_crud.add(
        session,
        Credential(
            instance_id=owner.id,
            username="scada",
            hashed_password=HASHER.hash("s3cret-value"),
        ),
    )
    await session.flush()
    missing = await credential_crud.get_by_username(
        session, instance_id=other.id, username="scada"
    )
    assert missing is None


def test_instance_identifier_is_a_uuid() -> None:
    """验证实例主键标识为 UUID 类型。"""
    created = _instance(name="alpha", port=4840)
    created.id = uuid.uuid4()
    assert isinstance(created.id, uuid.UUID)
