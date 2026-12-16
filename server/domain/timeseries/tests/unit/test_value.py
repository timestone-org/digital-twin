"""锁住归档两列的编解码：布尔量进数值列、其余进 JSON 文本列、0.0 不当空值。"""

from datetime import UTC, datetime

import pytest

from timeseries.value import read_value, split_value


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (True, (1.0, None)),
        (False, (0.0, None)),
        (42, (42.0, None)),
        (0, (0.0, None)),
        (-3.5, (-3.5, None)),
    ],
    ids=["真", "假", "整数", "零", "负小数"],
)
def test_split_puts_numbers_and_booleans_in_the_numeric_column(
    value: object, expected: tuple[float | None, str | None]
) -> None:
    assert split_value(value) == expected


def test_split_leaves_both_columns_empty_for_a_missing_reading() -> None:
    assert split_value(None) == (None, None)


@pytest.mark.parametrize(
    ("value", "expected_text"),
    [
        ("warm", '"warm"'),
        ("", '""'),
        ("42", '"42"'),
        ('{"a": 1}', '"{\\"a\\": 1}"'),
        ([1, "a"], '[1, "a"]'),
        ({"unit": "℃"}, '{"unit": "℃"}'),
    ],
    ids=["文本", "空串", "数字样文本", "JSON 样文本", "数组", "对象"],
)
def test_split_encodes_everything_else_as_json_text(
    value: object, expected_text: str
) -> None:
    assert split_value(value) == (None, expected_text)


def test_split_keeps_non_ascii_text_unescaped() -> None:
    assert split_value("出口温度") == (None, '"出口温度"')


def test_split_sends_an_over_range_integer_to_the_text_column() -> None:
    # ⚠ 溢出若抛出去，归档流会卡在同一条目上重试不休，整个数据源不再落库
    assert split_value(10**400) == (None, "1" + "0" * 400)


def test_split_falls_back_to_the_string_form_of_an_alien_object() -> None:
    moment = datetime(2026, 8, 14, 8, 0, tzinfo=UTC)
    assert split_value(moment) == (None, '"2026-08-14 08:00:00+00:00"')


def test_read_prefers_the_numeric_column() -> None:
    assert read_value(3.5, '"stale"') == 3.5


def test_read_keeps_zero_as_a_reading() -> None:
    # ⚠ 判真假会让 0.0 掉进文本分支，读出一个陈旧的字符串
    assert read_value(0.0, '"stale"') == 0.0


def test_read_yields_none_when_both_columns_are_empty() -> None:
    assert read_value(None, None) is None


@pytest.mark.parametrize(
    ("value_text", "expected"),
    [
        ('"warm"', "warm"),
        ("[1, 2]", [1, 2]),
        ('{"unit": "℃"}', {"unit": "℃"}),
        ("true", True),
        ("null", None),
    ],
    ids=["文本", "数组", "对象", "布尔", "空"],
)
def test_read_decodes_the_text_column_as_json(
    value_text: str, expected: object
) -> None:
    assert read_value(None, value_text) == expected


@pytest.mark.parametrize(
    "value_text",
    ["", "not json at all", "{"],
    ids=["空串", "散文", "半截 JSON"],
)
def test_read_returns_undecodable_text_verbatim(value_text: str) -> None:
    assert read_value(None, value_text) == value_text


@pytest.mark.parametrize(
    "value",
    [float("nan"), float("inf"), float("-inf")],
    ids=["NaN", "正无穷", "负无穷"],
)
def test_split_treats_a_non_finite_number_as_no_value(value: float) -> None:
    # 读侧的 JSON 序列化是 allow_nan=False：这一行进了 value_num，
    # 凡窗口内含它的历史请求就整个 500
    assert split_value(value) == (None, None)


@pytest.mark.parametrize(
    "value",
    [float("nan"), float("inf")],
    ids=["NaN", "无穷"],
)
def test_a_non_finite_number_does_not_land_in_the_text_column(
    value: float,
) -> None:
    # ⚠ 只把它从数值列拿掉是不够的：落文本列会写出 NaN 字面量，
    # 读回来还是 nan，问题只是换了个列
    _, value_text = split_value(value)
    assert value_text is None


def test_split_drops_a_container_holding_a_non_finite_number() -> None:
    # json 会把它写成 `Infinity`，那不是合法 JSON——Python 自己读得回来，
    # SQL 的 ::jsonb 与任何非 Python 读者都会炸
    assert split_value([1.0, float("inf")]) == (None, None)


def test_split_keeps_a_container_of_finite_numbers() -> None:
    assert split_value([1.0, 2.5]) == (None, "[1.0, 2.5]")


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (2**53 - 1, (9007199254740991.0, None)),
        (2**53, (9007199254740992.0, None)),
        (-(2**53), (-9007199254740992.0, None)),
        (1e20, (1e20, None)),
    ],
    ids=["2^53-1", "2^53", "-2^53", "大浮点数"],
)
def test_split_keeps_exact_range_integers_and_large_floats_in_numeric_column(
    value: int | float, expected: tuple[float | None, str | None]
) -> None:
    assert split_value(value) == expected


@pytest.mark.parametrize(
    ("value", "expected_text"),
    [
        (2**53 + 1, "9007199254740993"),
        (-(2**53 + 1), "-9007199254740993"),
        (2**63 - 1, "9223372036854775807"),
        (-(2**63), "-9223372036854775808"),
        (2**64 - 1, "18446744073709551615"),
    ],
    ids=["2^53+1", "-(2^53+1)", "Int64上限", "Int64下限", "UInt64上限"],
)
def test_split_routes_integers_beyond_float64_precision_to_text_column(
    value: int, expected_text: str
) -> None:
    assert split_value(value) == (None, expected_text)


def test_split_drops_an_integer_exceeding_json_digit_limit() -> None:
    assert split_value(10**5000) == (None, None)


def test_split_drops_a_dict_with_unserializable_keys() -> None:
    assert split_value({(1, 2): "x"}) == (None, None)


@pytest.mark.parametrize(
    ("value", "expected_text"),
    [
        (chr(0xD800), '"\ufffd"'),
        (chr(0xDFFF), '"\ufffd"'),
        (f"prefix{chr(0xD800)}suffix", '"prefix\ufffdsuffix"'),
        (chr(0xD800) + chr(0xDC00), '"\ufffd\ufffd"'),
        (["ok", chr(0xD800)], '["ok", "\ufffd"]'),
        ({f"k{chr(0xDC00)}": f"v{chr(0xDFFF)}"}, '{"k\ufffd": "v\ufffd"}'),
    ],
    ids=[
        "高代理",
        "低代理",
        "嵌入代理",
        "成对代理码点",
        "列表含代理",
        "字典键值含代理",
    ],
)
def test_split_sanitizes_lone_surrogates_into_valid_utf8_json(
    value: object, expected_text: str
) -> None:
    value_num, value_text = split_value(value)
    assert value_num is None
    assert value_text == expected_text
    assert value_text.encode("utf-8")


def test_split_sanitizes_surrogates_from_alien_object_string_form() -> None:
    class SurrogateObject:
        def __str__(self) -> str:
            return f"err:{chr(0xD800)}"

    value_num, value_text = split_value(SurrogateObject())
    assert value_num is None
    assert value_text == '"err:\ufffd"'
    assert value_text.encode("utf-8")


@pytest.mark.parametrize(
    ("value", "expected_text"),
    [
        ("\ud7ff", '"\ud7ff"'),
        ("\ue000", '"\ue000"'),
        ("出口温度🌡", '"出口温度🌡"'),
        (r"\ud800", '"\\\\ud800"'),
    ],
    ids=["代理下邻", "代理上邻", "四字节表情", "字面反斜杠转义"],
)
def test_split_preserves_valid_unicode_around_surrogate_range(
    value: str, expected_text: str
) -> None:
    assert split_value(value) == (None, expected_text)
