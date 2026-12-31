"""验证节点与运行级报告预算降档策略及主体图优先保留契约。"""

from typing import Any

from platform_server.apps.modeling.operators.reporting import (
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    ReportBlock,
)
from platform_server.apps.modeling.services.preview import (
    REPORT_MAX_BYTES,
    RUN_REPORT_MAX_BYTES,
)
from platform_server.apps.modeling.services.report_budget import (
    OVERSIZE_NOTE,
    RUN_OVERSIZE_NOTE,
    RunReportBudget,
    fit_report,
    size_of,
)

# 单个块即超出节点预算上限的填充字节数。
HUGE = REPORT_MAX_BYTES + 8 * 1024
# 两个块叠加即超出节点预算上限的填充字节数。
HALF = REPORT_MAX_BYTES * 2 // 3
# 可与主体图并存于预算内的填充字节数。
QUARTER = REPORT_MAX_BYTES // 4


def block(
    title: str,
    *,
    zone: Any = "charts",
    tier: int = TIER_SCALAR,
    weight: int = 0,
    is_primary: bool = True,
) -> ReportBlock:
    """构造指定区位、档位和体积的测试报告块。

    Args: title, zone, tier, weight, is_primary。
    """
    payload: dict[str, Any] = {"is_primary": is_primary}
    if weight:
        payload["filler"] = "x" * weight
    return ReportBlock(
        kind="bins",
        zone=zone,
        port="",
        title=title,
        tier=tier,
        payload=payload,
    )


def gist() -> ReportBlock:
    """构造第一步区位的标量摘要报告块。"""
    return block("这一步做了什么", zone="step", tier=TIER_SCALAR)


def titles(report: dict[str, Any] | None) -> list[str]:
    """提取报告中保留下来的全部块标题列表。

    Args: report。
    """
    assert report is not None
    return [item["title"] for item in report["blocks"]]


def test_no_blocks_at_all_stays_null() -> None:
    """验证无报告块时预算裁剪返回空值。"""
    assert fit_report(()) is None


def test_a_report_within_budget_is_kept_verbatim() -> None:
    """验证未超预算的报告被完整保留且不记录丢弃说明。"""
    report = fit_report((gist(), block("分布", tier=TIER_LARGE)))
    assert report is not None
    assert titles(report) == ["这一步做了什么", "分布"]
    assert report["dropped"] == []
    assert report["note"] == ""
    assert size_of(report) <= REPORT_MAX_BYTES


def test_the_first_rung_drops_bulky_tables() -> None:
    """验证预算超限时优先丢弃明细表区的大体积块。"""
    report = fit_report(
        (gist(), block("逐列明细", zone="table", tier=TIER_LARGE, weight=HUGE))
    )
    assert titles(report) == ["这一步做了什么"]
    assert report is not None
    assert report["dropped"] == ["逐列明细"]
    assert report["note"] == ""


def test_the_second_rung_drops_auxiliary_charts() -> None:
    """验证预算超限时丢弃图区中的大体积辅图块。"""
    report = fit_report(
        (
            gist(),
            block("辅图", tier=TIER_LARGE, weight=HUGE, is_primary=False),
        )
    )
    assert titles(report) == ["这一步做了什么"]
    assert report is not None
    assert report["dropped"] == ["辅图"]


def test_the_main_chart_outlives_the_auxiliary_one() -> None:
    """验证主体图与辅图共同超预算时优先保留主体图。"""
    report = fit_report(
        (
            gist(),
            block("主体图", tier=TIER_LARGE, weight=HALF),
            block("辅图", tier=TIER_LARGE, weight=HALF, is_primary=False),
        )
    )
    assert titles(report) == ["这一步做了什么", "主体图"]
    assert report is not None
    assert report["dropped"] == ["辅图"]


def test_the_bulky_table_is_dropped_before_the_auxiliary_chart() -> None:
    """验证大体积明细表早于辅图被丢弃。"""
    report = fit_report(
        (
            gist(),
            block("主体图", tier=TIER_LARGE, weight=HALF),
            block("辅图", tier=TIER_LARGE, weight=HALF, is_primary=False),
            block("逐列明细", zone="table", tier=TIER_LARGE, weight=QUARTER),
        )
    )
    assert titles(report) == ["这一步做了什么", "主体图"]
    assert report is not None
    assert report["dropped"] == ["逐列明细", "辅图"]


def test_a_chart_without_a_primary_flag_counts_as_the_main_one() -> None:
    """验证未标注主次的图块默认视为主体图并优先保留。"""
    unmarked = ReportBlock(
        kind="bins",
        zone="charts",
        port="",
        title="没写主次",
        tier=TIER_LARGE,
        payload={"filler": "x" * HALF},
    )
    report = fit_report(
        (
            gist(),
            unmarked,
            block("辅图", tier=TIER_LARGE, weight=HALF, is_primary=False),
        )
    )
    assert titles(report) == ["这一步做了什么", "没写主次"]


def test_the_third_rung_drops_small_arrays_outside_the_first_zone() -> None:
    """验证预算继续超限时丢弃首区以外的小数组块。"""
    report = fit_report(
        (gist(), block("指标卡", zone="stats", tier=TIER_SMALL, weight=HUGE))
    )
    assert titles(report) == ["这一步做了什么"]
    assert report is not None
    assert report["dropped"] == ["指标卡"]
    assert report["note"] == ""


def test_the_last_rung_keeps_only_the_gist_and_says_so() -> None:
    """验证极限裁剪仅保留首区标量摘要并附带超限说明。"""
    report = fit_report((gist(), block("主体图", tier=TIER_LARGE, weight=HUGE)))
    assert titles(report) == ["这一步做了什么"]
    assert report is not None
    assert report["dropped"] == ["主体图"]
    assert report["note"] == OVERSIZE_NOTE


def test_even_the_gist_gives_way_when_it_alone_blows_the_budget() -> None:
    """验证首区摘要自身超预算时仍会丢弃并记录被丢弃标题。"""
    report = fit_report((block("巨块", zone="step", weight=HUGE * 2),))
    assert report is not None
    assert report["blocks"] == []
    assert report["dropped"] == ["巨块"]
    assert report["note"] == OVERSIZE_NOTE
    assert size_of(report) <= REPORT_MAX_BYTES


def test_every_rung_re_measures_before_giving_up_more() -> None:
    """验证每完成一档裁剪后会重新计量并在满足预算时停止。"""
    report = fit_report(
        (
            gist(),
            block("逐列明细", zone="table", tier=TIER_LARGE, weight=HUGE),
            block("指标卡", zone="stats", tier=TIER_SMALL),
        )
    )
    assert titles(report) == ["这一步做了什么", "指标卡"]


def test_the_run_budget_counts_actual_bytes() -> None:
    """验证运行级预算按实际字节数累计且小报告不会误触上限。"""
    budget = RunReportBudget()
    kept = [budget.take(fit_report((gist(),))) for _ in range(200)]
    assert all(item is not None and item["note"] == "" for item in kept)


def test_the_run_budget_swaps_the_overflow_for_a_stub() -> None:
    """验证运行级预算耗尽后溢出报告被替换为带说明的占位桩。"""
    budget = RunReportBudget()
    heavy = fit_report((gist(), block("主体图", weight=HALF)))
    rounds = RUN_REPORT_MAX_BYTES // HALF + 2
    taken = [budget.take(heavy) for _ in range(rounds)]
    stubs = [
        item for item in taken if item and item["note"] == RUN_OVERSIZE_NOTE
    ]
    assert stubs
    assert stubs[0]["blocks"] == []
    assert stubs[0]["dropped"] == ["这一步做了什么", "主体图"]


def test_the_run_budget_lets_a_missing_report_through() -> None:
    """验证运行级预算对空报告原样透传而不生成占位桩。"""
    assert RunReportBudget().take(None) is None
