"""验证引用角标发号、解析、历史文本隔离与引用账本契约。"""

import uuid
from dataclasses import replace

import pytest

from knowledge_server.apps.chat.services import citations
from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.markers import (
    MAX_CIRCLED,
    historical_text,
    marker_of,
    numbers_in,
)
from knowledge_server.apps.knowledge.schemas import HitOut, LocatorOut


def _hit(chunk: uuid.UUID, page: int = 2, title: str = "现场手册") -> HitOut:
    """构造测试用检索命中记录。

    Args: chunk, page, title。
    """
    return HitOut(
        chunk_id=chunk,
        document_id=uuid.UUID(int=7),
        document_title=title,
        text="出口温度不得高于 65 ℃",
        heading_path="二、运行参数",
        locator=LocatorOut(page=page, label=f"第 {page} 页 · 二、运行参数"),
        score=0.9,
        why="向量近邻 0.9",
    )


@pytest.mark.parametrize(
    ("number", "want"),
    [(1, "①"), (20, "⑳"), (21, "㉑"), (35, "㉟"), (36, "㊱"), (50, "㊿")],
)
def test_every_number_up_to_fifty_has_a_circled_character(
    number: int, want: str
) -> None:
    """验证一至五十之间的编号均映射为对应圆圈角标字符。

    Args: number, want。
    """
    assert marker_of(number) == want


def test_beyond_fifty_falls_back_to_parentheses() -> None:
    """验证超出五十的编号转为括号数字角标。"""
    assert marker_of(MAX_CIRCLED + 1) == "(51)"


def test_markers_are_read_back_in_the_order_they_appear() -> None:
    """验证角标解析结果去重并保持首次出现顺序。"""
    assert numbers_in("甲③，乙①。丙③又一次，丁⑤。") == [3, 1, 5]


def test_the_parenthesised_form_is_also_read() -> None:
    """验证括号数字形式也会被识别为角标编号。"""
    assert numbers_in("温度上限见 (3)。") == [3]


def test_ordinary_brackets_in_the_body_are_not_mistaken_for_markers() -> None:
    """验证正文中的方括号下标不会被误判为角标。"""
    assert numbers_in("见 GB/T 4728 与数组 a[3]，共 12 项。") == []


def test_the_same_chunk_hit_twice_keeps_one_marker() -> None:
    """验证重复命中的同一片段复用同一角标。"""
    ledger = Ledger()
    one = uuid.UUID(int=1)
    assert ledger.mark(_hit(one), "手册库", "正文") == "①"
    assert ledger.mark(_hit(one), "手册库", "正文") == "①"
    assert len(ledger.issued) == 1


def test_old_reply_and_summary_markers_do_not_address_the_current_ledger() -> (
    None
):
    """验证历史回复与摘要中的角标不会混淆当前账本编号。"""
    text = "阀门上限①；第二组(2)；函数 f(2) 与 f(3)；④普通分点"
    projected = historical_text(text, {1: "first-chunk", 2: "next-chunk"})
    assert projected == (
        "阀门上限（历史资料块 first-chunk）；第二组（历史资料块 next-chunk）；"
        "函数 f(2) 与 f(3)；（4）普通分点"
    )
    assert numbers_in(projected) == [2, 3]
    assert historical_text("历史摘要①与 f(3)", {}) == "历史摘要（1）与 f(3)"
    assert historical_text("记录尺寸(3)，来源③", {3: "chunk-id"}) == (
        "记录尺寸(3)，来源（历史资料块 chunk-id）"
    )


def test_markers_run_on_across_several_searches() -> None:
    """验证多次检索的角标编号连续递增。"""
    ledger = Ledger()
    marks = [
        ledger.mark(_hit(uuid.UUID(int=at)), "手册库", "正文")
        for at in range(1, 4)
    ]
    assert marks == ["①", "②", "③"]


def test_only_the_markers_the_answer_used_come_back() -> None:
    """验证仅解析回答正文实际引用的角标条目。"""
    ledger = Ledger()
    for at in range(1, 6):
        ledger.mark(_hit(uuid.UUID(int=at)), "手册库", "正文")
    found = ledger.resolve(numbers_in("上限 65 ℃③，另见④。"))
    assert [one.marker for one in found] == ["③", "④"]


def test_a_marker_that_was_never_issued_is_dropped() -> None:
    """验证未发放过的角标编号会被忽略。"""
    ledger = Ledger()
    ledger.mark(_hit(uuid.UUID(int=1)), "手册库", "正文")
    assert ledger.resolve(numbers_in("见⑨。")) == []


def test_an_answer_without_markers_yields_no_citations() -> None:
    """验证无角标的回答返回空引用列表。"""
    ledger = Ledger()
    ledger.mark(_hit(uuid.UUID(int=1)), "手册库", "正文")
    assert ledger.resolve(numbers_in("我不知道。")) == []


def test_a_citation_carries_what_the_panel_needs() -> None:
    """验证生成的引用条目包含展示所需的全部字段。"""
    ledger = Ledger()
    ledger.mark(_hit(uuid.UUID(int=1), page=4), "手册库", "正文片段")
    one = ledger.issued[0]
    assert one.base_name == "手册库"
    assert one.document_title == "现场手册"
    assert one.where == "第 4 页 · 二、运行参数"
    assert one.page == 4
    assert one.text == "正文片段"
    assert one.figures == ()


def test_a_character_from_no_run_is_not_a_marker() -> None:
    """验证非约定圈字符不会被误识别为角标。"""
    assert numbers_in("见Ⓐ与①。") == [1]


def test_a_carried_ledger_with_a_gap_is_only_taken_up_to_the_gap() -> None:
    """验证历史账本存在断号时仅保留连续前缀。"""
    made = citations.Ledger()
    first = citations.Cited(
        marker="①",
        chunk_id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        document_title="t",
        base_name="b",
        heading_path="",
        where="",
        page=None,
        page_end=None,
        text="甲",
    )
    made.seed([first, replace(first, marker="③")])
    assert [one.marker for one in made.issued] == ["①"]


def test_a_malformed_carried_ledger_is_dropped_whole() -> None:
    """验证格式非法的历史账本会被整体丢弃。"""
    assert citations.carried_of({"ledger": [{"marker": "①"}]}) == []
    assert citations.carried_of({"ledger": "x"}) == []
    assert citations.carried_of(None) == []
