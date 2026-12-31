"""验证空调机组引用保护与模型描述显式清空契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import (
    CheckConstraint,
    DefaultClause,
    MetaData,
    Table,
    select,
    text,
)
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.errors import Conflict
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcModel,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import (
    AcModelPatchIn,
    AcUnitRelocateIn,
    AcUnitUpdateIn,
)
from platform_server.apps.hvac.services import (
    ac_model_service,
    ac_unit_service,
)

NOW = datetime(2026, 12, 30, 8, 0, tzinfo=UTC)  # 测试固定时间戳
HVAC_SQLITE_TABLES: tuple[Table, ...] = (  # HVAC 内存库建表清单
    cast("Table", Workshop.__table__),
    cast("Table", Room.__table__),
    cast("Table", AcUnit.__table__),
    cast("Table", AcDataBinding.__table__),
    cast("Table", AcMetricLimit.__table__),
    cast("Table", AcModel.__table__),
)


def _hvac_sqlite_metadata() -> MetaData:
    """将 HVAC 相关表复制到兼容 SQLite 的元数据中。"""
    metadata = MetaData()
    for table in HVAC_SQLITE_TABLES:
        copied = table.to_metadata(metadata)
        for constraint in list(copied.constraints):
            if isinstance(constraint, CheckConstraint):
                copied.constraints.remove(constraint)
        for column in copied.columns:
            default = column.server_default
            if isinstance(default, DefaultClause) and "::" in str(default.arg):
                column.server_default = DefaultClause(text("'{}'"))
    return metadata


@asynccontextmanager
async def _hvac_sqlite_session() -> AsyncGenerator[AsyncSession, None]:
    """创建包含 HVAC 台账与预测配置表的内存 SQLite 异步会话。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )
    async with engine.begin() as conn:
        await conn.run_sync(_hvac_sqlite_metadata().create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with maker() as session:
            yield session
    finally:
        await engine.dispose()


async def _seed_room_and_units(
    session: AsyncSession,
) -> tuple[Room, Room, AcUnit, AcUnit]:
    """在内存库中初始化两个房间及两台空调机组。

    Args: session。
    """
    workshop = Workshop(
        id=uuid.uuid4(), name="东区车间", created_at=NOW, updated_at=NOW
    )
    room_a = Room(
        id=uuid.uuid4(),
        workshop_id=workshop.id,
        name="洁净室A",
        created_at=NOW,
        updated_at=NOW,
    )
    room_b = Room(
        id=uuid.uuid4(),
        workshop_id=workshop.id,
        name="洁净室B",
        created_at=NOW,
        updated_at=NOW,
    )
    unit_a1 = AcUnit(
        id=uuid.uuid4(),
        room_id=room_a.id,
        serial="K01",
        name="一号机",
        created_at=NOW,
        updated_at=NOW,
    )
    unit_b1 = AcUnit(
        id=uuid.uuid4(),
        room_id=room_b.id,
        serial="K02",
        name="二号机",
        created_at=NOW,
        updated_at=NOW,
    )
    session.add_all([workshop, room_a, room_b, unit_a1, unit_b1])
    await session.flush()
    return room_a, room_b, unit_a1, unit_b1


async def _seed_model(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    name: str,
    serving_sets: list[list[str]],
    description: str | None = "初始描述",
) -> AcModel:
    """在内存库中插入一条预测配置记录。

    Args: session, room_id, name, serving_sets, description。
    """
    model = AcModel(
        id=uuid.uuid4(),
        room_id=room_id,
        name=name,
        description=description,
        prediction_mode="startup",
        serving_sets=serving_sets,
        half_life_days=180.0,
        status="queued",
        created_by="tester",
        created_at=NOW,
        updated_at=NOW,
    )
    session.add(model)
    await session.flush()
    return model


async def test_delete_ac_unit_blocks_when_referenced_in_serving_sets() -> None:
    """验证删除仍被预测配置服务组合引用的空调机组时抛出 409 冲突。"""
    async with _hvac_sqlite_session() as session:
        room_a, _, unit_a1, unit_b1 = await _seed_room_and_units(session)
        await _seed_model(
            session,
            room_id=room_a.id,
            name="夏季开机预测",
            serving_sets=[["K01"]],
        )

        with pytest.raises(Conflict, match="夏季开机预测") as caught:
            await ac_unit_service.delete_ac_unit(session, ac_unit_id=unit_a1.id)
        assert caught.value.http_status == 409
        assert await session.get(AcUnit, unit_a1.id) is not None

        await ac_unit_service.delete_ac_unit(session, ac_unit_id=unit_b1.id)
        assert await session.get(AcUnit, unit_b1.id) is None


async def test_update_ac_unit_blocks_serial_or_room_change_if_used() -> None:
    """验证修改被预测配置引用机组的序号或房间时抛出 409，仅改名则放行。"""
    async with _hvac_sqlite_session() as session:
        room_a, room_b, unit_a1, _ = await _seed_room_and_units(session)
        await _seed_model(
            session,
            room_id=room_a.id,
            name="主力开机配置",
            serving_sets=[["K01", "K99"]],
        )

        with pytest.raises(Conflict, match="主力开机配置") as serial_err:
            await ac_unit_service.update_ac_unit(
                session,
                ac_unit_id=unit_a1.id,
                payload=AcUnitUpdateIn(serial="K01-NEW"),
            )
        assert serial_err.value.http_status == 409

        with pytest.raises(Conflict, match="主力开机配置") as room_err:
            await ac_unit_service.update_ac_unit(
                session,
                ac_unit_id=unit_a1.id,
                payload=AcUnitUpdateIn(room_id=room_b.id),
            )
        assert room_err.value.http_status == 409

        reloaded = await session.get(AcUnit, unit_a1.id)
        assert reloaded is not None
        assert (reloaded.serial, reloaded.room_id) == ("K01", room_a.id)

        renamed = await ac_unit_service.update_ac_unit(
            session,
            ac_unit_id=unit_a1.id,
            payload=AcUnitUpdateIn(name="一号机改名"),
        )
        assert renamed.name == "一号机改名"
        assert renamed.serial == "K01"
        assert renamed.room.id == room_a.id


async def test_relocate_ac_units_blocks_batch_if_moved_unit_is_used() -> None:
    """验证批量改派中任一跨房间机组仍在原房间服务组合中时整批拒绝。"""
    async with _hvac_sqlite_session() as session:
        room_a, room_b, unit_a1, unit_b1 = await _seed_room_and_units(session)
        unit_a2 = AcUnit(
            id=uuid.uuid4(),
            room_id=room_a.id,
            serial="K03",
            name="三号机",
            created_at=NOW,
            updated_at=NOW,
        )
        session.add(unit_a2)
        await session.flush()
        await _seed_model(
            session,
            room_id=room_a.id,
            name="一室联合预测",
            serving_sets=[["K01"]],
        )

        with pytest.raises(Conflict, match="一室联合预测") as caught:
            await ac_unit_service.relocate_ac_units(
                session,
                payload=AcUnitRelocateIn(
                    ac_unit_ids=[unit_a1.id, unit_a2.id, unit_b1.id],
                    room_id=room_b.id,
                ),
            )
        assert caught.value.http_status == 409
        rows = (await session.scalars(select(AcUnit))).all()
        by_id = {row.id: row.room_id for row in rows}
        assert by_id[unit_a1.id] == room_a.id
        assert by_id[unit_a2.id] == room_a.id
        assert by_id[unit_b1.id] == room_b.id

        moved = await ac_unit_service.relocate_ac_units(
            session,
            payload=AcUnitRelocateIn(
                ac_unit_ids=[unit_a2.id, unit_b1.id],
                room_id=room_b.id,
            ),
        )
        assert moved.moved_count == 1
        assert (await session.get(AcUnit, unit_a2.id)) is not None
        assert (
            await session.scalar(
                select(AcUnit.room_id).where(AcUnit.id == unit_a2.id)
            )
        ) == room_b.id


async def test_patch_ac_model_clears_description_with_explicit_null(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 PATCH 预测配置时传显式 null 清空描述，未传则保留原描述。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        ac_model_service.ac_room_model_timeline,
        "sync_all_room_model_histories",
        AsyncMock(),
    )
    async with _hvac_sqlite_session() as session:
        room_a, _, _, _ = await _seed_room_and_units(session)
        model = await _seed_model(
            session,
            room_id=room_a.id,
            name="描述测试配置",
            serving_sets=[["K01"]],
            description="原有说明",
        )

        kept = await ac_model_service.patch_model(
            session,
            model.id,
            AcModelPatchIn.model_validate({"name": "描述测试配置改名"}),
        )
        assert kept.name == "描述测试配置改名"
        assert kept.description == "原有说明"

        cleared = await ac_model_service.patch_model(
            session,
            model.id,
            AcModelPatchIn.model_validate({"description": None}),
        )
        assert cleared.description is None

        updated = await ac_model_service.patch_model(
            session,
            model.id,
            AcModelPatchIn.model_validate({"description": "新的说明"}),
        )
        assert updated.description == "新的说明"
