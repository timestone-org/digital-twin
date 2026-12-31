"""全停时长 `idle_minutes` 判定规则单元测试（docs/AC_MODEL_DESIGN.md §2.5）。"""

from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    extract_episodes,
)
from unit.test_ac_startup_rules import (
    DEFAULTS,
    WARM,
    at,
    cold_frames,
    frame,
    only,
    run_frames,
)


def test_idle_minutes_is_the_observed_all_off_count() -> None:
    """验证全停时长等于开机前实际观测到的全停分钟数。"""
    frames = [
        *cold_frames(45),
        *run_frames(range(45, 56), ["K11"], complied_at=50),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.idle_minutes == 45


def test_idle_minutes_is_capped_at_the_lookback() -> None:
    """验证全停时长截断在回看上限内。"""
    rules = ExtractionRules(idle_lookback_minutes=40)
    frames = [
        *cold_frames(60),
        *run_frames(range(60, 71), ["K11"], complied_at=65),
    ]
    episode = only(extract_episodes(frames, rules=rules))
    assert episode.idle_minutes == 40


def test_idle_minutes_restarts_after_an_invalid_minute() -> None:
    """验证无效分钟会重置全停时长计数（§3 约定 2）。"""
    frames = [
        *cold_frames(10),
        frame(10, is_valid=False),
        *cold_frames(30, first=11),
        *run_frames(range(41, 52), ["K11"], complied_at=45),
    ]
    episode = only(extract_episodes(frames, rules=DEFAULTS))
    assert episode.idle_minutes == 30


def test_a_warm_start_records_the_short_idle_it_saw() -> None:
    """验证不要求冷启动时按实际观测记录较短的全停时长。"""
    frames = [
        *run_frames(range(3), ["K11"], complied_at=None),
        *cold_frames(5, first=3),
        *run_frames(range(8, 30), ["K12"], complied_at=20),
    ]
    episodes = extract_episodes(frames, rules=WARM)
    assert episodes[-1].started_at == at(8)
    assert episodes[-1].idle_minutes == 5
