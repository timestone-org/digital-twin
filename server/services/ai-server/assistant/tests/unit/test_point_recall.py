"""验证点位召回打分、缩写展开、单位含义解析与候选排序契约。"""

from ai_assistant.apps.chat.services.tools.points.recall import (
    PointCandidate,
    expand_code,
    rank,
    score_point,
    unit_meanings,
)


def point(
    code: str, name: str, unit: str | None = None, data_type: str = "float"
) -> PointCandidate:
    """构造用于召回打分测试的点位候选对象。

    Args: code, name, unit, data_type。
    """
    return PointCandidate(
        node_key=f"src:{code}",
        code=code,
        name=name,
        unit=unit,
        data_type=data_type,
    )


def test_a_known_abbreviation_expands_to_chinese() -> None:
    """验证已知工业编码缩写可展开为对应中文语义。"""
    assert "温度" in expand_code("K1_TMT_HOT_T_PI")


def test_an_unknown_segment_survives_expansion() -> None:
    """验证未收录的编码片段在展开后仍被保留。"""
    assert "K1" in expand_code("K1_TMT_HOT_T_PI")


def test_expansion_is_case_insensitive() -> None:
    """验证编码缩写展开不区分大小写。"""
    assert expand_code("k1_tmt") == expand_code("K1_TMT")


def test_a_known_unit_says_what_it_measures() -> None:
    """验证常见单位可解析为对应的物理量含义。"""
    assert unit_meanings("℃") == ("温度",)


def test_an_unknown_unit_says_nothing() -> None:
    """验证未知单位或空单位返回空含义元组。"""
    assert unit_meanings("枚") == ()
    assert unit_meanings(None) == ()


def test_an_exact_name_outranks_a_partial_one() -> None:
    """验证名称精确匹配的得分高于部分包含匹配。"""
    exact = score_point(point("A", "出口温度"), keyword="出口温度")
    partial = score_point(point("B", "1号机组出口温度"), keyword="出口温度")
    assert exact.score > partial.score


def test_a_name_hit_outranks_a_code_hit() -> None:
    """验证名称命中的得分高于仅编码展开命中。"""
    by_name = score_point(point("XYZ", "出口温度"), keyword="出口温度")
    by_code = score_point(point("K1_TMT_OUT", "K1TMTOUT"), keyword="出口温度")
    assert by_name.score > by_code.score


def test_a_matching_unit_adds_confidence() -> None:
    """验证携带匹配单位的点位比无单位点位得分更高。"""
    with_unit = score_point(point("A", "出口温度", "℃"), keyword="出口温度")
    without = score_point(point("A", "出口温度"), keyword="出口温度")
    assert with_unit.score > without.score


def test_an_expected_unit_is_counted() -> None:
    """验证预期单位命中时反映在打分依据中。"""
    got = score_point(
        point("A", "某个读数", "kPa"), keyword="某个读数", expect_unit="kPa"
    )
    assert "kPa" in got.why


def test_an_expected_type_is_counted() -> None:
    """验证预期数据类型命中时反映在打分依据中。"""
    got = score_point(
        point("A", "运行状态", data_type="bool"),
        keyword="运行状态",
        expect_type="bool",
    )
    assert "bool" in got.why


def test_the_reason_is_never_blank() -> None:
    """验证未命中点位的打分依据依然非空。"""
    got = score_point(point("A", "毫不相干"), keyword="出口温度")
    assert got.why


def test_ranking_drops_everything_that_matched_nothing() -> None:
    """验证排序结果剔除所有零分未命中候选。"""
    found = rank(
        [point("A", "毫不相干"), point("B", "出口温度")], keyword="出口温度"
    )
    assert [one.point.name for one in found] == ["出口温度"]


def test_ranking_returns_nothing_when_nothing_matched() -> None:
    """验证全部候选均不相关时返回空列表。"""
    assert rank([point("A", "毫不相干")], keyword="出口温度") == []


def test_ranking_honours_the_limit() -> None:
    """验证排序返回条数受 limit 参数限制。"""
    many = [point(f"C{index}", f"出口温度{index}") for index in range(30)]
    assert len(rank(many, keyword="出口温度", limit=5)) == 5


def test_ranking_is_stable_when_scores_tie() -> None:
    """验证得分相同时排序结果保持确定且稳定。"""
    same = [point("B", "出口温度"), point("A", "出口温度")]
    assert [one.point.code for one in rank(same, keyword="出口温度")] == [
        "A",
        "B",
    ]


def test_the_address_is_never_looked_at() -> None:
    """验证召回候选模型不包含设备地址字段。"""
    assert "address" not in PointCandidate.__dataclass_fields__


def test_a_code_only_hit_still_surfaces() -> None:
    """验证仅通过编码语义展开命中的点位仍会被召回并说明依据。"""
    found = rank([point("K1_TMT_HOT_T_PI", "K1TMTHOTTPI")], keyword="温度")
    assert len(found) == 1
    assert "编码解读出" in found[0].why
