"""验证步骤输入与输出预览的扁平化、解包及截断提示契约。"""

from llmcore.output import step_preview


def test_no_input_is_none_not_an_empty_table() -> None:
    """验证无入参或空入参字典返回空值。"""
    assert step_preview.input_preview(None) is None
    assert step_preview.input_preview({}) is None


def test_a_plain_string_value_keeps_its_quotes_off() -> None:
    """验证普通字符串入参值保留原文而不追加引号。"""
    flat = step_preview.input_preview({"node_id": "n-1"})
    assert flat == {"node_id": "n-1"}


def test_a_nested_value_is_flattened_to_one_line_of_json() -> None:
    """验证嵌套对象入参值会被序列化为单行 JSON。"""
    flat = step_preview.input_preview({"geometry": {"x": 1, "y": 2}})
    assert flat is not None
    assert flat["geometry"] == '{"x": 1, "y": 2}'


def test_a_long_value_is_cut_and_says_so() -> None:
    """验证超长入参值会被截断并附带截断提示。"""
    flat = step_preview.input_preview({"text": "点" * 900})
    assert flat is not None
    value = flat["text"]
    assert len(value) < 900
    assert "已截断" in value


def test_too_many_keys_are_counted_not_dropped() -> None:
    """验证超出键数量上限的入参会汇总剩余项数。"""
    given = {f"k{index}": index for index in range(step_preview.MAX_KEYS + 3)}
    flat = step_preview.input_preview(given)
    assert flat is not None
    assert len(flat) == step_preview.MAX_KEYS + 1
    assert "另有 3 项未摊开" in "".join(flat.values())


def test_the_stored_body_wrapper_is_peeled_off() -> None:
    """验证产出预览会剥离外层 body 包装字段。"""
    assert (
        step_preview.output_preview({"body": "一共 3 个点位"})
        == "一共 3 个点位"
    )


def test_an_output_without_the_wrapper_still_renders() -> None:
    """验证无 body 包装的产出对象仍序列化为文本展示。"""
    assert step_preview.output_preview({"count": 3}) == '{"count": 3}'


def test_a_long_output_is_cut_and_says_so() -> None:
    """验证超长产出文本会被截断并附带截断提示。"""
    text = step_preview.output_preview({"body": "位" * 5000})
    assert text is not None
    assert len(text) < 5000
    assert "已截断" in text


def test_no_output_is_none() -> None:
    """验证无产出或空产出字典返回空值。"""
    assert step_preview.output_preview(None) is None
    assert step_preview.output_preview({}) is None
