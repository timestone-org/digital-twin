"""platform-server 西门子 S7 数据源、点位与只读动作静态校验单元测试。"""

import uuid
from types import SimpleNamespace
from typing import Any, cast

import pytest

from platform_server.apps.collect.errors import (
    BrowseUnsupported,
    PointInvalid,
    SourceInvalid,
    WriteUnsupported,
)
from platform_server.apps.collect.models import CollectPoint
from platform_server.apps.collect.schemas import (
    BrowseIn,
    PointItemIn,
    PointUpdateIn,
)
from platform_server.apps.collect.services import (
    field_service,
    point_service,
    source_service,
)
from platform_server.apps.collect.services.point_profile import (
    check_modbus_update,
    checked_item,
)
from platform_server.apps.collect.services.source_service import (
    _validate_plc_profile,
)


def test_s7_source_profile_accepts_valid_and_rejects_unsafe_configs() -> None:
    """验证 S7 与 Modbus 数据源配置校验接受合法配置并拒绝不安全项。"""
    _validate_plc_profile(
        "s7",
        "s7://192.168.10.20:102",
        {"plc_model": "s7_1500", "rack": "0", "slot": "1"},
        "poll",
        1000,
        None,
        False,
    )
    _validate_plc_profile(
        "modbus_tcp",
        "modbus.tcp://192.168.10.20:502",
        {},
        "poll",
        1000,
        None,
        False,
    )
    with pytest.raises(SourceInvalid, match="1000ms"):
        _validate_plc_profile(
            "modbus_tcp",
            "modbus.tcp://192.168.10.20:502",
            {},
            "subscribe",
            1000,
            None,
            False,
        )
    with pytest.raises(SourceInvalid, match="账号与口令"):
        _validate_plc_profile(
            "modbus_tcp",
            "modbus.tcp://192.168.10.20:502",
            {},
            "poll",
            1000,
            "admin",
            False,
        )
    with pytest.raises(SourceInvalid, match="1000ms"):
        _validate_plc_profile(
            "s7", "s7://192.168.10.20:102", {}, "subscribe", 1000, None, False
        )
    with pytest.raises(SourceInvalid, match="1000ms"):
        _validate_plc_profile(
            "s7", "s7://192.168.10.20:102", {}, "poll", 500, None, False
        )
    with pytest.raises(SourceInvalid, match="账号与口令"):
        _validate_plc_profile(
            "s7", "s7://192.168.10.20:102", {}, "poll", 1000, "admin", False
        )
    with pytest.raises(SourceInvalid) as bad_ep:
        _validate_plc_profile(
            "s7", "s7://plc.local:102", {}, "poll", 1000, None, False
        )
    assert bad_ep.value.details[0].field == "endpoint"
    with pytest.raises(SourceInvalid) as bad_opt:
        _validate_plc_profile(
            "s7",
            "s7://192.168.10.20:102",
            {"unknown": "1"},
            "poll",
            1000,
            None,
            False,
        )
    assert bad_opt.value.details[0].field == "options_json"


def test_s7_point_profile_derives_type_and_rejects_mismatch() -> None:
    """验证 S7 点位配置自动推导数据类型并拒绝地址或类型不匹配。"""
    derived = checked_item(
        "s7",
        PointItemIn(code="flag", name="运行", address="DB10:0.3:bool"),
        0,
    )
    assert derived.data_type == "bool"

    str_derived = checked_item(
        "s7",
        PointItemIn(code="batch", name="批次", address="DB10:8:string[16]"),
        1,
    )
    assert str_derived.data_type == "string"

    with pytest.raises(PointInvalid) as bad_addr:
        checked_item(
            "s7",
            PointItemIn(code="x", name="错地址", address="DB0:0:int16"),
            2,
        )
    assert bad_addr.value.details[0].field == "items[2].address"

    with pytest.raises(PointInvalid) as bad_type:
        checked_item(
            "s7",
            PointItemIn(
                code="x",
                name="错类型",
                address="DB10:0:float32",
                data_type="int",
            ),
            0,
        )
    assert bad_type.value.details[0].field == "items[0].data_type"

    stored = CollectPoint(
        source_id=uuid.uuid4(),
        code="temp",
        name="温度",
        address="DB10:0:float32",
        data_type="float",
        sampling_interval_ms=1000,
        deadband=0.0,
        archive_enabled=True,
        archive_max_interval_ms=60_000,
    )
    check_modbus_update("s7", stored, PointUpdateIn(name="改名"))
    check_modbus_update(
        "s7",
        stored,
        PointUpdateIn(address="V:10:uint16", data_type="int"),
    )
    check_modbus_update(
        "modbus_tcp",
        stored,
        PointUpdateIn(address="holding:0:uint16", data_type="int"),
    )
    with pytest.raises(PointInvalid) as bad_patch:
        check_modbus_update("s7", stored, PointUpdateIn(data_type="bool"))
    assert bad_patch.value.details[0].field == "data_type"


async def test_s7_field_service_rejects_browse_and_write(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 S7 数据源与点位拒绝浏览和写入动作。

    Args: monkeypatch。
    """
    source_id = uuid.uuid4()
    point_id = uuid.uuid4()
    s7_source = SimpleNamespace(id=source_id, protocol="s7")
    s7_point = SimpleNamespace(id=point_id, source_id=source_id, code="temp")

    async def _require_source(
        _session: object, _source_id: uuid.UUID
    ) -> object:
        """返回预置的 S7 测试数据源。Args: _session, _source_id。"""
        return s7_source

    async def _require_point(_session: object, _point_id: uuid.UUID) -> object:
        """返回预置的 S7 测试点位。Args: _session, _point_id。"""
        return s7_point

    monkeypatch.setattr(source_service, "require_source", _require_source)
    monkeypatch.setattr(point_service, "require_point", _require_point)

    fake_session = cast("Any", object())
    fake_bus = cast("Any", object())
    fake_actor = cast("Any", object())

    with pytest.raises(BrowseUnsupported, match="西门子 S7"):
        await field_service.browse_source(
            fake_session,
            bus=fake_bus,
            source_id=source_id,
            request=BrowseIn(parent=None),
        )
    with pytest.raises(BrowseUnsupported, match="西门子 S7"):
        await field_service.browse_subtree(
            fake_session, bus=fake_bus, source_id=source_id, parent=None
        )
    with pytest.raises(WriteUnsupported, match="西门子 S7"):
        await field_service.write_point(
            fake_session,
            bus=fake_bus,
            point_id=point_id,
            value=1.0,
            actor=fake_actor,
        )
