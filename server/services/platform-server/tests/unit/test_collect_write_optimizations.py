"""验证点位建改导入与数据源增改路径的单次加锁、防重验与凭据直验契约。"""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from lib.crypto import SecretCipher
from platform_server.apps.collect.crud import point_crud, source_crud
from platform_server.apps.collect.errors import PointInvalid, SourceInvalid
from platform_server.apps.collect.models import CollectPoint, CollectSource
from platform_server.apps.collect.schemas import (
    AddressCheckOut,
    PointCreateIn,
    PointItemIn,
    PointUpdateIn,
    SourceCreateIn,
    SourceUpdateIn,
)
from platform_server.apps.collect.schemas.point_import import (
    PointImportIn,
    PointImportItemIn,
)
from platform_server.apps.collect.services import (
    audit,
    point_import,
    point_service,
    source_service,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.collect.services.http_profile import (
    validate_http_source,
)
from platform_server.apps.collect.services.state_source import (
    SourceRuntime,
    SourceStateSource,
)

USER_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000a1")  # 测试用户 ID
SOURCE_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000b2")  # 测试源 ID
POINT_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000c3")  # 测试点位 ID
NOW = datetime(2026, 8, 15, 10, 0, tzinfo=UTC)  # 固定测试时间戳
ACTOR = audit.AuditActor(id=USER_ID, source_ip="127.0.0.1", trace_id="a" * 32)
CIPHER_KEY = "unit-test-collect-core-key-0123456789"  # 测试口令加解密密钥


class _StubSession:
    """支持 flush、变更判定与审计追加的最小异步会话替身。"""

    async def flush(self) -> None:
        """空实现以模拟数据库刷新。"""

    def add(self, entity: object) -> None:
        """忽略挂入会话的实体。Args: entity。"""
        del entity

    def in_transaction(self) -> bool:
        """返回无活跃事务标记。"""
        return False

    def is_modified(self, entity: object, **_kwargs: object) -> bool:
        """始终标记目标已修改以允许审计记录。

        Args: entity, _kwargs。
        """
        del entity, _kwargs
        return True


def _fake_session() -> AsyncSession:
    """构造测试用异步会话替身。"""
    return cast("AsyncSession", _StubSession())


def _make_source(
    *,
    protocol: str = "http",
    endpoint: str = "https://api.example.test/readings",
    read_mode: str = "poll",
    poll_interval_ms: int = 1000,
    options_json: dict[str, Any] | None = None,
    username: str | None = None,
    credential_enc: str | None = None,
) -> CollectSource:
    """构造测试用数据源实体。

    Args: protocol, endpoint, read_mode, poll_interval_ms, options_json,
        username, credential_enc。
    """
    return CollectSource(
        id=SOURCE_ID,
        name="测试源",
        code="src-1",
        description=None,
        protocol=protocol,
        endpoint=endpoint,
        username=username,
        credential_enc=credential_enc,
        options_json=dict(options_json or {}),
        read_mode=read_mode,
        poll_interval_ms=poll_interval_ms,
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


def _make_point(
    *,
    point_id: uuid.UUID = POINT_ID,
    code: str = "p1",
    address: str = "holding:0:uint16",
    data_type: str = "int",
) -> CollectPoint:
    """构造测试用点位实体。Args: point_id, code, address, data_type。"""
    return CollectPoint(
        id=point_id,
        source_id=SOURCE_ID,
        code=code,
        name="温度",
        description=None,
        address=address,
        data_type=data_type,
        unit="C",
        sampling_interval_ms=1000,
        deadband=0.0,
        archive_enabled=True,
        archive_max_interval_ms=60000,
        archive_retention_days=None,
        created_at=NOW,
        updated_at=NOW,
    )


async def test_create_points_rejects_duplicate_codes_before_db_and_bus(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量建点在批次内重码时于查库与命令总线调用前立即拒绝。

    Args: monkeypatch。
    """

    async def forbid_source(*_args: object, **_kwargs: object) -> CollectSource:
        """在重码批次仍查库时立即失败。Args: _args, _kwargs。"""
        raise AssertionError("重码批次不应查库")

    async def forbid_bus(*_args: object, **_kwargs: object) -> list[Any]:
        """在重码批次仍调用总线时立即失败。Args: _args, _kwargs。"""
        raise AssertionError("重码批次不应访问命令总线")

    monkeypatch.setattr(source_service, "require_source", forbid_source)
    monkeypatch.setattr(point_service, "check_addresses", forbid_bus)
    payload = PointCreateIn(
        source_id=SOURCE_ID,
        items=[
            PointItemIn(code="dup", name="A", address="ns=2;s=a"),
            PointItemIn(code="dup", name="B", address="ns=2;s=b"),
        ],
    )
    with pytest.raises(PointInvalid) as exc_info:
        await point_service.create_points(
            _fake_session(),
            bus=cast("CommandBus", object()),
            payload=payload,
            actor=ACTOR,
        )
    assert exc_info.value.details[0].field == "items[1].code"
    assert exc_info.value.details[0].code == "duplicate_code"


async def test_update_point_without_address_locks_once_and_checks_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未改寻址串的点位更新仅单次加锁查库并至多校验一次协议类型。

    Args: monkeypatch。
    """
    source = _make_source(
        protocol="modbus_tcp", endpoint="127.0.0.1:502", read_mode="poll"
    )
    point = _make_point(address="holding:0:float32", data_type="float")
    lock_flags: list[bool] = []
    source_reads: list[uuid.UUID] = []
    modbus_checks = 0
    real_check = point_service.check_modbus_update

    async def fake_require_point(
        _session: AsyncSession,
        _point_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> CollectPoint:
        """记录点位查库加锁标记。Args: _session, _point_id, should_lock。"""
        lock_flags.append(should_lock)
        return point

    async def fake_require_source(
        _session: AsyncSession,
        target_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> CollectSource:
        """记录数据源读取。Args: _session, target_id, should_lock。"""
        del should_lock
        source_reads.append(target_id)
        return source

    def spy_check(
        protocol: str,
        target: CollectPoint,
        patch: PointUpdateIn,
        *,
        prefix: str = "",
    ) -> None:
        """计数并转交协议类型校验。Args: protocol, target, patch, prefix。"""
        nonlocal modbus_checks
        modbus_checks += 1
        real_check(protocol, target, patch, prefix=prefix)

    async def forbid_release(_session: AsyncSession) -> None:
        """在无需总线往返时禁止释放事务。Args: _session。"""
        raise AssertionError("未改地址不应释放事务")

    monkeypatch.setattr(point_service, "require_point", fake_require_point)
    monkeypatch.setattr(source_service, "require_source", fake_require_source)
    monkeypatch.setattr(point_service, "check_modbus_update", spy_check)
    monkeypatch.setattr(
        point_service, "release_read_transaction", forbid_release
    )
    monkeypatch.setattr(point_service, "_commit", AsyncMock(return_value=None))

    saved_name = await point_service.update_point(
        _fake_session(),
        bus=cast("CommandBus", object()),
        point_id=POINT_ID,
        payload=PointUpdateIn(name="新名称"),
        actor=ACTOR,
    )
    assert saved_name.address_check is None
    assert lock_flags == [True]
    assert source_reads == []
    assert modbus_checks == 0

    lock_flags.clear()
    saved_type = await point_service.update_point(
        _fake_session(),
        bus=cast("CommandBus", object()),
        point_id=POINT_ID,
        payload=PointUpdateIn(data_type="float"),
        actor=ACTOR,
    )
    assert saved_type.address_check is None
    assert lock_flags == [True]
    assert source_reads == [SOURCE_ID]
    assert modbus_checks == 1


@pytest.mark.parametrize(
    ("payload", "expected_checks"),
    [
        (PointUpdateIn(address="holding:2:float32", data_type="float"), 1),
        (PointUpdateIn(address="holding:2:float32"), 2),
    ],
    ids=["address-and-type", "address-only-rechecks-after-lock"],
)
async def test_update_point_with_address_keeps_two_phase_and_skips_recheck(
    monkeypatch: pytest.MonkeyPatch,
    payload: PointUpdateIn,
    expected_checks: int,
) -> None:
    """验证改寻址串时保持两阶段释放事务，仅在未传类型时加锁后复核。

    Args: monkeypatch, payload, expected_checks。
    """
    source = _make_source(
        protocol="modbus_tcp", endpoint="127.0.0.1:502", read_mode="poll"
    )
    point = _make_point(address="holding:0:float32", data_type="float")
    lock_flags: list[bool] = []
    released = 0
    modbus_checks = 0
    real_check = point_service.check_modbus_update

    async def fake_require_point(
        _session: AsyncSession,
        _point_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> CollectPoint:
        """记录两阶段加锁顺序。Args: _session, _point_id, should_lock。"""
        lock_flags.append(should_lock)
        return point

    async def fake_release(_session: AsyncSession) -> None:
        """记录事务释放次数。Args: _session。"""
        nonlocal released
        released += 1

    def spy_check(
        protocol: str,
        target: CollectPoint,
        patch: PointUpdateIn,
        *,
        prefix: str = "",
    ) -> None:
        """记录协议校验次数并执行真实校验。

        Args: protocol, target, patch, prefix。
        """
        nonlocal modbus_checks
        modbus_checks += 1
        real_check(protocol, target, patch, prefix=prefix)

    monkeypatch.setattr(point_service, "require_point", fake_require_point)
    monkeypatch.setattr(
        source_service, "require_source", AsyncMock(return_value=source)
    )
    monkeypatch.setattr(point_service, "release_read_transaction", fake_release)
    monkeypatch.setattr(
        point_service,
        "check_addresses",
        AsyncMock(
            return_value=[
                AddressCheckOut(
                    address="holding:2:float32", status="passed", detail=None
                )
            ]
        ),
    )
    monkeypatch.setattr(point_service, "check_modbus_update", spy_check)
    monkeypatch.setattr(point_service, "_commit", AsyncMock(return_value=None))

    saved = await point_service.update_point(
        _fake_session(),
        bus=cast("CommandBus", object()),
        point_id=POINT_ID,
        payload=payload,
        actor=ACTOR,
    )
    assert saved.address_check is not None
    assert lock_flags == [False, True]
    assert released == 1
    assert modbus_checks == expected_checks


async def test_import_points_without_addresses_uses_single_locked_pass(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证不含寻址串的批量导入直接走单次加锁路径，不触碰命令总线。

    Args: monkeypatch。
    """
    source = _make_source(protocol="opcua", endpoint="opc.tcp://127.0.0.1:4840")
    existing = _make_point(code="P1", address="ns=2;s=P1", data_type="float")
    lock_flags: list[bool] = []

    async def fake_require_source(
        _session: AsyncSession,
        _source_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> CollectSource:
        """记录数据源锁状态。Args: _session, _source_id, should_lock。"""
        lock_flags.append(should_lock)
        return source

    async def fake_list_by_codes(
        _session: AsyncSession,
        _source_id: uuid.UUID,
        _codes: list[str],
        *,
        should_lock: bool = False,
    ) -> list[CollectPoint]:
        """返回现有点位列表。

        Args: _session, _source_id, _codes, should_lock。
        """
        assert should_lock is True
        return [existing]

    async def forbid_release(_session: AsyncSession) -> None:
        """在无地址快路径下禁止释放读事务。Args: _session。"""
        raise AssertionError("无地址导入不应进入两阶段释放事务")

    monkeypatch.setattr(source_service, "require_source", fake_require_source)
    monkeypatch.setattr(point_crud, "list_by_codes", fake_list_by_codes)
    monkeypatch.setattr(
        point_import, "release_read_transaction", forbid_release
    )
    monkeypatch.setattr(
        point_import, "commit_before_receipt", AsyncMock(return_value=None)
    )

    result = await point_import.import_points(
        _fake_session(),
        bus=cast("CommandBus", object()),
        payload=PointImportIn(
            source_id=SOURCE_ID,
            items=[PointImportItemIn(code="P1", name="改后名称")],
        ),
        actor=ACTOR,
    )
    assert lock_flags == [True]
    assert result.updated_count == 1
    assert result.created_count == 0
    assert result.address_checks == []


async def test_import_points_reuses_validated_new_and_handles_concurrent_delete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证含地址导入复用新点位校验结果，且并发删点缓存未命中时平滑回退。

    Args: monkeypatch。
    """
    source = _make_source(protocol="opcua", endpoint="opc.tcp://127.0.0.1:4840")
    existing = _make_point(
        code="P_DEL", address="ns=2;s=Old", data_type="float"
    )
    list_calls = 0
    new_item_codes: list[str] = []
    real_new_item = point_import._new_item

    async def fake_list_by_codes(
        _session: AsyncSession,
        _source_id: uuid.UUID,
        _codes: list[str],
        *,
        should_lock: bool = False,
    ) -> list[CollectPoint]:
        """模拟一阶段查到 P_DEL、二阶段 P_DEL 已被并发删除。

        Args: _session, _source_id, _codes, should_lock。
        """
        nonlocal list_calls
        del should_lock
        list_calls += 1
        return [existing] if list_calls == 1 else []

    def spy_new_item(
        item: PointImportItemIn, position: int, protocol: str
    ) -> PointItemIn:
        """记录新点位校验次数并执行真实校验。Args: item, position, protocol。"""
        new_item_codes.append(item.code)
        return real_new_item(item, position, protocol)

    def add_point(_session: AsyncSession, point: CollectPoint) -> None:
        """为新建点位补齐标识与时间戳以便出参转换。Args: _session, point。"""
        point.id = uuid.uuid4()
        point.created_at = NOW
        point.updated_at = NOW

    monkeypatch.setattr(
        source_service, "require_source", AsyncMock(return_value=source)
    )
    monkeypatch.setattr(point_crud, "list_by_codes", fake_list_by_codes)
    monkeypatch.setattr(point_crud, "add", add_point)
    monkeypatch.setattr(point_import, "_new_item", spy_new_item)
    monkeypatch.setattr(
        point_import, "release_read_transaction", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        point_import,
        "check_addresses",
        AsyncMock(
            return_value=[
                AddressCheckOut(
                    address="ns=2;s=New1", status="passed", detail=None
                ),
                AddressCheckOut(
                    address="ns=2;s=Recreated", status="passed", detail=None
                ),
            ]
        ),
    )
    monkeypatch.setattr(
        point_import, "commit_before_receipt", AsyncMock(return_value=None)
    )

    result = await point_import.import_points(
        _fake_session(),
        bus=cast("CommandBus", object()),
        payload=PointImportIn(
            source_id=SOURCE_ID,
            items=[
                PointImportItemIn(
                    code="P_NEW", name="新点", address="ns=2;s=New1"
                ),
                PointImportItemIn(
                    code="P_DEL", name="重建点", address="ns=2;s=Recreated"
                ),
            ],
        ),
        actor=ACTOR,
    )
    assert result.created_count == 2
    assert new_item_codes == ["P_NEW", "P_DEL"]


async def test_create_source_skips_redundant_queries_and_credential_decrypt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建 HTTP 数据源不查点位计数、不查运行态且不先加密再解密。

    Args: monkeypatch。
    """
    cipher = SecretCipher(CIPHER_KEY, label="collect-credential")
    decrypt_calls = 0
    real_decrypt = cipher.decrypt

    def spy_decrypt(token: str) -> str | None:
        """记录解密调用次数。Args: token。"""
        nonlocal decrypt_calls
        decrypt_calls += 1
        return real_decrypt(token)

    monkeypatch.setattr(cipher, "decrypt", spy_decrypt)

    async def forbid_counts(
        *_args: object, **_kwargs: object
    ) -> dict[Any, int]:
        """在新建数据源时禁止查询点位计数。Args: _args, _kwargs。"""
        raise AssertionError("新建数据源不应查询 point_counts")

    async def forbid_states(
        *_args: object, **_kwargs: object
    ) -> dict[uuid.UUID, SourceRuntime]:
        """在新建数据源时禁止查询运行态。Args: _args, _kwargs。"""
        raise AssertionError("新建数据源不应查询 states.read")

    def add_source(_session: AsyncSession, source: CollectSource) -> None:
        """为新建源补齐持久化默认值。Args: _session, source。"""
        source.id = SOURCE_ID
        source.created_at = NOW
        source.updated_at = NOW

    monkeypatch.setattr(source_crud, "point_counts", forbid_counts)
    monkeypatch.setattr(source_crud, "add", add_source)
    monkeypatch.setattr(source_service, "_commit", AsyncMock(return_value=None))

    context = source_service.SourceContext(
        bus=cast("CommandBus", object()),
        states=cast("SourceStateSource", SimpleNamespace(read=forbid_states)),
        cipher=cipher,
        realtime=cast("Any", object()),
    )
    created = await source_service.create_source(
        _fake_session(),
        context,
        payload=SourceCreateIn(
            name="HTTP 源",
            code="http-1",
            protocol="http",
            endpoint="https://api.example.test/readings",
            read_mode="poll",
            poll_interval_ms=1000,
            credential=SecretStr("token-123"),
            options_json={"auth_type": "bearer"},
        ),
        actor=ACTOR,
    )
    assert created.id == SOURCE_ID
    assert created.point_count == 0
    assert created.live_point_limit == 0
    assert created.runtime.state == "unknown"
    assert created.has_credential is True
    assert created.options_json == {"auth_type": "bearer"}
    assert decrypt_calls == 0

    with pytest.raises(SourceInvalid, match="有效凭据"):
        await source_service.create_source(
            _fake_session(),
            context,
            payload=SourceCreateIn(
                name="HTTP 空凭据",
                code="http-blank",
                protocol="http",
                endpoint="https://api.example.test/readings",
                read_mode="poll",
                poll_interval_ms=1000,
                credential=SecretStr("   "),
                options_json={"auth_type": "bearer"},
            ),
            actor=ACTOR,
        )
    assert decrypt_calls == 0


async def test_update_source_reuses_options_and_skips_decrypt_on_new_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新数据源单次规整连接选项，提交新凭据直验且不改凭据保留解密校验。

    Args: monkeypatch。
    """
    cipher = SecretCipher(CIPHER_KEY, label="collect-credential")
    decrypt_calls = 0
    real_decrypt = cipher.decrypt

    def spy_decrypt(token: str) -> str | None:
        """记录解密调用次数。Args: token。"""
        nonlocal decrypt_calls
        decrypt_calls += 1
        return real_decrypt(token)

    monkeypatch.setattr(cipher, "decrypt", spy_decrypt)
    options_calls = 0
    real_text_options = source_service.text_options

    def spy_text_options(source: CollectSource) -> dict[str, str]:
        """记录选项规整次数。Args: source。"""
        nonlocal options_calls
        options_calls += 1
        return real_text_options(source)

    monkeypatch.setattr(source_service, "text_options", spy_text_options)
    monkeypatch.setattr(
        source_crud,
        "point_counts",
        AsyncMock(return_value={SOURCE_ID: 3}),
    )
    monkeypatch.setattr(source_service, "_commit", AsyncMock(return_value=None))

    source = _make_source(
        protocol="http",
        options_json={"auth_type": "bearer"},
        credential_enc=cipher.encrypt("old-token"),
    )
    monkeypatch.setattr(
        source_service, "require_source", AsyncMock(return_value=source)
    )
    context = source_service.SourceContext(
        bus=cast("CommandBus", object()),
        states=cast(
            "SourceStateSource",
            SimpleNamespace(read=AsyncMock(return_value={})),
        ),
        cipher=cipher,
        realtime=cast("Any", object()),
    )

    updated = await source_service.update_source(
        _fake_session(),
        context,
        source_id=SOURCE_ID,
        payload=SourceUpdateIn(credential=SecretStr("new-token")),
        actor=ACTOR,
    )
    assert updated.point_count == 3
    assert updated.has_credential is True
    assert options_calls == 1
    assert decrypt_calls == 0

    options_calls = 0
    await source_service.update_source(
        _fake_session(),
        context,
        source_id=SOURCE_ID,
        payload=SourceUpdateIn(name="改名"),
        actor=ACTOR,
    )
    assert options_calls == 1
    assert decrypt_calls == 1

    options_calls = 0
    decrypt_calls = 0
    cleared = await source_service.update_source(
        _fake_session(),
        context,
        source_id=SOURCE_ID,
        payload=SourceUpdateIn(
            credential=None, options_json={"auth_type": "none"}
        ),
        actor=ACTOR,
    )
    assert cleared.has_credential is False
    assert options_calls == 1
    assert decrypt_calls == 0


async def test_update_source_runs_plc_validation_only_for_plc_protocols(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据源更新仅对 Modbus/S7 执行 PLC 校验并单次规整连接选项。

    Args: monkeypatch。
    """
    cipher = SecretCipher(CIPHER_KEY, label="collect-credential")
    plc_calls: list[str] = []
    real_plc = source_service._validate_plc_profile

    def spy_plc(
        protocol: str,
        endpoint: str,
        options: Any,
        read_mode: str,
        poll_interval_ms: int,
        username: str | None,
        has_credential: bool,
    ) -> None:
        """记录 PLC 校验调用协议并执行真实校验。

        Args: protocol, endpoint, options, read_mode, poll_interval_ms,
            username, has_credential。
        """
        plc_calls.append(protocol)
        real_plc(
            protocol,
            endpoint,
            options,
            read_mode,
            poll_interval_ms,
            username,
            has_credential,
        )

    monkeypatch.setattr(source_service, "_validate_plc_profile", spy_plc)
    monkeypatch.setattr(
        source_crud, "point_counts", AsyncMock(return_value={SOURCE_ID: 0})
    )
    monkeypatch.setattr(source_service, "_commit", AsyncMock(return_value=None))
    context = source_service.SourceContext(
        bus=cast("CommandBus", object()),
        states=cast(
            "SourceStateSource",
            SimpleNamespace(read=AsyncMock(return_value={})),
        ),
        cipher=cipher,
        realtime=cast("Any", object()),
    )

    opcua_source = _make_source(
        protocol="opcua", endpoint="opc.tcp://127.0.0.1:4840"
    )
    monkeypatch.setattr(
        source_service, "require_source", AsyncMock(return_value=opcua_source)
    )
    await source_service.update_source(
        _fake_session(),
        context,
        source_id=SOURCE_ID,
        payload=SourceUpdateIn(name="OPC 源"),
        actor=ACTOR,
    )
    assert plc_calls == []

    modbus_source = _make_source(
        protocol="modbus_tcp", endpoint="127.0.0.1:502", read_mode="poll"
    )
    monkeypatch.setattr(
        source_service, "require_source", AsyncMock(return_value=modbus_source)
    )
    await source_service.update_source(
        _fake_session(),
        context,
        source_id=SOURCE_ID,
        payload=SourceUpdateIn(name="Modbus 源"),
        actor=ACTOR,
    )
    assert plc_calls == ["modbus_tcp"]


def test_validate_http_source_reuses_passed_options_and_plaintext() -> None:
    """验证 HTTP 源校验在传入已规整选项与明文凭据时跳过重复规整与解密。"""
    cipher = SecretCipher(CIPHER_KEY, label="collect-credential")
    source = _make_source(
        protocol="http",
        options_json={"auth_type": "bearer"},
        credential_enc="not-a-valid-fernet-token",
    )
    assert (
        validate_http_source(
            source,
            cipher,
            plaintext_credential="direct-token",
            options={"auth_type": "bearer"},
        )
        is None
    )
