"""验证小上下文窗口下工具输出预算与单条摘要长度裁剪契约。"""

from knowledge_server.apps.chat.services import budget

CEILING = 20_000  # 默认工具输出字符上限


def test_an_unknown_window_changes_nothing() -> None:
    """验证未知窗口大小时保持默认字符上限。"""
    assert budget.result_chars(0, CEILING) == CEILING


def test_the_measured_endpoint_fits_after_the_squeeze() -> None:
    """验证收紧后的输出预算与预留开销仍能容纳于小窗口内。"""
    made = budget.result_chars(6656, CEILING)

    assert made < CEILING
    assert made / budget.CHARS_PER_TOKEN + budget.RESERVED_TOKENS <= 6656


def test_a_big_window_never_goes_above_the_old_ceiling() -> None:
    """验证大窗口下预算不会超过原有上限。"""
    assert budget.result_chars(200_000, CEILING) == CEILING


def test_a_tiny_window_still_leaves_something_worth_reading() -> None:
    """验证极小窗口下仍保留最小可读字符预算。"""
    assert budget.result_chars(1000, CEILING) == budget.MIN_RESULT_CHARS


def test_the_per_hit_share_follows_how_many_were_asked_for() -> None:
    """验证单条摘要上限随请求条数反比缩放且不越界。"""
    few = budget.snippet_chars(4000, 2, 1200)
    many = budget.snippet_chars(4000, 8, 1200)

    assert few > many
    assert few <= 1200


def test_the_per_hit_share_never_exceeds_the_old_ceiling() -> None:
    """验证大预算下单条摘要不会超过既有上限。"""
    assert budget.snippet_chars(100_000, 1, 1200) == 1200


def test_no_budget_means_the_old_ceiling() -> None:
    """验证未设预算时返回单条摘要既有上限。"""
    assert budget.snippet_chars(0, 6, 1200) == 1200
