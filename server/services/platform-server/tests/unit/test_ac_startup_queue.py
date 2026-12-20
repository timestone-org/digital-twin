"""队列信封编解码单元测试（docs/agents/observability.md §4.2）。"""

import uuid

from lib.logging import (
    bind_log_context,
    current_traceparent,
    reset_log_context,
)
from platform_server.apps.hvac.services.ac_startup_queue import (
    ENVELOPE_VERSION,
    ShardMessage,
    decode,
)

BATCH_ID = uuid.UUID("11111111-1111-1111-1111-111111111111")  # 单测批次 ID
ROOM_ID = uuid.UUID("22222222-2222-2222-2222-222222222222")  # 单测房间 ID
# 单测固定链路追踪上下文标识
TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"


def make_message() -> ShardMessage:
    """构造测试用分片任务消息。"""
    return ShardMessage(
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        month="2026-02",
        traceparent=TRACEPARENT,
    )


def test_the_envelope_carries_traceparent() -> None:
    """验证队列信封保留链路追踪标识字段。"""
    assert make_message().to_fields()["traceparent"] == TRACEPARENT


def test_the_envelope_round_trips() -> None:
    """验证队列信封编码与解码往返一致。"""
    assert decode(make_message().to_fields()) == make_message()


def test_the_envelope_fields_are_all_strings() -> None:
    """验证队列信封所有字段值为字符串且包含版本号。"""
    fields = make_message().to_fields()
    assert all(isinstance(value, str) for value in fields.values())
    assert fields["envelope_version"] == ENVELOPE_VERSION


def test_the_envelope_does_not_carry_the_time_window() -> None:
    """验证队列信封仅包含规定字段且不携带时间窗口。"""
    assert set(make_message().to_fields()) == {
        "envelope_version",
        "batch_id",
        "room_id",
        "month",
        "traceparent",
    }


def test_a_message_from_another_envelope_version_is_unreadable() -> None:
    """验证版本不匹配的信封解码返回空值。"""
    fields = make_message().to_fields() | {"envelope_version": "99"}
    assert decode(fields) is None


def test_a_message_missing_a_field_is_unreadable() -> None:
    """验证缺少必需字段的信封解码返回空值。"""
    fields = make_message().to_fields()
    del fields["month"]
    assert decode(fields) is None


def test_a_message_with_a_broken_id_is_unreadable() -> None:
    """验证非法 UUID 字段的信封解码返回空值。"""
    fields = make_message().to_fields() | {"batch_id": "not-a-uuid"}
    assert decode(fields) is None


def test_an_empty_id_is_unreadable() -> None:
    """验证空字符串标识的信封解码返回空值。"""
    fields = make_message().to_fields() | {"room_id": ""}
    assert decode(fields) is None


def test_the_traceparent_follows_the_current_context() -> None:
    """验证存在日志上下文时沿用当前链路追踪标识。"""
    token = bind_log_context(
        trace_id="4bf92f3577b34da6a3ce929d0e0e4736",
        span_id="00f067aa0ba902b7",
    )
    try:
        assert current_traceparent() == TRACEPARENT
    finally:
        reset_log_context(token)


def test_a_traceparent_is_minted_when_there_is_no_context() -> None:
    """验证无日志上下文时生成格式合规的新链路追踪标识。"""
    minted = current_traceparent()
    assert minted.startswith("00-")
    assert len(minted.split("-")) == 4
