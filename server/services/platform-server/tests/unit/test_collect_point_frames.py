"""实时点位推送帧构造、状态判定、变更筛选与分片契约测试。"""

import json
import uuid
from functools import partial

import pytest

from platform_server.apps.collect.services import PointReading
from platform_server.apps.collect.services.point_frames import (
    KEY_ERROR,
    KEY_NODE,
    KEY_QUALITY,
    KEY_STATE,
    KEY_TIMESTAMP_MS,
    KEY_VALUE,
    MISSING_REASON,
    NON_FINITE_REASON,
    POINT_STATE_ERROR,
    POINT_STATE_OK,
    POINT_STATE_STALE,
    POINT_STATES,
    STALE_REASON,
    changed_items,
    error_items,
    index_by_node_key,
    shards,
)
from platform_server.apps.collect.services.point_frames import (
    build_items as build_point_items,
)

SOURCE = "0198f0c0-0000-7000-8000-00000000abcd"  # 测试数据源 ID
OUTLET = f"{SOURCE}:outlet_temp"  # 出水温度点位键
INLET = f"{SOURCE}:inlet_temp"  # 进水温度点位键
NOW_MS = 1_760_000_000_000  # 固定测试时间戳（毫秒）
A_DAY_MS = 86_400_000  # 一天毫秒数
build_items = partial(
    build_point_items, online_sources=frozenset({uuid.UUID(SOURCE)})
)


def reading(
    value: object, *, age_ms: int = 0, quality: str = "good"
) -> PointReading:
    """一条读数，时刻按「比此刻早多少毫秒」给。

    Args: value, age_ms, quality。
    """
    return PointReading(
        value=value, timestamp_ms=NOW_MS - age_ms, quality=quality
    )


def test_a_reading_is_pushed_as_ok_with_its_own_timestamp() -> None:
    """验证正常读数以 ok 状态和原始时间戳构造推送条目。"""
    items = build_items([OUTLET], {OUTLET: reading(21.5, age_ms=1_000)})
    assert items == [
        {
            KEY_NODE: OUTLET,
            KEY_STATE: POINT_STATE_OK,
            KEY_VALUE: 21.5,
            KEY_TIMESTAMP_MS: NOW_MS - 1_000,
            KEY_QUALITY: "good",
        }
    ]


def test_a_zero_reading_is_a_reading_and_not_an_absence() -> None:
    """验证数值 0 被视为有效读数而非缺失。"""
    items = build_items([OUTLET], {OUTLET: reading(0)})
    assert items[0][KEY_VALUE] == 0
    assert items[0][KEY_STATE] == POINT_STATE_OK


def test_a_value_that_has_not_changed_all_day_is_still_a_normal_value() -> None:
    """验证长时间未变化的读数仍保持 ok 状态与原时间戳。"""
    items = build_items([OUTLET], {OUTLET: reading(21.5, age_ms=A_DAY_MS)})
    assert items[0][KEY_STATE] == POINT_STATE_OK
    assert items[0][KEY_TIMESTAMP_MS] == NOW_MS - A_DAY_MS


def test_a_point_without_a_snapshot_says_so_and_carries_no_value() -> None:
    """验证缺少快照的点位输出错误状态且不包含 value 字段。"""
    items = build_items([OUTLET], {})
    assert items == [
        {
            KEY_NODE: OUTLET,
            KEY_STATE: POINT_STATE_ERROR,
            KEY_ERROR: MISSING_REASON,
        }
    ]


def test_an_unconfirmed_source_keeps_the_last_value_and_quality_as_stale() -> (
    None
):
    """验证数据源不在线时保留最后读数和质量并标记为 stale。"""
    items = build_point_items(
        [OUTLET], {OUTLET: reading(21.5, quality="uncertain")}, frozenset()
    )
    assert items == [
        {
            KEY_NODE: OUTLET,
            KEY_STATE: POINT_STATE_STALE,
            KEY_VALUE: 21.5,
            KEY_TIMESTAMP_MS: NOW_MS,
            KEY_QUALITY: "uncertain",
            KEY_ERROR: STALE_REASON,
        }
    ]


@pytest.mark.parametrize(
    "value",
    [
        float("nan"),
        float("inf"),
        float("-inf"),
        [1.0, float("nan")],
        {"raw": [float("inf")]},
    ],
)
def test_a_non_finite_value_is_pushed_as_unavailable(value: object) -> None:
    """验证含非有限浮点数的读数转为错误条目且可严格 JSON 序列化。

    Args: value。
    """
    items = build_items([OUTLET], {OUTLET: reading(value)})
    assert items == [
        {
            KEY_NODE: OUTLET,
            KEY_STATE: POINT_STATE_ERROR,
            KEY_ERROR: NON_FINITE_REASON,
        }
    ]
    json.dumps(items, allow_nan=False)


def test_an_overflowing_number_literal_is_non_finite_too() -> None:
    """验证溢出数值字面量按非有限值输出错误条目。"""
    items = build_items([OUTLET], {OUTLET: reading(json.loads("1e999"))})
    assert items[0][KEY_STATE] == POINT_STATE_ERROR


@pytest.mark.parametrize("value", [[1.0, 2.0], {"raw": 1.5}, None, True, "NaN"])
def test_finite_values_of_any_shape_pass_through(value: object) -> None:
    """验证各类合法有限值均保持 ok 状态并原样通过。

    Args: value。
    """
    items = build_items([OUTLET], {OUTLET: reading(value)})
    assert items[0][KEY_STATE] == POINT_STATE_OK


def test_a_steady_non_finite_value_is_not_a_change() -> None:
    """验证持续处于非有限值的点位不会在相邻拍被判定为变化。"""
    previous = build_items([OUTLET], {OUTLET: reading(float("nan"))})
    current = build_items([OUTLET], {OUTLET: reading(float("nan"))})
    assert changed_items(current, index_by_node_key(previous)) == []


def test_the_items_keep_the_order_of_the_plan() -> None:
    """验证输出条目顺序与输入点位列表顺序一致。"""
    items = build_items([OUTLET, INLET], {})
    assert [item[KEY_NODE] for item in items] == [OUTLET, INLET]


def test_a_read_failure_marks_the_whole_batch_as_unreadable() -> None:
    """验证读取失败时将整批条目标记为 error 且不携带 value。"""
    items = error_items([OUTLET, INLET], reason="读不到")
    assert [item[KEY_STATE] for item in items] == [
        POINT_STATE_ERROR,
        POINT_STATE_ERROR,
    ]
    assert all(KEY_VALUE not in item for item in items)


def test_only_the_entries_that_differ_from_the_last_push_go_out() -> None:
    """验证变更筛选仅返回与上一拍不同的条目。"""
    previous = build_items(
        [OUTLET, INLET], {OUTLET: reading(21.5), INLET: reading(18.0)}
    )
    current = build_items(
        [OUTLET, INLET], {OUTLET: reading(21.5), INLET: reading(19.0)}
    )
    changed = changed_items(current, index_by_node_key(previous))
    assert [item[KEY_NODE] for item in changed] == [INLET]


def test_a_quality_change_alone_is_a_change_worth_pushing() -> None:
    """验证仅质量位变化也会被识别为需推送的变更。"""
    previous = build_items([OUTLET], {OUTLET: reading(21.5)})
    current = build_items(
        [OUTLET], {OUTLET: reading(21.5, quality="uncertain")}
    )
    changed = changed_items(current, index_by_node_key(previous))
    assert [item[KEY_QUALITY] for item in changed] == ["uncertain"]


def test_a_point_that_lost_its_snapshot_is_pushed_as_a_change() -> None:
    """验证点位从正常变为无快照时会被识别为变更。"""
    previous = build_items([OUTLET], {OUTLET: reading(21.5)})
    current = build_items([OUTLET], {})
    changed = changed_items(current, index_by_node_key(previous))
    assert [item[KEY_STATE] for item in changed] == [POINT_STATE_ERROR]


def test_nothing_changed_means_nothing_is_pushed() -> None:
    """验证前后状态完全一致时变更列表为空。"""
    items = build_items([OUTLET], {OUTLET: reading(21.5)})
    assert changed_items(items, index_by_node_key(items)) == []


def test_a_batch_over_the_ceiling_is_cut_by_the_sender() -> None:
    """验证超过分片上限的条目列表按上限拆分为多片。"""
    items = error_items(
        [f"{SOURCE}:point{index}" for index in range(5)], reason="x"
    )
    assert [len(shard) for shard in shards(items, 2)] == [2, 2, 1]


def test_a_batch_within_the_ceiling_stays_in_one_piece() -> None:
    """验证未超过分片上限的条目列表保持单片。"""
    items = error_items([OUTLET, INLET], reason="x")
    assert shards(items, 2) == [items]


def test_the_states_are_a_closed_set_of_strings() -> None:
    """验证点位推送状态为闭合的字符串集合。"""
    assert set(POINT_STATES) == {
        POINT_STATE_ERROR,
        POINT_STATE_OK,
        POINT_STATE_STALE,
    }
    assert all(isinstance(state, str) for state in POINT_STATES)
