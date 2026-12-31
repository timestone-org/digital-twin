"""验证重排方言注册表、请求体构造与响应解析契约。"""

import pytest

from llmcore.rerank import (
    DEFAULT_RERANK_DIALECT,
    DIALECT_DASHSCOPE,
    DIALECT_JINA,
    RERANK_DIALECTS,
    UnknownRerankDialect,
)
from llmcore.rerank.ports import RerankQuery, RerankShapeUnreadable
from llmcore.rerank.registry import dialect_of

_ASK = RerankQuery(  # 测试用重排查询
    model="rerank-1", query="轴承怎么判断要换", documents=("甲", "乙"), top_n=2
)


def test_the_default_dialect_is_registered() -> None:
    """验证默认重排方言已在注册表中登记。"""
    assert DEFAULT_RERANK_DIALECT in RERANK_DIALECTS


def test_an_empty_code_falls_back_to_the_default() -> None:
    """验证空方言编码会回退为默认方言。"""
    assert dialect_of("").code == DEFAULT_RERANK_DIALECT


def test_an_unknown_code_is_refused_by_name() -> None:
    """验证未知方言编码会抛出异常并包含编码名称。"""
    with pytest.raises(UnknownRerankDialect) as caught:
        dialect_of("cohere-v3")
    assert "cohere-v3" in str(caught.value)


def test_every_registered_dialect_has_a_distinct_path() -> None:
    """验证已注册的重排方言均使用互不相同的接口路径。"""
    paths = [dialect_of(one).path for one in RERANK_DIALECTS]
    assert len(set(paths)) == len(paths)


def test_the_jina_body_is_flat() -> None:
    """验证 Jina 方言生成的请求体为扁平结构。"""
    body = dialect_of(DIALECT_JINA).body_of(_ASK)
    assert body == {
        "model": "rerank-1",
        "query": "轴承怎么判断要换",
        "documents": ["甲", "乙"],
        "top_n": 2,
    }


def test_the_jina_dialect_reads_the_results_envelope() -> None:
    """验证 Jina 方言可解析带 results 外层的响应并按得分降序返回。"""
    made = dialect_of(DIALECT_JINA).scores_of(
        {
            "model": "rerank-1",
            "results": [
                {"index": 0, "relevance_score": 0.21},
                {"index": 1, "relevance_score": 0.87},
            ],
            "usage": {"total_tokens": 12},
        },
        2,
    )
    assert [(one.index, one.score) for one in made] == [(1, 0.87), (0, 0.21)]


def test_the_jina_dialect_also_reads_a_bare_array_with_score() -> None:
    """验证 Jina 方言可解析使用 score 字段的裸数组响应。"""
    made = dialect_of(DIALECT_JINA).scores_of(
        [{"index": 1, "score": 0.4}, {"index": 0, "score": 0.9}], 2
    )
    assert [one.index for one in made] == [0, 1]


def test_the_native_body_splits_input_and_parameters() -> None:
    """验证原生方言请求体将输入与参数拆分为独立字段。"""
    body = dialect_of(DIALECT_DASHSCOPE).body_of(_ASK)
    assert body == {
        "model": "rerank-1",
        "input": {"query": "轴承怎么判断要换", "documents": ["甲", "乙"]},
        "parameters": {"top_n": 2, "return_documents": False},
    }


def test_the_native_dialect_reads_through_the_output_envelope() -> None:
    """验证原生方言可解析包裹在 output 中的重排结果。"""
    made = dialect_of(DIALECT_DASHSCOPE).scores_of(
        {
            "output": {
                "results": [
                    {"index": 1, "relevance_score": 0.33},
                    {"index": 0, "relevance_score": 0.66},
                ]
            },
            "usage": {"total_tokens": 9},
            "request_id": "req-1",
        },
        2,
    )
    assert [(one.index, one.score) for one in made] == [(0, 0.66), (1, 0.33)]


@pytest.mark.parametrize(
    "body",
    [
        {"results": [{"index": 0, "relevance_score": 0.5}]},
        {"output": "不是对象"},
        "根本不是对象",
    ],
)
def test_the_wrong_dialect_refuses_instead_of_giving_an_empty_list(
    body: object,
) -> None:
    """验证响应结构不符合当前方言时抛出解析异常。

    Args: body。
    """
    with pytest.raises(RerankShapeUnreadable):
        dialect_of(DIALECT_DASHSCOPE).scores_of(body, 1)


@pytest.mark.parametrize(
    "rows",
    [
        [{"relevance_score": 0.5}],
        [{"index": 0}],
        [{"index": True, "relevance_score": 0.5}],
        [{"index": 0, "relevance_score": True}],
        ["不是对象"],
    ],
)
def test_a_row_that_is_missing_a_piece_is_refused(rows: object) -> None:
    """验证缺少必填字段或字段类型非法的条目会被拒绝。

    Args: rows。
    """
    with pytest.raises(RerankShapeUnreadable):
        dialect_of(DIALECT_JINA).scores_of({"results": rows}, 1)


def test_the_same_index_twice_is_refused() -> None:
    """验证响应中出现重复文档索引时抛出异常。"""
    with pytest.raises(RerankShapeUnreadable):
        dialect_of(DIALECT_JINA).scores_of(
            {
                "results": [
                    {"index": 0, "relevance_score": 0.5},
                    {"index": 0, "relevance_score": 0.4},
                ]
            },
            2,
        )


def test_an_out_of_range_index_is_caught_here_not_by_the_caller() -> None:
    """验证越界的文档索引在方言解析阶段被拒绝。"""
    with pytest.raises(RerankShapeUnreadable) as caught:
        dialect_of(DIALECT_JINA).scores_of(
            {"results": [{"index": 7, "relevance_score": 0.5}]}, 2
        )
    assert "7" in str(caught.value)
