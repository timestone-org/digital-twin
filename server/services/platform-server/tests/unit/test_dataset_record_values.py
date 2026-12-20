"""验证台账记录写入分派、字段值清洗与合并契约。"""

import uuid
from typing import Any

import pytest

from platform_server.apps.dataset.errors import DatasetRecordInvalid
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.services.record_values import (
    Actor,
    coerce,
    merge_overrides,
    merge_values,
    require_filled,
    sanitize,
)

ACTOR = Actor(user_id="u-1", name="张三")  # 示例操作人


def column(key: str, **overrides: Any) -> DatasetColumn:
    """构造最小可用的台账列定义。Args: key, overrides。"""
    fields: dict[str, Any] = {
        "table_id": uuid.uuid4(),
        "key": key,
        "name": key,
        "data_type": "number",
        "source": "manual",
        "agg": "avg",
        "order_index": 0,
        "is_required": False,
    }
    fields.update(overrides)
    return DatasetColumn(**fields)


def test_a_formula_column_is_never_written_from_a_submission() -> None:
    """验证提交的公式列值被忽略而不写入记录或修正。"""
    columns = [column("能耗", source="formula", formula="1 + 1")]

    result = sanitize({"能耗": 5}, columns, actor=ACTOR)

    assert result.values == {}
    assert result.overrides == {}


def test_a_point_column_goes_to_the_override_channel() -> None:
    """验证提交的点位列值进入人工修正通道。"""
    columns = [column("温度", source="point", node_key="s:t")]

    result = sanitize({"温度": 25}, columns, actor=ACTOR)

    assert result.values == {}
    assert result.overrides["温度"]["v"] == 25.0
    assert result.overrides["温度"]["by_name"] == "张三"


def test_an_empty_point_value_revokes_the_correction() -> None:
    """验证点位列显式提交空值时标记为撤销修正。"""
    columns = [column("温度", source="point", node_key="s:t")]

    result = sanitize({"温度": ""}, columns, actor=ACTOR)

    assert result.overrides == {}
    assert result.cleared == frozenset({"温度"})


def test_a_point_column_never_takes_a_default_value() -> None:
    """验证点位列未提交时不套用默认值。"""
    columns = [column("温度", source="point", node_key="s:t", default_value=1)]

    result = sanitize({}, columns, actor=ACTOR)

    assert result.overrides == {}
    assert result.cleared == frozenset()


def test_a_missing_manual_column_falls_back_to_its_default() -> None:
    """验证未提交的人工列回落到默认值。"""
    columns = [column("班次", data_type="string", default_value="早班")]

    result = sanitize({}, columns, actor=ACTOR)

    assert result.values == {"班次": "早班"}
    assert result.submitted == frozenset()


def test_a_required_manual_column_must_be_filled() -> None:
    """验证必填人工列缺失时校验失败。"""
    columns = [column("产量", is_required=True)]

    values = sanitize({}, columns, actor=ACTOR)
    with pytest.raises(DatasetRecordInvalid):
        require_filled(values.values, columns)


def test_a_required_point_column_is_not_part_of_that_check() -> None:
    """验证必填点位列不参与人工录入必填校验。"""
    columns = [column("温度", source="point", node_key="s:t", is_required=True)]

    values = sanitize({}, columns, actor=ACTOR)
    require_filled(values.values, columns)
    assert values.values == {}


def test_a_non_numeric_value_for_a_number_column_is_rejected() -> None:
    """验证数值列拒绝非数字输入。"""
    with pytest.raises(DatasetRecordInvalid):
        coerce("abc", column("产量"))


def test_an_infinite_number_is_rejected_before_it_reaches_jsonb() -> None:
    """验证数值列拒绝无穷大输入。"""
    with pytest.raises(DatasetRecordInvalid):
        coerce("inf", column("产量"))


def test_an_oversized_integer_is_rejected_instead_of_crashing() -> None:
    """验证数值列拒绝超出浮点范围的大整数。"""
    with pytest.raises(DatasetRecordInvalid):
        coerce("9" * 400, column("产量"))


def test_chinese_words_are_accepted_for_a_boolean_column() -> None:
    """验证布尔列支持中文真假词解析。"""
    assert coerce("是", column("合格", data_type="bool")) is True
    assert coerce("否", column("合格", data_type="bool")) is False


def test_a_blank_string_is_an_empty_value_not_a_zero() -> None:
    """验证空白字符串清洗为空值而非零。"""
    assert coerce("   ", column("产量")) is None


def test_a_none_value_stays_empty_for_every_type() -> None:
    """验证空值输入在各列类型下保持为空。"""
    assert coerce(None, column("产量")) is None
    assert coerce(None, column("班次", data_type="string")) is None


def test_a_boolean_submitted_to_a_number_column_becomes_one_or_zero() -> None:
    """验证布尔值提交至数值列时转为一或零。"""
    assert coerce(True, column("产量")) == 1.0
    assert coerce(False, column("产量")) == 0.0


def test_a_number_submitted_to_a_boolean_column_reads_as_nonzero() -> None:
    """验证数字提交至布尔列时按非零判定。"""
    assert coerce(0, column("合格", data_type="bool")) is False
    assert coerce(2, column("合格", data_type="bool")) is True


def test_an_unrecognised_word_for_a_boolean_column_is_rejected() -> None:
    """验证布尔列拒绝无法识别的文本值。"""
    with pytest.raises(DatasetRecordInvalid):
        coerce("大概吧", column("合格", data_type="bool"))


def test_a_non_string_value_for_a_text_column_is_stringified() -> None:
    """验证文本列将非字符串值转为字符串。"""
    assert coerce(7, column("班次", data_type="string")) == "7"


def test_editing_one_column_keeps_the_other_stored_values() -> None:
    """验证单列更新合并时保留其他已存字段。"""
    columns = [column("产量"), column("温度", source="point", node_key="s:t")]
    result = sanitize({"产量": 7}, columns, actor=ACTOR)

    merged = merge_values({"产量": 3.0, "温度": 20.0, "旧列": "x"}, result)

    assert merged == {"产量": 7.0, "温度": 20.0, "旧列": "x"}


def test_an_unsubmitted_manual_column_is_not_reset_to_its_default() -> None:
    """验证未提交的人工列在合并时不重置为默认值。"""
    columns = [
        column("产量"),
        column("班次", data_type="string", default_value="早班"),
    ]
    result = sanitize({"产量": 7}, columns, actor=ACTOR)

    merged = merge_values({"产量": 3.0, "班次": "夜班"}, result)

    assert merged == {"产量": 7.0, "班次": "夜班"}


def test_merging_overrides_drops_only_the_ones_submitted_empty() -> None:
    """验证合并修正时仅移除显式提交为空的列。"""
    columns = [
        column("温度", source="point", node_key="s:t"),
        column("湿度", source="point", node_key="s:h"),
    ]
    result = sanitize({"温度": ""}, columns, actor=ACTOR)

    merged = merge_overrides({"温度": {"v": 25.0}, "湿度": {"v": 40.0}}, result)

    assert set(merged) == {"湿度"}
