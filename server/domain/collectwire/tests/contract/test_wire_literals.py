"""校验 collectwire 对外线形与数据库契约字面量的稳定性。"""

from typing import get_args
from uuid import UUID

from collectwire import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_DISCOVER_CERTIFICATE,
    ACTION_ISSUE_CLIENT_CERTIFICATE,
    ACTION_READ,
    ACTION_READ_CLIENT_CERTIFICATE,
    ACTION_VALIDATE,
    ACTION_WRITE,
    ACTIONS,
    COLLECT_LEASE_KEY,
    DATA_TYPES,
    ERROR_CATEGORIES,
    REASON_CERTIFICATE_CHANGED,
    REASON_CERTIFICATE_EXTERNAL,
    REASON_HTTP_AUTH_REJECTED,
    REASON_HTTP_CONFIG_INVALID,
    REASON_HTTP_REQUEST_FAILED,
    REASON_HTTP_RESPONSE_INVALID,
    REASON_WRITE_OUTCOME_UNKNOWN,
    REASON_WRITE_REJECTED,
    REPLY_PREFIX,
    REQUEST_KEY,
    SNAPSHOT_FIELDS,
    SNAPSHOT_KEY_PREFIX,
    STATE_COLUMNS,
    STATE_TABLE_NAME,
    STATE_UNKNOWN,
    STATES,
    STATUS_ERROR,
    STATUS_OK,
    TRACEPARENT_KEY,
    DataType,
    ErrorCategory,
    reply_key,
    snapshot_key,
    snapshot_owner_stamp,
    snapshot_owners_key,
)

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源标识
REQUEST_ID = "0192f111-0000-7000-8000-00000000000a"  # 测试请求标识


def test_http_command_reasons_are_stable() -> None:
    """验证 HTTP 命令失败原因字面量保持稳定。"""
    assert (
        REASON_HTTP_CONFIG_INVALID,
        REASON_HTTP_AUTH_REJECTED,
        REASON_HTTP_REQUEST_FAILED,
        REASON_HTTP_RESPONSE_INVALID,
    ) == (
        "http_config_invalid",
        "http_auth_rejected",
        "http_request_failed",
        "http_response_invalid",
    )


def test_the_command_keys_are_the_ones_in_redis() -> None:
    """验证命令请求与回复键名符合 Redis 契约。"""
    assert REQUEST_KEY == "collect:cmd:req"
    assert REPLY_PREFIX == "collect:cmd:reply"
    assert reply_key(REQUEST_ID) == f"collect:cmd:reply:{REQUEST_ID}"


def test_the_snapshot_key_is_the_one_in_redis() -> None:
    """验证快照、租约与属主键名符合 Redis 契约。"""
    assert SNAPSHOT_KEY_PREFIX == "collect:snapshot"
    assert snapshot_key(SOURCE_ID) == f"collect:snapshot:{SOURCE_ID}"
    assert COLLECT_LEASE_KEY == "collect:leader"
    assert (
        snapshot_owners_key(SOURCE_ID) == f"collect:snapshot-owners:{SOURCE_ID}"
    )


def test_the_snapshot_payload_carries_exactly_three_fields() -> None:
    """验证快照载荷仅包含约定字段。"""
    assert set(SNAPSHOT_FIELDS) == {"value", "ts_ms", "quality"}


def test_the_actions_are_stable_words_not_numbers() -> None:
    """验证命令动作集合为稳定字符串枚举。"""
    assert ACTIONS == (
        ACTION_BROWSE,
        ACTION_BROWSE_SUBTREE,
        ACTION_DISCOVER_CERTIFICATE,
        ACTION_READ_CLIENT_CERTIFICATE,
        ACTION_ISSUE_CLIENT_CERTIFICATE,
        ACTION_READ,
        ACTION_WRITE,
        ACTION_VALIDATE,
    )
    assert set(ACTIONS) == {
        "browse",
        "browse_subtree",
        "discover_certificate",
        "read_client_certificate",
        "issue_client_certificate",
        "read",
        "write",
        "validate",
    }


def test_browsing_a_layer_and_a_subtree_are_two_actions() -> None:
    """验证单层浏览与子树浏览使用不同动作名。"""
    assert ACTION_BROWSE != ACTION_BROWSE_SUBTREE


def test_success_and_failure_use_two_stable_status_words() -> None:
    """验证成功与失败状态字面量保持稳定。"""
    assert (STATUS_OK, STATUS_ERROR) == ("ok", "error")


def test_the_envelope_key_for_the_trace_is_the_w3c_name() -> None:
    """验证链路追踪键名遵循 W3C 规范。"""
    assert TRACEPARENT_KEY == "traceparent"


def test_the_state_table_name_carries_no_schema_prefix() -> None:
    """验证运行态表名不包含 schema 前缀。"""
    assert STATE_TABLE_NAME == "collect_source_states"
    assert "." not in STATE_TABLE_NAME


def test_the_state_columns_are_the_ones_in_the_migration() -> None:
    """验证运行态表列名与数据库迁移定义一致。"""
    assert STATE_COLUMNS == (
        "source_id",
        "state",
        "point_count",
        "error_category",
        "error_detail",
        "leader_instance",
        "updated_at",
    )


def test_the_states_keep_the_check_constraint_order() -> None:
    """验证运行状态枚举顺序与数据库约束一致。"""
    assert STATES == ("connecting", "online", "offline")


def test_the_unknown_state_is_not_one_of_the_stored_states() -> None:
    """验证未知状态不包含在持久化状态集合内。"""
    assert STATE_UNKNOWN not in STATES


def test_the_error_categories_are_the_ones_in_the_check_constraint() -> None:
    """验证错误分类枚举与数据库约束一致。"""
    assert ERROR_CATEGORIES == ("transient", "config", "auth")


def test_the_error_category_literal_and_the_tuple_cannot_drift() -> None:
    """验证错误分类字面量联合与元组集合一致。"""
    assert set(get_args(ErrorCategory)) == set(ERROR_CATEGORIES)


def test_certificate_command_reasons_are_stable() -> None:
    """验证客户端证书命令失败原因字面量保持稳定。"""
    assert (REASON_CERTIFICATE_CHANGED, REASON_CERTIFICATE_EXTERNAL) == (
        "client_certificate_changed",
        "client_certificate_external",
    )


def test_the_data_types_are_the_ones_in_the_check_constraint() -> None:
    """验证数据类型枚举顺序与数据库约束一致。"""
    assert DATA_TYPES == ("bool", "float", "int", "string")


def test_the_data_type_literal_and_the_tuple_cannot_drift() -> None:
    """验证数据类型字面量联合与元组集合一致。"""
    assert set(get_args(DataType)) == set(DATA_TYPES)


def test_snapshot_owner_stamp_binds_the_exact_payload_bytes() -> None:
    """验证快照属主印记精确绑定租约与载荷内容。"""
    expected = (
        "ba7816bf8f01cfea414140de5dae2223" "b00361a396177a9cb410ff61f20015ad"
    )
    assert snapshot_owner_stamp("epoch", "abc") == f"epoch:{expected}"
    assert snapshot_owner_stamp("epoch", "abc ") != f"epoch:{expected}"


def test_unconfirmed_write_has_a_stable_wire_reason() -> None:
    """验证写入结果未确认原因字面量保持稳定。"""
    assert REASON_WRITE_OUTCOME_UNKNOWN == "write_outcome_unknown"


def test_confirmed_write_refusal_has_a_stable_wire_reason() -> None:
    """验证写入被拒绝原因字面量保持稳定。"""
    assert REASON_WRITE_REJECTED == "write_rejected"
