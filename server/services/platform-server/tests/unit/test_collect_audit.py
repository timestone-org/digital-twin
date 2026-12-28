"""采集配置审计快照白名单、浮点规整与变更记录契约。"""

import uuid

import pytest
from sqlalchemy import select

from platform_server.apps.collect.models import (
    CollectAuditEvent,
    CollectPoint,
    CollectSource,
)
from platform_server.apps.collect.services import audit
from unit.collect_sqlite_fakes import open_collect_sqlite

ACTOR_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000b1")  # 测试操作者 ID
SOURCE_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000b2")  # 测试数据源 ID
POINT_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000b3")  # 测试点位 ID


def _make_source(*, credential_enc: str | None) -> CollectSource:
    """构造用于快照测试的采集数据源实例。Args: credential_enc。"""
    return CollectSource(
        id=SOURCE_ID,
        name="一号车间 OPC UA",
        code="opc-1",
        description="敏感描述",
        protocol="opcua",
        endpoint="opc.tcp://10.0.0.10:4840",
        username="secret-user",
        credential_enc=credential_enc,
        options_json={"security_mode": "None", "token": "hidden"},
        read_mode="subscribe",
        poll_interval_ms=1000,
        is_enabled=True,
    )


def _make_point(
    *, deadband: float, archive_retention_days: int | None
) -> CollectPoint:
    """构造用于快照测试的采集点位实例。

    Args: deadband, archive_retention_days。
    """
    return CollectPoint(
        id=POINT_ID,
        source_id=SOURCE_ID,
        code="temp_1",
        name="回风温度",
        description="主机回风口",
        address="ns=2;s=Temp1",
        data_type="float",
        unit="℃",
        sampling_interval_ms=500,
        deadband=deadband,
        archive_enabled=True,
        archive_max_interval_ms=60_000,
        archive_retention_days=archive_retention_days,
    )


@pytest.mark.parametrize(
    ("credential_enc", "has_credential"),
    [(None, False), ("fernet-ciphertext-sample", True)],
    ids=["without-credential", "with-credential"],
)
def test_source_snapshot_keeps_whitelisted_fields_and_redacts_secrets(
    credential_enc: str | None,
    has_credential: bool,
) -> None:
    """验证数据源审计快照仅保留非敏感白名单字段并正确反映凭据状态。

    Args: credential_enc, has_credential。
    """
    result = audit.snapshot(_make_source(credential_enc=credential_enc))
    assert result == {
        "protocol": "opcua",
        "read_mode": "subscribe",
        "poll_interval_ms": 1000,
        "is_enabled": True,
        "has_credential": has_credential,
    }
    for forbidden in (
        "endpoint",
        "username",
        "credential_enc",
        "options_json",
        "name",
        "code",
    ):
        assert forbidden not in result


@pytest.mark.parametrize(
    ("deadband", "retention_days", "expected_deadband"),
    [(0, None, 0.0), (0.25, 90, 0.25)],
    ids=["int-zero-deadband", "float-deadband-with-retention"],
)
def test_point_snapshot_coerces_deadband_to_float_and_whitelists_fields(
    deadband: int | float,
    retention_days: int | None,
    expected_deadband: float,
) -> None:
    """验证点位审计快照将整型死区规整为浮点并仅保留白名单字段。

    Args: deadband, retention_days, expected_deadband。
    """
    result = audit.snapshot(
        _make_point(
            deadband=deadband,
            archive_retention_days=retention_days,
        )
    )
    assert result == {
        "data_type": "float",
        "sampling_interval_ms": 500,
        "deadband": expected_deadband,
        "archive_enabled": True,
        "archive_max_interval_ms": 60_000,
        "archive_retention_days": retention_days,
    }
    assert type(result["deadband"]) is float
    for forbidden in ("address", "name", "code", "description", "unit"):
        assert forbidden not in result


async def test_record_configuration_appends_submitted_fields_to_snapshot() -> (
    None
):
    """验证配置审计写入可在可变快照上附加已提交字段并正确落库。"""
    sessions = await open_collect_sqlite()
    actor = audit.AuditActor(
        id=ACTOR_ID,
        source_ip="127.0.0.1",
        trace_id="a" * 32,
    )
    try:
        async with sessions.session() as session:
            source = _make_source(credential_enc="encrypted")
            before = audit.snapshot(source)
            source.poll_interval_ms = 2500
            audit.record_configuration(
                session,
                actor,
                source,
                audit.ConfigurationChange(
                    kind="updated",
                    before=before,
                    submitted_fields=("poll_interval_ms",),
                ),
            )
            point = _make_point(deadband=0, archive_retention_days=30)
            audit.record_configuration(
                session,
                actor,
                point,
                audit.ConfigurationChange(kind="deleted"),
            )
            await session.flush()
            events = list(
                (await session.scalars(select(CollectAuditEvent))).all()
            )
        assert len(events) == 2
        by_kind = {event.target_kind: event for event in events}
        source_event = by_kind["source"]
        point_event = by_kind["point"]
        assert source_event.before_json == {
            "protocol": "opcua",
            "read_mode": "subscribe",
            "poll_interval_ms": 1000,
            "is_enabled": True,
            "has_credential": True,
        }
        assert source_event.after_json == {
            "protocol": "opcua",
            "read_mode": "subscribe",
            "poll_interval_ms": 2500,
            "is_enabled": True,
            "has_credential": True,
            "submitted_fields": ["poll_interval_ms"],
        }
        assert point_event.after_json is None
        assert point_event.before_json == {
            "data_type": "float",
            "sampling_interval_ms": 500,
            "deadband": 0.0,
            "archive_enabled": True,
            "archive_max_interval_ms": 60_000,
            "archive_retention_days": 30,
        }
    finally:
        await sessions.dispose()


def test_audit_module_does_not_define_private_pydantic_snapshot_models() -> (
    None
):
    """验证审计模块不再保留仅用于转字典的私有快照模型类。"""
    assert not hasattr(audit, "_SourceState")
    assert not hasattr(audit, "_PointState")
