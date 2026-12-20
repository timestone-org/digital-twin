"""试算读数入参对非有限值与有限越界值的校验契约测试。"""

import math

import pytest
from pydantic import ValidationError

from platform_server.apps.hvac.schemas import PredictReadingsIn

FIELDS = [  # 试算接口接受的实时读数字段列表
    "workshop_temp_avg",
    "workshop_humidity_avg",
    "fresh_air_temp",
    "fresh_air_humidity",
    "chilled_water_supply_temp",
]


@pytest.mark.parametrize("value", [math.inf, -math.inf, math.nan])
@pytest.mark.parametrize("field", FIELDS)
def test_a_non_finite_reading_is_rejected(field: str, value: float) -> None:
    """验证各读数字段均拒绝无穷大与非数值输入。

    Args: field, value。
    """
    with pytest.raises(ValidationError):
        PredictReadingsIn.model_validate({field: value})


def test_finite_readings_pass_unchanged() -> None:
    """验证有限但越界的读数值可原样通过校验。"""
    reading = PredictReadingsIn.model_validate(
        {"workshop_temp_avg": 273305.0, "workshop_humidity_avg": 120.0}
    )
    assert reading.workshop_temp_avg == 273305.0
    assert reading.workshop_humidity_avg == 120.0
