"""验证多路检索结果的倒数名次融合行为。"""

import uuid

from knowledge_server.apps.knowledge.services.retrieval import RRF_K, fused

A = uuid.UUID("00000000-0000-7000-8000-00000000000a")  # 示例分块标识 A
B = uuid.UUID("00000000-0000-7000-8000-00000000000b")  # 示例分块标识 B
C = uuid.UUID("00000000-0000-7000-8000-00000000000c")  # 示例分块标识 C


def test_a_chunk_hit_by_both_lanes_wins() -> None:
    """验证同时命中多路检索的分块排在最前。"""
    made = fused(
        {
            "vector": [(A, "余弦 0.7"), (B, "余弦 0.9")],
            "keyword": [(B, "字面 0.3"), (C, "字面 0.2")],
        }
    )
    assert made[0].chunk_id == B


def test_the_reasons_from_both_lanes_are_kept() -> None:
    """验证融合结果会保留来自各检索路的命中原因。"""
    made = fused({"vector": [(A, "余弦 0.7")], "keyword": [(A, "字面 0.3")]})
    assert set(made[0].reasons) == {"余弦 0.7", "字面 0.3"}


def test_scores_never_enter_the_fusion() -> None:
    """验证融合顺序仅取决于名次而不受原始分数数值影响。"""
    low = fused({"vector": [(A, "0.01")], "keyword": [(B, "0.02")]})
    high = fused({"vector": [(A, "9.99")], "keyword": [(B, "9.98")]})
    assert [one.chunk_id for one in low] == [one.chunk_id for one in high]


def test_the_first_place_of_one_lane_beats_the_second_of_another() -> None:
    """验证单路内排名靠前的分块得分高于靠后的分块。"""
    made = fused({"vector": [(A, ""), (B, "")]})
    assert made[0].chunk_id == A
    assert made[0].score > made[1].score


def test_the_smoothing_constant_keeps_ranks_close() -> None:
    """验证融合得分遵循平滑常数与名次的倒数关系。"""
    made = fused({"vector": [(A, ""), (B, "")]})
    assert made[0].score == 1.0 / (RRF_K + 1)
    assert made[1].score == 1.0 / (RRF_K + 2)


def test_nothing_in_nothing_out() -> None:
    """验证空输入返回空融合结果。"""
    assert fused({}) == []
    assert fused({"vector": []}) == []
