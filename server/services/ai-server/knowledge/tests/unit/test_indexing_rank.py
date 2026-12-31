"""验证检索打分排序过滤、向量字面量格式与关键词分词契约。"""

import uuid

from knowledge_server.apps.knowledge.services.indexing import Scored, ranked
from knowledge_server.apps.knowledge.services.indexing.keywords import (
    MAX_QUERY_TOKENS,
    query_tokens,
)
from knowledge_server.apps.knowledge.services.indexing.pgvector import literal


def _scored(score: float) -> Scored:
    """构造指定分数的检索得分对象。

    Args: score。
    """
    return Scored(chunk_id=uuid.uuid4(), score=score, why="")


def test_results_come_back_highest_first() -> None:
    """验证排序结果按分数从高到低排列。"""
    made = ranked([_scored(0.1), _scored(0.9), _scored(0.5)], 10)
    assert [one.score for one in made] == [0.9, 0.5, 0.1]


def test_zero_scores_never_come_back() -> None:
    """验证零分候选不会出现在排序结果中。"""
    made = ranked([_scored(0.0), _scored(0.4)], 10)
    assert [one.score for one in made] == [0.4]


def test_negative_scores_never_come_back() -> None:
    """验证负分候选不会出现在排序结果中。"""
    assert ranked([_scored(-0.2)], 10) == []


def test_the_limit_is_honoured() -> None:
    """验证排序结果严格遵守返回数量上限。"""
    made = ranked([_scored(0.9), _scored(0.8), _scored(0.7)], 2)
    assert len(made) == 2


def test_an_empty_batch_stays_empty() -> None:
    """验证空候选批次排序后仍为空列表。"""
    assert ranked([], 10) == []


def test_a_vector_literal_is_what_pgvector_parses() -> None:
    """验证向量字面量输出符合标准方括号分隔格式。"""
    made = literal([1.0, -0.5, 0.25])
    assert made.startswith("[")
    assert made.endswith("]")
    assert made.count(",") == 2


def test_keyword_tokenizer_splits_deduplicates_and_bounds_tokens() -> None:
    """验证关键词分词支持切分、去重并遵守数量上限。"""
    assert query_tokens("   ") == []
    assert query_tokens("2026年5月，综合能耗 / COP cop 1#机组") == [
        "2026年5月",
        "综合能耗",
        "cop",
        "1#机组",
    ]
    assert query_tokens("2026年5月综合能耗 电单耗") == [
        "2026年5月",
        "综合能耗",
        "电单耗",
    ]
    assert query_tokens("2026年7月通州厂区用水量 单耗") == [
        "2026年7月",
        "通州厂区用水量",
        "单耗",
    ]
    many = " ".join(f"词{index}" for index in range(20))
    assert len(query_tokens(many)) == MAX_QUERY_TOKENS
