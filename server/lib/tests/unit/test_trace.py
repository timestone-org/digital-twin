"""验证 W3C traceparent 的组装、规整、兜底与解析往返契约。"""

import pytest

from lib.logging import (
    bind_log_context,
    compose_traceparent,
    current_traceparent,
    new_span_id,
    new_trace_id,
    parse_traceparent,
    reset_log_context,
)

TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"  # 示例链路追踪 ID
SPAN_ID = "00f067aa0ba902b7"  # 示例跨度 ID
TRACEPARENT = f"00-{TRACE_ID}-{SPAN_ID}-01"  # 示例 traceparent 请求头
TRACE_HEX = 32  # 链路追踪 ID 十六进制长度
SPAN_HEX = 16  # 跨度 ID 十六进制长度


def test_a_full_pair_composes_verbatim() -> None:
    """验证合法标识对能按原样组装为 traceparent。"""
    assert compose_traceparent(TRACE_ID, SPAN_ID) == TRACEPARENT


def test_the_generators_produce_the_widths_the_spec_requires() -> None:
    """验证生成器产出的追踪与跨度标识长度符合规范。"""
    assert len(new_trace_id()) == TRACE_HEX
    assert len(new_span_id()) == SPAN_HEX


def test_a_composed_traceparent_always_parses_back() -> None:
    """验证兜底或规整后的 traceparent 始终可被重新解析。"""
    assert parse_traceparent(compose_traceparent(None, None)) is not None
    assert parse_traceparent(compose_traceparent("ABC", "-")) is not None


def test_missing_ids_are_minted_rather_than_zero_filled() -> None:
    """验证缺失标识会重新生成而非填充全零。"""
    composed = compose_traceparent(None, None)
    assert composed.split("-")[1] != "0" * TRACE_HEX


def test_ids_are_normalised_to_the_required_width() -> None:
    """验证带分隔符或长度不足的标识会被规整为规范宽度。"""
    composed = compose_traceparent("4bf92f35-77b3-4da6-a3ce-929d0e0e4736", "ab")
    trace, span = composed.split("-")[1:3]
    assert trace == TRACE_ID
    assert span == "ab".rjust(SPAN_HEX, "0")


def test_a_non_hex_id_is_treated_as_absent() -> None:
    """验证非十六进制标识会按缺失处理并替换为合法标识。"""
    composed = compose_traceparent("zzzz", SPAN_ID)
    assert parse_traceparent(composed) is not None
    assert composed.split("-")[1] != "zzzz".rjust(TRACE_HEX, "0")


def test_parsing_rejects_a_malformed_traceparent() -> None:
    """验证畸形 traceparent 解析返回空。"""
    assert parse_traceparent(None) is None
    assert parse_traceparent("") is None
    assert parse_traceparent(f"01-{TRACE_ID}-{SPAN_ID}-01") is None
    assert parse_traceparent(f"00-{TRACE_ID}-{SPAN_ID}") is None


def test_the_current_context_is_followed_when_there_is_one() -> None:
    """验证存在上下文时会沿用当前链路标识生成 traceparent。"""
    token = bind_log_context(trace_id=TRACE_ID, span_id=SPAN_ID)
    try:
        assert current_traceparent() == TRACEPARENT
    finally:
        reset_log_context(token)


def test_a_fresh_link_is_minted_without_a_context() -> None:
    """验证无上下文时会生成可解析的新 traceparent。"""
    assert parse_traceparent(current_traceparent()) is not None


@pytest.mark.parametrize(
    ("trace", "parent"), [("0" * 32, "1" * 16), ("1" * 32, "0" * 16)]
)
def test_zero_ids_in_a_traceparent_are_invalid(trace: str, parent: str) -> None:
    """验证包含全零标识的 traceparent 会被解析拒绝。

    Args: trace, parent。
    """
    assert parse_traceparent(f"00-{trace}-{parent}-01") is None


def test_zero_local_context_is_replaced_when_composing_a_header() -> None:
    """验证全零本地上下文在组装时会被替换为非零合法标识。"""
    header = compose_traceparent("0" * 32, "0" * 16)
    _, trace, span, _ = header.split("-")
    assert trace.strip("0")
    assert span.strip("0")
