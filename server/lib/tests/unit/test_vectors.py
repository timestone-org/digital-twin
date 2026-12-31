"""验证向量编解码与余弦相似度计算的契约（ADR-0030 决策二）。"""

import pytest

from lib import vectors


def test_a_vector_survives_a_round_trip() -> None:
    """验证向量经编码再解码后与原值一致。"""
    made = [0.5, -0.25, 0.125]
    assert vectors.decode(vectors.encode(made)) == pytest.approx(made)


def test_encoding_is_four_bytes_per_number() -> None:
    """验证向量编码中每个元素占四个字节。"""
    assert len(vectors.encode([1.0, 2.0, 3.0])) == 12


def test_a_truncated_vector_is_refused_instead_of_padded() -> None:
    """验证字节长度不完整的向量解码会抛出损坏异常。"""
    with pytest.raises(vectors.VectorCorrupt):
        vectors.decode(b"\x00\x01\x02")


def test_the_same_direction_scores_one() -> None:
    """验证同方向向量的余弦相似度为一。"""
    assert vectors.cosine([1.0, 0.0], [2.0, 0.0]) == pytest.approx(1.0)


def test_orthogonal_directions_score_zero() -> None:
    """验证正交向量的余弦相似度为零。"""
    assert vectors.cosine([1.0, 0.0], [0.0, 1.0]) == pytest.approx(0.0)


def test_a_zero_vector_scores_zero_instead_of_dividing_by_zero() -> None:
    """验证包含零向量时余弦相似度返回零而不抛异常。"""
    assert vectors.cosine([0.0, 0.0], [1.0, 1.0]) == 0.0


def test_a_dimension_mismatch_scores_zero_instead_of_raising() -> None:
    """验证维度不一致的向量余弦相似度返回零而不抛异常。"""
    assert vectors.cosine([1.0, 0.0], [1.0, 0.0, 0.0]) == 0.0
