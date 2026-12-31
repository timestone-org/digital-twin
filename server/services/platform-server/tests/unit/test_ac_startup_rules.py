"""开机事件判定规则单元测试（docs/AC_STARTUP_DESIGN.md §3）。"""

from collections.abc import Iterable, Sequence
from datetime import UTC, datetime, timedelta

import pytest

from platform_server.apps.hvac.services.ac_startup_rules import (
    Episode,
    ExtractionRules,
    Frame,
    extract_episodes,
)
from platform_server.apps.hvac.startups import (
    OUTCOME_DATA_GAP,
    OUTCOME_SET_CHANGED,
    OUTCOME_TIMEOUT,
    OUTCOME_USABLE,
)

BASE = datetime(2026, 3, 1, 0, 0, tzinfo=UTC)  # 单测基准时刻
DEFAULTS = ExtractionRules()  # 单测默认抽取规则
# 不要求冷启动的取样口径，用来证明它只是一个参数
WARM = ExtractionRules(is_cold_start_required=False)
# 冷启动门槛用满 30 分钟，之后的分钟号都从 30 起
COLD = 30


def at(minute: int) -> datetime:
    """返回相对基准时刻偏移指定分钟的时刻。

    Args: minute。
    """
    return BASE + timedelta(minutes=minute)


def frame(
    minute: int,
    running: Iterable[str] = (),
    *,
    is_valid: bool = True,
    is_compliant: bool = False,
) -> Frame:
    """构造测试判定帧。

    Args: minute, running, is_valid, is_compliant。
    """
    serials = frozenset(running)
    return Frame(
        ts=at(minute),
        running=serials,
        is_valid=is_valid,
        is_compliant=is_compliant,
        readings={serial: {"workshop_temp_avg": 26.5} for serial in serials},
    )


def cold_frames(count: int = COLD, *, first: int = 0) -> list[Frame]:
    """构造连续有效且全停的测试帧序列。

    Args: count, first。
    """
    return [frame(first + offset) for offset in range(count)]


def run_frames(
    minutes: Sequence[int], running: Iterable[str], *, complied_at: int | None
) -> list[Frame]:
    """构造仅在指定达标时刻置位的运行帧序列。

    Args: minutes, running, complied_at。
    """
    return [
        frame(minute, running, is_compliant=minute == complied_at)
        for minute in minutes
    ]


def only(episodes: Sequence[Episode]) -> Episode:
    """断言事件列表仅包含一条事件并返回该事件。

    Args: episodes。
    """
    assert len(episodes) == 1, episodes
    return episodes[0]


@pytest.mark.parametrize(
    ("off_minutes", "expected"),
    [(29, 0), (30, 1), (45, 1)],
    ids=["one-short", "exactly-thirty", "well-past"],
)
def test_cold_start_requires_thirty_all_off_minutes(
    off_minutes: int, expected: int
) -> None:
    """验证冷启动判定要求前置全停满三十分钟。

    Args: off_minutes, expected。
    """
    frames = [
        *cold_frames(off_minutes),
        *run_frames(
            range(off_minutes, off_minutes + 20),
            ["K11"],
            complied_at=off_minutes + 10,
        ),
    ]
    assert len(extract_episodes(frames, rules=DEFAULTS)) == expected


def test_an_invalid_minute_breaks_the_all_off_streak() -> None:
    """验证无效分钟中断全停连续计数。"""
    frames = [
        *cold_frames(20),
        frame(20, is_valid=False),
        *cold_frames(20, first=21),
        *run_frames(range(41, 61), ["K11"], complied_at=50),
    ]
    assert extract_episodes(frames, rules=DEFAULTS) == []


def test_the_streak_restarts_and_still_yields_an_episode_after_a_break() -> (
    None
):
    """验证全停计数中断后重新累积满三十分钟仍可触发冷启动事件。"""
    frames = [
        *cold_frames(20),
        frame(20, is_valid=False),
        *cold_frames(30, first=21),
        *run_frames(range(51, 71), ["K11"], complied_at=60),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.started_at == at(51)
    assert episode.complied_at == at(60)
    assert episode.duration_minutes == 9


def test_dropping_the_cold_requirement_samples_the_current_state() -> None:
    """验证关闭冷启动要求时可直接抽取当前运行状态样本。"""
    frames = [
        *cold_frames(5),
        *run_frames(range(5, 40), ["K11"], complied_at=20),
    ]
    episode = only(extract_episodes(frames, rules=WARM))
    assert episode.started_at == at(5)
    assert episode.running_set == ("K11",)
    assert episode.duration_minutes == 15
    assert extract_episodes(frames, rules=DEFAULTS) == []


def test_a_stopped_room_is_not_a_current_state_sample() -> None:
    """验证全停房间不产生当前状态样本。"""
    assert extract_episodes(cold_frames(60), rules=WARM) == []


def test_a_compliant_room_does_not_reopen_every_minute() -> None:
    """验证持续达标的房间不重复产生新事件。"""
    frames = [
        *cold_frames(5),
        *[frame(minute, ["K11"]) for minute in range(5, 20)],
        *[
            frame(minute, ["K11"], is_compliant=True)
            for minute in range(20, 60)
        ],
    ]
    episode = only(extract_episodes(frames, rules=WARM))
    assert episode.started_at == at(5)
    assert episode.complied_at == at(20)


def test_drifting_out_of_band_starts_another_current_state_sample() -> None:
    """验证房间再次偏离范围时开启新的当前状态样本。"""
    frames = [
        *cold_frames(5),
        *[frame(minute, ["K11"]) for minute in range(5, 20)],
        *[
            frame(minute, ["K11"], is_compliant=True)
            for minute in range(20, 40)
        ],
        *[frame(minute, ["K11"]) for minute in range(40, 50)],
        *[
            frame(minute, ["K11"], is_compliant=True)
            for minute in range(50, 70)
        ],
    ]
    episodes = extract_episodes(frames, rules=WARM)
    assert [item.started_at for item in episodes] == [at(5), at(40)]
    assert [item.duration_minutes for item in episodes] == [15, 10]
    assert [item.outcome for item in episodes] == [
        OUTCOME_USABLE,
        OUTCOME_USABLE,
    ]


def test_staggered_starts_within_the_window_form_one_combination() -> None:
    """验证组合窗内顺序启动的机组归入同一次开机事件。"""
    frames = [
        *cold_frames(),
        frame(30, ["K11"]),
        *[frame(minute, ["K11"]) for minute in range(31, 34)],
        *[frame(minute, ["K11", "K12"]) for minute in range(34, 39)],
        *run_frames(range(39, 61), ["K11", "K12", "K13"], complied_at=60),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.started_at == at(30)
    assert episode.running_set == ("K11", "K12", "K13")
    assert episode.complied_at == at(60)
    assert episode.duration_minutes == 30
    assert episode.outcome == OUTCOME_USABLE


def test_a_start_at_the_window_edge_still_joins_the_combination() -> None:
    """验证组合窗右边界上的启动仍归入当前组合。"""
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 40)],
        *run_frames(range(40, 61), ["K11", "K12"], complied_at=60),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.running_set == ("K11", "K12")
    assert episode.outcome == OUTCOME_USABLE


def test_a_start_past_the_window_ends_the_episode() -> None:
    """验证超出组合窗后的新增启动判定为组合变更并结束事件。"""
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 41)],
        *run_frames(range(41, 61), ["K11", "K12"], complied_at=60),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.started_at == at(30)
    assert episode.running_set == ("K11",)
    assert episode.outcome == OUTCOME_SET_CHANGED
    assert episode.complied_at is None
    assert episode.duration_minutes is None


def test_the_combination_window_runs_from_the_first_start() -> None:
    """验证组合窗自首台机组启动起按配置长度计算。"""
    rules = ExtractionRules(combination_window_minutes=3)
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 34)],
        *run_frames(range(34, 61), ["K11", "K12"], complied_at=60),
    ]
    episode = only(extract_episodes(frames, rules=rules))
    assert episode.running_set == ("K11",)
    assert episode.outcome == OUTCOME_SET_CHANGED


@pytest.mark.parametrize(
    "stop_minute", [33, 50], ids=["inside-window", "after-window"]
)
def test_a_unit_stopping_ends_the_episode(stop_minute: int) -> None:
    """验证任一机组停机均判定为组合变更并结束当前事件。

    Args: stop_minute。
    """
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11", "K12"]) for minute in range(30, stop_minute)],
        *run_frames(range(stop_minute, 80), ["K11"], complied_at=70),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.started_at == at(30)
    assert episode.running_set == ("K11", "K12")
    assert episode.outcome == OUTCOME_SET_CHANGED


def test_compliance_wins_over_a_set_change_on_the_same_minute() -> None:
    """验证达标与组合变更同分钟发生时以达标结果收尾。"""
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 45)],
        frame(45, ["K11", "K12"], is_compliant=True),
        *run_frames(range(46, 60), ["K11", "K12"], complied_at=None),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.outcome == OUTCOME_USABLE
    assert episode.complied_at == at(45)
    assert episode.duration_minutes == 15
    assert episode.running_set == ("K11",)


@pytest.mark.parametrize("gap", [1, 3], ids=["one-minute", "at-the-limit"])
def test_a_short_gap_is_skipped_not_interpolated(gap: int) -> None:
    """验证不超过上限的短缺口直接跳过而不插值。

    Args: gap。
    """
    missing = set(range(35, 35 + gap))
    frames = [
        *cold_frames(),
        *[
            frame(minute, ["K11"], is_compliant=minute == 50)
            for minute in range(30, 61)
            if minute not in missing
        ],
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.outcome == OUTCOME_USABLE
    assert episode.complied_at == at(50)
    assert episode.duration_minutes == 20


def test_four_missing_minutes_discard_the_episode() -> None:
    """验证连续缺口超过三分钟的事件标注为数据缺口并丢弃。"""
    missing = {35, 36, 37, 38}
    frames = [
        *cold_frames(),
        *[
            frame(minute, ["K11"], is_compliant=minute == 50)
            for minute in range(30, 61)
            if minute not in missing
        ],
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.outcome == OUTCOME_DATA_GAP
    assert episode.started_at == at(30)
    assert episode.complied_at is None
    assert episode.duration_minutes is None


def test_invalid_frames_count_toward_the_gap_like_missing_ones() -> None:
    """验证无效帧与缺失帧同样计入连续缺口。"""
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 35)],
        *[frame(minute, ["K11"], is_valid=False) for minute in range(35, 39)],
        *run_frames(range(39, 61), ["K11"], complied_at=50),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.outcome == OUTCOME_DATA_GAP


def test_not_complying_within_the_cap_is_a_timeout() -> None:
    """验证超过达标上限仍未达标的事件标注为超时。"""
    frames = [
        *cold_frames(),
        *run_frames(range(30, 141), ["K11"], complied_at=None),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.outcome == OUTCOME_TIMEOUT
    assert episode.started_at == at(30)
    assert episode.complied_at is None
    assert episode.duration_minutes is None


def test_complying_exactly_at_the_cap_is_still_usable() -> None:
    """验证恰好在达标上限分钟达标的事件判定为可用。"""
    frames = [
        *cold_frames(),
        *run_frames(range(30, 141), ["K11"], complied_at=130),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.outcome == OUTCOME_USABLE
    assert episode.duration_minutes == 100


def test_compliance_needs_consecutive_frames_when_the_rule_asks_for_them() -> (
    None
):
    """验证配置连续达标帧数时达标时刻取连续段首帧。"""
    rules = ExtractionRules(compliance_frames=3)
    compliant = {40, 41, 45, 46, 47}
    frames = [
        *cold_frames(),
        *[
            frame(minute, ["K11"], is_compliant=minute in compliant)
            for minute in range(30, 61)
        ],
    ]
    episode = only(extract_episodes(frames, rules=rules))
    assert episode.outcome == OUTCOME_USABLE
    assert episode.complied_at == at(45)
    assert episode.duration_minutes == 15


def test_an_invalid_minute_breaks_the_compliance_run() -> None:
    """验证无效分钟中断连续达标计数。"""
    rules = ExtractionRules(compliance_frames=3)
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 40)],
        frame(40, ["K11"], is_compliant=True),
        frame(41, ["K11"], is_valid=False),
        *[
            frame(minute, ["K11"], is_compliant=True)
            for minute in range(42, 46)
        ],
        *run_frames(range(46, 61), ["K11"], complied_at=None),
    ]
    episode = only(extract_episodes(frames, rules=rules))
    assert episode.complied_at == at(42)
    assert episode.duration_minutes == 12


def test_the_zeroing_artifact_yields_no_phantom_stop_and_start() -> None:
    """验证清零异常帧不产生虚假停机与重启事件。"""
    frames = [
        *cold_frames(),
        *[frame(minute, ["K11"]) for minute in range(30, 40)],
        frame(40, is_valid=False),
        *run_frames(range(41, 61), ["K11"], complied_at=55),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.started_at == at(30)
    assert episode.running_set == ("K11",)
    assert episode.outcome == OUTCOME_USABLE
    assert episode.complied_at == at(55)


def test_the_running_set_is_sorted_ascending() -> None:
    """验证事件记录的运行机组组合按编号升序排列。"""
    frames = [
        *cold_frames(),
        *[frame(minute, ["K13"]) for minute in range(30, 32)],
        *[frame(minute, ["K13", "K11"]) for minute in range(32, 34)],
        *run_frames(range(34, 61), ["K13", "K11", "K12"], complied_at=50),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.running_set == ("K11", "K12", "K13")


def test_the_starting_frame_readings_ride_along() -> None:
    """验证事件携带起始帧各运行机组的原始读数。"""
    frames = [
        *cold_frames(),
        *run_frames(range(30, 61), ["K11", "K12"], complied_at=40),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.readings == {
        "K11": {"workshop_temp_avg": 26.5},
        "K12": {"workshop_temp_avg": 26.5},
    }


def test_compliance_on_the_starting_frame_gives_a_zero_duration() -> None:
    """验证开机首帧即达标时达标时长为零。"""
    frames = [
        *cold_frames(),
        *run_frames(range(30, 61), ["K11"], complied_at=30),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.complied_at == at(30)
    assert episode.duration_minutes == 0


def test_a_second_episode_needs_its_own_cold_period() -> None:
    """验证第二次冷启动事件需重新满足前置全停时长。"""
    frames = [
        *cold_frames(),
        *run_frames(range(30, 41), ["K11"], complied_at=35),
        *cold_frames(30, first=41),
        *run_frames(range(71, 101), ["K12"], complied_at=80),
    ]
    episodes = extract_episodes(frames, rules=DEFAULTS)
    assert [episode.started_at for episode in episodes] == [at(30), at(71)]
    assert [episode.running_set for episode in episodes] == [
        ("K11",),
        ("K12",),
    ]


def test_an_episode_still_open_at_the_end_of_the_frames_is_dropped() -> None:
    """验证帧序列末尾仍未闭合的事件不予输出。"""
    frames = [
        *cold_frames(),
        *run_frames(range(30, 41), ["K11"], complied_at=None),
    ]
    assert extract_episodes(frames, rules=DEFAULTS) == []


def test_frames_out_of_order_are_rejected() -> None:
    """验证非严格升序的帧序列被拒绝。"""
    frames = [frame(5), frame(3)]
    with pytest.raises(ValueError, match="严格升序"):
        extract_episodes(frames, rules=DEFAULTS)


def test_an_empty_frame_sequence_yields_no_episodes() -> None:
    """验证空帧序列返回空事件列表。"""
    assert extract_episodes([], rules=DEFAULTS) == []
