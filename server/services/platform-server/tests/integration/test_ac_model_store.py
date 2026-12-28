"""验证空调模型相关数据表的存取、级联删除、分页与约束契约。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from integration.legacy_ac_trainer import (
    ac_model_artifact_crud,
    replace_model_predictions,
)
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    ac_model_prediction_crud,
)
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_FAILED,
    MODEL_STATUS_READY,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelArtifact,
    AcModelPrediction,
    Room,
    Workshop,
)

pytestmark = pytest.mark.requires_postgres

BASE = datetime(2026, 3, 1, 0, 0, tzinfo=UTC)  # 测试基准时刻


async def make_room(session: AsyncSession, label: str) -> uuid.UUID:
    """创建测试车间与房间并返回房间编号。Args: session, label。"""
    workshop = Workshop(name=f"{label}车间{uuid.uuid4().hex[:8]}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name=f"{label}房")
    session.add(room)
    await session.flush()
    return room.id


def make_model(room_id: uuid.UUID, *, name: str = "默认模型") -> AcModel:
    """构造待入队的测试模型记录。Args: room_id, name。"""
    return AcModel(
        room_id=room_id,
        name=name,
        serving_sets=[["K11"], ["K11", "K12"]],
        half_life_days=180.0,
        created_by="tester",
    )


def make_prediction(
    model_id: uuid.UUID, *, minute: int, p50: float = 30.0
) -> AcModelPrediction:
    """构造一条折外预测测试记录。Args: model_id, minute, p50。"""
    return AcModelPrediction(
        model_id=model_id,
        started_at=BASE + timedelta(minutes=minute),
        running_set=["K11"],
        actual_minutes=25,
        p10=p50 - 10,
        p50=p50,
        p90=p50 + 10,
        fold=0,
    )


async def test_serving_sets_round_trip_as_nested_arrays(
    db_session: AsyncSession,
) -> None:
    """验证服务组合嵌套列表读写保持一致。Args: db_session。"""
    room_id = await make_room(db_session, "往返")
    model = make_model(room_id)
    db_session.add(model)
    await db_session.flush()
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.serving_sets == [["K11"], ["K11", "K12"]]
    assert found.status == "queued"


async def test_the_same_name_can_repeat_across_rooms_only(
    db_session: AsyncSession,
) -> None:
    """验证模型名称仅在同一房间内限制唯一。Args: db_session。"""
    first = await make_room(db_session, "甲")
    second = await make_room(db_session, "乙")
    db_session.add(make_model(first, name="同名"))
    db_session.add(make_model(second, name="同名"))
    await db_session.flush()
    db_session.add(make_model(first, name="同名"))
    with pytest.raises(IntegrityError):
        await db_session.flush()


async def test_a_failed_model_must_carry_a_reason(
    db_session: AsyncSession,
) -> None:
    """验证失败状态的模型必须包含错误原因。Args: db_session。"""
    room_id = await make_room(db_session, "失败")
    model = make_model(room_id)
    model.status = MODEL_STATUS_FAILED
    db_session.add(model)
    with pytest.raises(IntegrityError):
        await db_session.flush()


async def test_ready_requires_training_output(
    db_session: AsyncSession,
) -> None:
    """验证就绪状态的模型必须包含训练产出信息。Args: db_session。"""
    room_id = await make_room(db_session, "就绪")
    model = make_model(room_id)
    model.status = MODEL_STATUS_READY
    db_session.add(model)
    with pytest.raises(IntegrityError):
        await db_session.flush()


async def test_deleting_a_model_takes_artifact_and_predictions(
    db_session: AsyncSession,
) -> None:
    """验证删除模型时级联清理工件与预测记录。Args: db_session。"""
    room_id = await make_room(db_session, "级联")
    model = make_model(room_id)
    db_session.add(model)
    await db_session.flush()
    await ac_model_artifact_crud.put(
        db_session,
        AcModelArtifact(
            model_id=model.id,
            payload=b"artifact-bytes",
            digest="0" * 64,
            format_version=1,
            sklearn_version="1.9.0",
        ),
    )
    await replace_model_predictions(
        db_session,
        model_id=model.id,
        rows=[make_prediction(model.id, minute=0)],
    )
    await db_session.delete(model)
    await db_session.flush()
    assert await ac_model_artifact_crud.get(db_session, model.id) is None
    rows = await ac_model_prediction_crud.page(
        db_session, model_id=model.id, running_set=None, offset=0, limit=10
    )
    assert rows == []


async def test_replacing_predictions_is_wholesale(
    db_session: AsyncSession,
) -> None:
    """验证替换预测记录会整体覆盖旧数据。Args: db_session。"""
    room_id = await make_room(db_session, "重放")
    model = make_model(room_id)
    db_session.add(model)
    await db_session.flush()
    await replace_model_predictions(
        db_session,
        model_id=model.id,
        rows=[make_prediction(model.id, minute=minute) for minute in (0, 1)],
    )
    await replace_model_predictions(
        db_session,
        model_id=model.id,
        rows=[make_prediction(model.id, minute=2)],
    )
    rows = await ac_model_prediction_crud.page(
        db_session, model_id=model.id, running_set=None, offset=0, limit=10
    )
    assert [row.started_at for row in rows] == [BASE + timedelta(minutes=2)]


async def test_prediction_pages_follow_the_offset(
    db_session: AsyncSession,
) -> None:
    """验证预测分页按起始时刻倒序且偏移准确。Args: db_session。"""
    room_id = await make_room(db_session, "翻页")
    model = make_model(room_id)
    db_session.add(model)
    await db_session.flush()
    await replace_model_predictions(
        db_session,
        model_id=model.id,
        rows=[make_prediction(model.id, minute=minute) for minute in range(5)],
    )
    first = await ac_model_prediction_crud.page(
        db_session, model_id=model.id, running_set=None, offset=0, limit=2
    )
    second = await ac_model_prediction_crud.page(
        db_session, model_id=model.id, running_set=None, offset=2, limit=2
    )
    minutes = [
        int((row.started_at - BASE).total_seconds() // 60)
        for row in [*first, *second]
    ]
    assert minutes == [4, 3, 2, 1]
    total = await ac_model_prediction_crud.count_matching(
        db_session, model_id=model.id, running_set=None
    )
    assert total == 5


async def test_crossed_quantiles_are_rejected_by_the_table(
    db_session: AsyncSession,
) -> None:
    """验证交叉分位数的预测记录会被存储层拒绝。Args: db_session。"""
    room_id = await make_room(db_session, "交叉")
    model = make_model(room_id)
    db_session.add(model)
    await db_session.flush()
    bad = make_prediction(model.id, minute=0)
    bad.p10 = 50.0
    db_session.add(bad)
    with pytest.raises(IntegrityError):
        await db_session.flush()


async def test_the_artifact_write_is_an_overwrite(
    db_session: AsyncSession,
) -> None:
    """验证写入模型工件会覆盖原有记录。Args: db_session。"""
    room_id = await make_room(db_session, "工件")
    model = make_model(room_id)
    db_session.add(model)
    await db_session.flush()
    for digest in ("1" * 64, "2" * 64):
        await ac_model_artifact_crud.put(
            db_session,
            AcModelArtifact(
                model_id=model.id,
                payload=digest.encode(),
                digest=digest,
                format_version=1,
                sklearn_version="1.9.0",
            ),
        )
    found = await ac_model_artifact_crud.get(db_session, model.id)
    assert found is not None
    assert found.digest == "2" * 64
