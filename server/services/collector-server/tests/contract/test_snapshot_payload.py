"""验证采集快照键名与点位载荷编码契约。

设计依据见 DASHBOARD_DESIGN.md §6。
"""

import json
from uuid import UUID

from collector_server.apps.collect.runtime.sink import encode_fields
from collectwire import snapshot_key

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 示例数据源 ID
TS_MS = 1_767_323_045_000  # 示例毫秒时间戳


def test_snapshot_key_is_one_hash_per_source() -> None:
    """验证快照键按单个数据源唯一生成。"""
    assert (
        snapshot_key(SOURCE_ID)
        == "collect:snapshot:0192f000-0000-7000-8000-000000000001"
    )


def test_field_name_is_the_point_code() -> None:
    """验证编码后的快照字段名为点位编码。"""
    encoded = encode_fields({"outlet_temp": (21.5, TS_MS, "good")})
    assert list(encoded) == ["outlet_temp"]


def test_payload_has_exactly_three_keys() -> None:
    """验证快照字段载荷仅包含值、时间戳与质量位三项。"""
    encoded = encode_fields({"outlet_temp": (21.5, TS_MS, "good")})
    assert json.loads(encoded["outlet_temp"]) == {
        "value": 21.5,
        "ts_ms": TS_MS,
        "quality": "good",
    }


def test_boolean_and_text_readings_survive_the_round_trip() -> None:
    """验证布尔、文本与空值读数经编码后保持原值。"""
    encoded = encode_fields(
        {
            "running": (True, TS_MS, "good"),
            "mode": ("auto", TS_MS, "uncertain"),
            "gone": (None, TS_MS, "bad"),
        }
    )
    assert [json.loads(encoded[name])["value"] for name in encoded] == [
        True,
        "auto",
        None,
    ]


def test_quality_is_one_of_the_three_protocol_independent_grades() -> None:
    """验证快照载荷中的质量位属于协议无关的三档取值。"""
    encoded = encode_fields({"a": (1, TS_MS, "uncertain")})
    assert json.loads(encoded["a"])["quality"] in {"good", "uncertain", "bad"}
