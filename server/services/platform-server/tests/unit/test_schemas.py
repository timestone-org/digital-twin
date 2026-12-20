"""暖通入参模型的字段约束、空白校验与批量上限契约测试。"""

import uuid

import pytest
from pydantic import ValidationError

from platform_server.apps.hvac.schemas import (
    MAX_RELOCATE_BATCH,
    AcUnitCreateIn,
    AcUnitRelocateIn,
    AcUnitUpdateIn,
    RoomCreateIn,
    WorkshopCreateIn,
)

ROOM_ID = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")  # 示例房间标识


def test_names_are_trimmed() -> None:
    """验证名称字段会去除首尾空白字符。"""
    assert WorkshopCreateIn(name="  一号车间  ").name == "一号车间"


@pytest.mark.parametrize("raw", ["", "   ", "x" * 65])
def test_names_outside_the_length_bounds_are_rejected(raw: str) -> None:
    """验证空串、纯空白或超长名称会被拒绝。

    Args: raw。
    """
    with pytest.raises(ValidationError):
        WorkshopCreateIn(name=raw)


def test_unknown_fields_are_rejected() -> None:
    """验证包含未声明字段的入参会被拒绝。"""
    with pytest.raises(ValidationError):
        WorkshopCreateIn.model_validate({"name": "一号车间", "nmae": "x"})


def test_creating_an_ac_unit_requires_a_room() -> None:
    """验证创建空调设备时必须指定所属房间。"""
    with pytest.raises(ValidationError):
        AcUnitCreateIn.model_validate({"serial": "AC-001", "name": "东侧机"})


def test_creating_a_room_requires_a_workshop() -> None:
    """验证创建房间时必须指定所属车间。"""
    with pytest.raises(ValidationError):
        RoomCreateIn.model_validate({"name": "注塑房"})


def test_an_update_with_no_fields_is_valid_and_changes_nothing() -> None:
    """验证空更新入参合法且不包含待修改字段。"""
    payload = AcUnitUpdateIn()
    assert payload.model_dump(exclude_unset=True) == {}


def test_relocate_rejects_an_empty_batch() -> None:
    """验证批量迁移设备拒绝空列表。"""
    with pytest.raises(ValidationError):
        AcUnitRelocateIn(ac_unit_ids=[], room_id=ROOM_ID)


def test_relocate_has_a_hard_batch_ceiling() -> None:
    """验证批量迁移设备数量超出上限时会被拒绝。"""
    too_many = [uuid.uuid4() for _ in range(MAX_RELOCATE_BATCH + 1)]
    with pytest.raises(ValidationError):
        AcUnitRelocateIn(ac_unit_ids=too_many, room_id=ROOM_ID)
