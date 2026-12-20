"""实例创建并发锁、端口池口径、PKI 清理及安全配置父行并发防护测试。"""

from __future__ import annotations

import asyncio
import gc
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from opcua_server.apps.instance.crud import instance_crud
from opcua_server.apps.instance.errors import InstanceNotFound
from opcua_server.apps.instance.runtime.pki import PkiStore
from opcua_server.apps.instance.runtime.ports import PortAllocator
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    CredentialCreateIn,
    InstanceCreateIn,
    TrustedCertificateCreateIn,
)
from opcua_server.apps.instance.services.instance_service import InstanceService
from opcua_server.apps.instance.services.security_service import (
    SecurityService,
    _parse_certificate,
)


def _make_cert_pem(
    *,
    subject_attrs: list[x509.NameAttribute[str]],
    san_entries: list[x509.GeneralName] | None = None,
) -> str:
    """生成测试用自签名 PEM 证书。Args: subject_attrs, san_entries。"""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.now(UTC)
    builder = (
        x509.CertificateBuilder()
        .subject_name(x509.Name(subject_attrs))
        .issuer_name(
            x509.Name([x509.NameAttribute(x509.oid.NameOID.COMMON_NAME, "ca")])
        )
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=7))
    )
    if san_entries is not None:
        builder = builder.add_extension(
            x509.SubjectAlternativeName(san_entries), critical=True
        )
    cert = builder.sign(key, hashes.SHA256())
    return cert.public_bytes(serialization.Encoding.PEM).decode("ascii")


def _fk_error(constraint_name: str) -> IntegrityError:
    """构造带指定约束名的模拟外键冲突异常。Args: constraint_name。"""
    driver_error = Exception(constraint_name)
    driver_error.constraint_name = constraint_name  # type: ignore[attr-defined]  # 模拟 asyncpg 属性
    orig = Exception(constraint_name)
    orig.__cause__ = driver_error
    return IntegrityError("INSERT", {}, orig)


async def test_lock_creation_executes_pg_advisory_xact_lock() -> None:
    """验证实例创建锁会执行事务级咨询锁语句。"""
    statements: list[Any] = []

    class _Session:
        """记录执行 SQL 语句的模拟会话。"""

        async def execute(self, statement: object) -> None:
            """保存收到的语句对象。Args: statement。"""
            statements.append(statement)

    await instance_crud.lock_creation(cast(AsyncSession, _Session()))
    compiled = str(statements[0].compile(dialect=postgresql.dialect()))
    assert "pg_advisory_xact_lock" in compiled


async def test_create_instance_locks_creation_before_capacity_and_port(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建实例先加锁再做容量与端口校验。Args: monkeypatch。"""
    order: list[str] = []
    session = AsyncMock(spec=AsyncSession)

    class _FakeDb:
        """提供模拟数据库会话的上下文。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟异步会话。"""
            yield session

    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            ports=PortAllocator((4840, 4841)),
            max_instances=2,
            find=lambda _id: None,
        ),
    )
    realtime = SimpleNamespace(declare=AsyncMock(), revoke=AsyncMock())
    service = InstanceService(
        database=cast(Database, _FakeDb()),
        supervisor=supervisor,
        realtime=cast(Any, realtime),
        advertised_host=None,
    )

    async def fake_lock(_session: object) -> None:
        """记录创建锁执行顺序。Args: _session。"""
        order.append("lock_creation")

    async def fake_guard(_session: object, _name: str) -> None:
        """记录容量校验执行顺序。Args: _session, _name。"""
        order.append("guard_capacity")

    async def fake_port(_session: object, _wanted: int | None) -> int:
        """记录端口分配执行顺序并返回测试端口。Args: _session, _wanted。"""
        order.append("resolve_port")
        return 4840

    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.instance_crud.lock_creation",
        fake_lock,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.instance_crud.add",
        lambda _s, _row: None,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.flush_or_conflict",
        AsyncMock(),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.commit_before_receipt",
        AsyncMock(),
    )
    monkeypatch.setattr(service, "_guard_capacity", fake_guard)
    monkeypatch.setattr(service, "_resolve_port", fake_port)
    monkeypatch.setattr(
        service,
        "_present",
        AsyncMock(return_value=SimpleNamespace(id=uuid.uuid4())),
    )

    await service.create_instance(
        InstanceCreateIn(
            name="line-1",
            endpoint_path="/line1",
            namespace_uri="urn:test:line1",
            security_policies=["NoSecurity"],
        )
    )
    assert order == ["lock_creation", "guard_capacity", "resolve_port"]


async def test_port_pool_ignores_out_of_pool_ports_in_used_and_available(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证端口池统计忽略池外已占端口。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)

    class _FakeDb:
        """提供模拟数据库会话的上下文。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟异步会话。"""
            yield session

    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            ports=PortAllocator((4840, 4841, 4842)), max_instances=3
        ),
    )
    service = InstanceService(
        database=cast(Database, _FakeDb()),
        supervisor=supervisor,
        realtime=cast(Any, SimpleNamespace()),
        advertised_host=None,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.instance_crud.taken_ports",
        AsyncMock(return_value=frozenset({4840, 9999, 10000})),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.instance_crud.count_all",
        AsyncMock(return_value=3),
    )

    pool = await service.port_pool()
    assert pool.total == 3
    assert pool.used == 1
    assert pool.available == 2
    assert pool.free_ports == [4841, 4842]
    assert pool.used + pool.available == pool.total


def test_parse_certificate_fallbacks_for_empty_subject_dn() -> None:
    """验证空主题证书按 SAN 或指纹回退生成显示主题。"""
    uri_pem = _make_cert_pem(
        subject_attrs=[],
        san_entries=[x509.UniformResourceIdentifier("urn:scada:client-1")],
    )
    assert _parse_certificate(uri_pem).subject == "urn:scada:client-1"

    dns_pem = _make_cert_pem(
        subject_attrs=[],
        san_entries=[x509.DNSName("plc.local")],
    )
    assert _parse_certificate(dns_pem).subject == "plc.local"

    bare_pem = _make_cert_pem(subject_attrs=[], san_entries=None)
    parsed = _parse_certificate(bare_pem)
    assert parsed.subject == f"sha256:{parsed.fingerprint[:16]}"


async def test_pki_remove_and_supervisor_weak_locks(tmp_path: Path) -> None:
    """验证证书清理幂等性及实例锁对象回收。Args: tmp_path。"""
    store = PkiStore(tmp_path, valid_days=30)
    instance_id = uuid.uuid4()
    material = await store.ensure(
        instance_id,
        application_uri=f"urn:test:{instance_id}",
        hostname="localhost",
    )
    cert_tmp = material.certificate_path.with_name(
        f"{material.certificate_path.name}.tmp"
    )
    key_tmp = material.private_key_path.with_name(
        f"{material.private_key_path.name}.tmp"
    )
    cert_tmp.write_bytes(b"tmp")
    key_tmp.write_bytes(b"tmp")

    await store.remove(instance_id)
    assert not material.certificate_path.exists()
    assert not material.private_key_path.exists()
    assert not cert_tmp.exists()
    assert not key_tmp.exists()
    await store.remove(instance_id)

    supervisor = InstanceSupervisor(
        ports=PortAllocator((4840, 4841)), pki=store, max_instances=2
    )
    lock = supervisor._lock_of(instance_id)
    assert instance_id in supervisor._locks
    del lock
    gc.collect()
    assert instance_id not in supervisor._locks


async def test_delete_instance_cleans_pki_and_tolerates_oserror(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删实例会清证书且容忍文件错误。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)

    class _FakeDb:
        """提供模拟数据库会话的上下文。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟异步会话。"""
            yield session

    remove_mock = AsyncMock(side_effect=OSError("disk busy"))
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            stop=AsyncMock(),
            remove_certificate=remove_mock,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    realtime = SimpleNamespace(revoke=AsyncMock())
    service = InstanceService(
        database=cast(Database, _FakeDb()),
        supervisor=supervisor,
        realtime=cast(Any, realtime),
        advertised_host=None,
    )
    instance_id = uuid.uuid4()
    monkeypatch.setattr(
        service,
        "_require",
        AsyncMock(return_value=SimpleNamespace(id=instance_id)),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service.instance_crud.delete",
        AsyncMock(),
    )

    await service.delete_instance(instance_id)
    remove_mock.assert_awaited_once_with(instance_id)
    realtime.revoke.assert_awaited_once_with(instance_id)


async def test_security_service_locks_parent_and_maps_fk_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证安全配置写入会锁定父实例并映射外键冲突。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    lock_flags: list[bool] = []

    class _FakeDb:
        """提供模拟数据库会话的上下文。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟异步会话。"""
            yield session

    async def fake_get(
        _session: object, _id: uuid.UUID, *, should_lock: bool = False
    ) -> SimpleNamespace:
        """记录锁定标记并返回模拟实例对象。Args: _session, _id, should_lock。"""
        lock_flags.append(should_lock)
        return SimpleNamespace(id=_id)

    identities = SimpleNamespace(hash_password=AsyncMock(return_value="hashed"))
    service = SecurityService(
        database=cast(Database, _FakeDb()),
        supervisor=cast(InstanceSupervisor, SimpleNamespace()),
        identities=cast(Any, identities),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.security_service.instance_crud.get",
        fake_get,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.security_service.credential_crud.add",
        lambda _s, _r: None,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.security_service.trusted_certificate_crud.add",
        lambda _s, _r: None,
    )

    instance_id = uuid.uuid4()
    session.flush = AsyncMock(
        side_effect=_fk_error("fk_opcua_instance_credentials_instance_id")
    )
    with pytest.raises(InstanceNotFound):
        await service.create_credential(
            instance_id, CredentialCreateIn(username="scada", password="p" * 12)
        )

    cert_pem = _make_cert_pem(
        subject_attrs=[x509.NameAttribute(x509.oid.NameOID.COMMON_NAME, "cli")]
    )
    session.flush = AsyncMock(
        side_effect=_fk_error("fk_opcua_instance_trusted_certs_instance_id")
    )
    with pytest.raises(InstanceNotFound):
        await service.add_certificate(
            instance_id, TrustedCertificateCreateIn(certificate_pem=cert_pem)
        )

    assert lock_flags == [True, True]
