"""验证文档切块策略的窗口约束、切分边界与序号连续性契约。"""

import pytest

from knowledge_server.apps.knowledge.services.chunking import (
    CHUNKERS,
    DEFAULT_CHUNKER,
    Chunk,
    ChunkLimits,
    UnknownChunker,
    chunker_for,
    chunker_names,
    estimated,
    limits_for,
    oversized,
)
from knowledge_server.apps.knowledge.services.chunking.rows import RowChunker
from knowledge_server.apps.knowledge.services.chunking.structural import (
    StructuralChunker,
)
from knowledge_server.apps.knowledge.services.chunking.window import (
    FixedWindowChunker,
)
from knowledge_server.apps.knowledge.services.parsing import (
    Block,
    Locator,
    ParsedDocument,
)

LIMITS = limits_for(512, 80, 120)  # 默认嵌入窗口切块上限
# 边界测试小窗口
TINY = ChunkLimits(max_tokens=40, min_tokens=10, overlap_chars=8)


def _document(*blocks: Block) -> ParsedDocument:
    """由给定内容块构造解析文档。

    Args: *blocks。
    """
    return ParsedDocument(title="t", blocks=blocks)


def _paragraph(text: str, *path: str) -> Block:
    """构造带标题路径的段落块。

    Args: text, *path。
    """
    return Block(kind="paragraph", text=text, locator=Locator(path=path))


def _sentences(count: int) -> str:
    """生成指定句数的测试中文文本。

    Args: count。
    """
    return "".join(
        f"这是第{one}句话，说的是冷却水的事。" for one in range(count)
    )


def test_structural_folds_a_section_into_one_chunk() -> None:
    """验证结构切分会将同节内容合并为一个块。"""
    made = StructuralChunker().split(
        _document(
            _paragraph("甲", "一章", "1.1"),
            _paragraph("乙", "一章", "1.1"),
        ),
        LIMITS,
    )
    assert len(made) == 1
    assert "甲" in made[0].text
    assert "乙" in made[0].text


def test_the_heading_path_is_folded_into_the_text() -> None:
    """验证标题路径会写入块正文与元信息。"""
    made = StructuralChunker().split(
        _document(_paragraph("出口温度不得高于 65 ℃", "1 号机", "冷却水")),
        LIMITS,
    )
    assert made[0].text.startswith("1 号机 > 冷却水")
    assert made[0].heading_path == "1 号机 > 冷却水"


def test_every_chunk_fits_the_embedding_window() -> None:
    """验证结构切分产出的每个块不超过嵌入窗口上限。"""
    made = StructuralChunker().split(
        _document(
            _paragraph(_sentences(200), "一章", "1.1"),
            _paragraph(_sentences(200), "一章", "1.2"),
        ),
        LIMITS,
    )
    assert len(made) > 1
    assert all(estimated(one.text) <= LIMITS.max_tokens for one in made)


def test_an_oversized_block_is_cut_at_a_sentence_end() -> None:
    """验证超长单块会在句子边界处切开。"""
    made = StructuralChunker().split(
        _document(_paragraph(_sentences(40), "一章")), TINY
    )
    assert len(made) > 1
    assert all(one.text.rstrip().endswith("。") for one in made[:-1])


def test_two_tiny_sections_are_folded_instead_of_split_apart() -> None:
    """验证相邻短小节会合并为同一块。"""
    made = StructuralChunker().split(
        _document(
            _paragraph("甲", "报告", "一"), _paragraph("乙", "报告", "二")
        ),
        LIMITS,
    )
    assert len(made) == 1
    assert "甲" in made[0].text
    assert "乙" in made[0].text


def test_a_folded_chunk_is_labelled_with_the_common_ancestor() -> None:
    """验证合并跨节块时标题路径取公共祖先。"""
    made = StructuralChunker().split(
        _document(
            _paragraph("甲", "报告", "一"), _paragraph("乙", "报告", "二")
        ),
        LIMITS,
    )
    assert made[0].heading_path == "报告"
    assert made[0].locator.path == ("报告",)


def test_a_new_section_cuts_once_the_minimum_is_met() -> None:
    """验证达到最小长度后新章节会开启新块。"""
    made = StructuralChunker().split(
        _document(
            _paragraph(_sentences(12), "一章"),
            _paragraph(_sentences(12), "二章"),
        ),
        LIMITS,
    )
    assert len(made) == 2
    assert made[0].heading_path == "一章"
    assert made[1].heading_path == "二章"


def test_a_heading_block_starts_a_new_chunk_once_the_minimum_is_met() -> None:
    """验证达到最小长度后标题块会开启新块。"""
    made = StructuralChunker().split(
        _document(
            _paragraph(_sentences(12), "一章"),
            Block(kind="heading", text="二章", level=1),
        ),
        LIMITS,
    )
    assert len(made) == 2


def test_neighbouring_chunks_really_overlap() -> None:
    """验证相邻切块之间存在文本重叠。"""
    made = StructuralChunker().split(
        _document(_paragraph(_sentences(40), "一章")), TINY
    )
    assert len(made) > 1
    tail = made[0].text[-TINY.overlap_chars :]
    assert any(one and one in made[1].text for one in (tail[-6:],))


def test_the_overlap_never_crosses_a_section() -> None:
    """验证切块重叠不会跨越章节边界。"""
    made = StructuralChunker().split(
        _document(
            _paragraph(_sentences(12), "一章"),
            _paragraph("乙乙乙", "二章"),
        ),
        LIMITS,
    )
    assert len(made) == 2
    assert "冷却水" not in made[1].text


def test_ordinals_are_dense_and_start_at_zero() -> None:
    """验证切块序号从零开始连续递增。"""
    made = StructuralChunker().split(
        _document(
            _paragraph(_sentences(12), "一"),
            _paragraph(_sentences(12), "二"),
            _paragraph(_sentences(12), "三"),
        ),
        LIMITS,
    )
    assert [one.ordinal for one in made] == [0, 1, 2]


def test_an_empty_document_yields_nothing() -> None:
    """验证空文档在所有切分器下均返回空元组。"""
    assert StructuralChunker().split(_document(), LIMITS) == ()
    assert FixedWindowChunker().split(_document(), LIMITS) == ()
    assert RowChunker().split(_document(), LIMITS) == ()


def test_window_cuts_by_length_with_overlap() -> None:
    """验证定长切分器按窗口上限切出多块。"""
    made = FixedWindowChunker().split(_document(_paragraph("字" * 250)), TINY)
    assert len(made) >= 3
    assert all(estimated(one.text) <= TINY.max_tokens for one in made)


def test_window_never_spins_when_overlap_swallows_the_window() -> None:
    """验证重叠不小于窗口时定长切分仍能正常终止。"""
    made = FixedWindowChunker().split(
        _document(_paragraph("字" * 20)),
        ChunkLimits(max_tokens=5, min_tokens=0, overlap_chars=99),
    )
    assert 0 < len(made) <= 20


def test_rows_keeps_one_block_per_chunk() -> None:
    """验证按行切分器为每条表格行单独成块。"""
    made = RowChunker().split(
        _document(
            Block(kind="table_row", text="甲=1", locator=Locator(row=1)),
            Block(kind="table_row", text="乙=2", locator=Locator(row=2)),
        ),
        LIMITS,
    )
    assert len(made) == 2
    assert made[1].locator.row == 2


def test_rows_cuts_a_row_that_is_wider_than_the_window() -> None:
    """验证超长表格行会被切分至窗口上限以内。"""
    made = RowChunker().split(
        _document(Block(kind="table_row", text=_sentences(40))), TINY
    )
    assert len(made) > 1
    assert all(estimated(one.text) <= TINY.max_tokens for one in made)


def test_rows_drops_blank_blocks() -> None:
    """验证按行切分器会丢弃空白块。"""
    made = RowChunker().split(
        _document(_paragraph("甲"), _paragraph("   "), _paragraph("乙")), LIMITS
    )
    assert [one.ordinal for one in made] == [0, 1]


def test_the_limits_come_from_the_embedding_window() -> None:
    """验证切块上限由嵌入窗口大小换算得出。"""
    assert limits_for(512, 80, 120).max_tokens == 460
    assert limits_for(8_192, 80, 120).max_tokens == 7_372


def test_a_minimum_larger_than_the_ceiling_is_clamped() -> None:
    """验证最小长度与重叠量不会超过上限。"""
    made = limits_for(100, 9_999, 9_999)
    assert made.min_tokens <= made.max_tokens
    assert made.overlap_chars <= made.max_tokens


def test_the_default_chunker_is_structural() -> None:
    """验证空名称时默认选用结构切分器。"""
    assert chunker_for("").name == DEFAULT_CHUNKER
    assert DEFAULT_CHUNKER == "structural"


def test_an_unknown_chunker_raises_instead_of_falling_back() -> None:
    """验证未知切分器名称会抛出异常。"""
    with pytest.raises(UnknownChunker, match="没有叫 乱写的"):
        chunker_for("乱写的")


def test_registered_chunkers_have_distinct_names() -> None:
    """验证已注册切分器名称唯一且数量一致。"""
    names = chunker_names()
    assert len(names) == len(set(names))
    assert len(names) == len(CHUNKERS)


@pytest.mark.parametrize(
    ("text", "low", "high"),
    [("温度", 2, 2), ("temperature", 2, 4), ("", 0, 0)],
)
def test_token_estimate_counts_chinese_and_latin_apart(
    text: str, low: int, high: int
) -> None:
    """验证词元估算在中英文与空串下均落在预期区间。

    Args: text, low, high。
    """
    assert low <= estimated(text) <= high


def test_the_oversized_guard_catches_what_will_not_fit() -> None:
    """验证超限检查会返回超出窗口的块。"""
    fits = Chunk(ordinal=0, text="甲", token_count=TINY.max_tokens)
    over = Chunk(ordinal=1, text="乙", token_count=TINY.max_tokens + 1)
    assert oversized((fits, over), TINY) == (over,)


def test_the_structural_lane_never_trips_the_guard() -> None:
    """验证结构切分结果能通过超限检查。"""
    made = StructuralChunker().split(
        _document(
            _paragraph(_sentences(300), "一章", "1.1"),
            _paragraph("短", "一章", "1.2"),
            _paragraph(_sentences(300), "二章"),
        ),
        LIMITS,
    )
    assert len(made) > 2
    assert oversized(made, LIMITS) == ()


def test_the_heading_is_not_echoed_twice_in_the_body() -> None:
    """验证与路径末尾重复的首个标题不会重复写入正文。"""
    made = StructuralChunker().split(
        _document(
            Block(
                kind="heading",
                text="二、运行参数",
                level=1,
                locator=Locator(page=2, path=("二、运行参数",)),
            ),
            Block(
                kind="paragraph",
                text=_sentences(12),
                locator=Locator(page=2, path=("二、运行参数",)),
            ),
        ),
        LIMITS,
    )
    assert len(made) == 1
    assert made[0].text.count("二、运行参数") == 1
    assert made[0].heading_path == "二、运行参数"


def test_a_heading_that_is_not_the_path_tail_stays_in_the_body() -> None:
    """验证非路径末尾的小节标题会保留在正文中。"""
    made = StructuralChunker().split(
        _document(
            _paragraph("甲甲甲", "报告", "一"),
            Block(
                kind="heading",
                text="二",
                level=2,
                locator=Locator(path=("报告", "二")),
            ),
            _paragraph("乙乙乙", "报告", "二"),
        ),
        LIMITS,
    )
    assert len(made) == 1
    assert made[0].heading_path == "报告"
    assert "二" in made[0].text


@pytest.mark.parametrize("width", [4, 8, 17])
@pytest.mark.parametrize("path", [(), ("一章", "1.1 运行参数")])
def test_many_short_lines_still_fit_the_window(
    width: int, path: tuple[str, ...]
) -> None:
    """验证大量短行合并后仍满足窗口上限。

    Args: width, path。
    """
    lines = tuple(_paragraph("中" * width, *path) for _ in range(300))
    made = StructuralChunker().split(_document(*lines), LIMITS)
    assert oversized(made, LIMITS) == ()


def test_a_block_cut_to_the_budget_still_fits_with_its_separators() -> None:
    """验证按预算切开的块包含分隔符后仍不超过窗口上限。"""
    made = StructuralChunker().split(
        _document(
            _paragraph("中" * 2000, "一章"),
            _paragraph("中" * 2000, "一章"),
        ),
        LIMITS,
    )
    assert oversized(made, LIMITS) == ()
