"""开机批次页与重建请求在平台事务之外读取 EMS 的可用时间范围。"""

import uuid

import pytest
from conftest import AppContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import FakeAcSource

from integration.hvac_external_observer import observe_read
from integration.test_ac_startup_window_api import (
    PREFIX,
    SOURCE_START,
    at,
    bound_room,
)
from platform_server.apps.hvac.errors import SourceUnavailable
from platform_server.apps.hvac.models import AcDataBinding, AcUnit
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceExtent,
)

pytestmark = pytest.mark.requires_postgres


@pytest.mark.parametrize("is_rebuilding", [False, True])
async def test_extent_reads_leave_the_database_available(
    app_context: AppContext,
    ac_source: FakeAcSource,
    monkeypatch: pytest.MonkeyPatch,
    is_rebuilding: bool,
) -> None:
    """验证查询范围与发起重建读取外部数据时不占用数据库事务。

    Args: app_context, ac_source, monkeypatch, is_rebuilding。
    """
    room = await bound_room(app_context.session, "范围相位")
    path = f"{PREFIX}/rooms/{room}/startup-batches"
    with observe_read(monkeypatch, ac_source, "fetch_all") as counts:
        response = (
            await app_context.client.post(path + ":rebuild", json={})
            if is_rebuilding
            else await app_context.client.get(path)
        )
    assert response.status_code == (
        202 if is_rebuilding else 200
    ), response.text
    value = response.json()["data"]
    assert (
        value["window_start"]
        if is_rebuilding
        else value["source_range"]["start"]
    ) == SOURCE_START
    assert counts == [0]


async def test_batch_catalog_can_skip_ems_extent(
    app_context: AppContext,
    ac_source: FakeAcSource,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证只读已算批次时跳过外部数据范围查询并返回空范围字段。

    Args: app_context, ac_source, monkeypatch。
    """
    room = await bound_room(app_context.session, "已算批次")
    path = f"{PREFIX}/rooms/{room}/startup-batches"
    with observe_read(monkeypatch, ac_source, "fetch_all") as counts:
        response = await app_context.client.get(
            path, params={"include_source_range": "false"}
        )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["source_range"] is None
    assert response.json()["data"]["source_checks"] is None
    assert counts == []


async def test_changed_sources_cannot_queue_a_rebuild_for_the_previous_range(
    app_context: AppContext,
    ac_source: FakeAcSource,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证读取范围期间数据源变更会拒绝重建且不创建批次。

    Args: app_context, ac_source, monkeypatch。
    """
    room = await bound_room(app_context.session, "在途换源")
    unit = await app_context.session.scalar(
        select(AcUnit.id).where(AcUnit.room_id == room)
    )
    path = f"{PREFIX}/rooms/{room}/startup-batches"

    async def rebind() -> None:
        """在读取期间将空调数据源改绑到其他源表。"""
        saved = await app_context.client.put(
            f"{PREFIX}/ac-units/{unit}/data-bindings/raw_minute",
            json={"source_object": "KTStartData_K02"},
        )
        assert saved.status_code == 200, saved.text

    with observe_read(monkeypatch, ac_source, "fetch_all", rebind):
        reply = await app_context.client.post(path + ":rebuild", json={})
    assert reply.status_code == 409, reply.text
    listed = await app_context.client.get(path)
    assert listed.json()["data"]["items"] == []


async def _mixed_room(session: AsyncSession) -> uuid.UUID:
    """创建包含共享源、缺失源与未绑定成员的测试房间。

    Args: session。
    """
    room = await bound_room(session, "逐台检查")
    for serial, source in (
        ("QA02", "KTStartData_K01"),
        ("QA03", "KTStartData_K03"),
        ("QA04", "KTStartData_K04"),
        ("QA05", None),
    ):
        unit = AcUnit(room_id=room, serial=serial, name=serial)
        session.add(unit)
        await session.flush()
        if source is not None:
            session.add(
                AcDataBinding(
                    ac_unit_id=unit.id,
                    dataset="raw_minute",
                    source_object=source,
                )
            )
    await session.flush()
    return room


@pytest.mark.parametrize("is_unavailable", [False, True])
async def test_partial_ranges_identify_each_member_and_read_shared_source_once(
    app_context: AppContext,
    monkeypatch: pytest.MonkeyPatch,
    is_unavailable: bool,
) -> None:
    """验证成员检查状态准确识别各类情形且共享源表仅查询一次。

    Args: app_context, monkeypatch, is_unavailable。
    """
    room = await _mixed_room(app_context.session)
    calls: list[str] = []

    async def extent(_self: AcSourceReader, source: str) -> SourceExtent | None:
        """按源表返回预设范围、空历史或模拟不可用错误。

        Args: _self, source。
        """
        calls.append(source)
        if source == "KTStartData_K03":
            if is_unavailable:
                raise SourceUnavailable("测试 EMS 暂不可用")
            return None
        return SourceExtent(at(0), at(12))

    monkeypatch.setattr(AcSourceReader, "fetch_extent", extent)
    response = await app_context.client.get(
        f"{PREFIX}/rooms/{room}/startup-batches"
    )
    assert response.status_code == 200
    data = response.json()["data"]
    checks = {row["serial"]: row for row in data["source_checks"]}
    assert checks["QA02"]["status"] == "available"
    assert checks["QA03"]["status"] == (
        "unavailable" if is_unavailable else "no_history"
    )
    assert checks["QA04"]["status"] == (
        "not_checked" if is_unavailable else "available"
    )
    assert checks["QA05"]["status"] == "missing_binding"
    assert (data["source_range"] is None) == is_unavailable
    assert calls.count("KTStartData_K01") == 1
