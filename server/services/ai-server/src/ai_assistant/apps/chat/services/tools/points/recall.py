"""提供基于名称、编码与单位的候选点位相关性评分与排序能力。"""

import re
from dataclasses import dataclass

ABBREVIATIONS: dict[str, tuple[str, ...]] = {  # 测点编码缩写映射
    "TT": ("温度",),
    "TMT": ("温度",),
    "TE": ("温度",),
    "PT": ("压力",),
    "PE": ("压力",),
    "DP": ("压差", "差压"),
    "FT": ("流量",),
    "FE": ("流量",),
    "LT": ("液位", "料位"),
    "AT": ("分析", "浓度"),
    "SP": ("设定值", "设定"),
    "PV": ("测量值", "实测"),
    "MV": ("输出", "开度"),
    "RUN": ("运行", "启停"),
    "ST": ("状态",),
    "ALM": ("报警", "告警"),
    "FREQ": ("频率",),
    "HZ": ("频率",),
    "KW": ("功率",),
    "POW": ("功率",),
    "KWH": ("电量", "耗电"),
    "COOL": ("冷", "制冷"),
    "HOT": ("热", "供热"),
    "IN": ("进口", "入口"),
    "OUT": ("出口",),
    "FILTER": ("过滤器",),
    "PUMP": ("泵",),
    "FAN": ("风机",),
    "VALVE": ("阀",),
}

UNIT_MEANINGS: dict[str, tuple[str, ...]] = {  # 单位语义映射
    "℃": ("温度",),
    "°C": ("温度",),
    "K": ("温度",),
    "kPa": ("压力", "压差", "差压"),
    "MPa": ("压力",),
    "Pa": ("压力", "压差", "差压"),
    "bar": ("压力",),
    "m3/h": ("流量",),
    "t/h": ("流量",),
    "L/min": ("流量",),
    "m": ("液位", "料位"),
    "%": ("开度", "浓度", "液位"),
    "Hz": ("频率",),
    "kW": ("功率",),
    "kWh": ("电量", "耗电"),
    "A": ("电流",),
    "V": ("电压",),
}

_SPLIT = re.compile(r"[^A-Za-z0-9]+")  # 编码分隔符正则
_MIN_TOKEN = 2  # 子串匹配最小词长


@dataclass(frozen=True)
class PointCandidate:
    """待评分的候选点位信息。"""

    node_key: str
    code: str
    name: str
    unit: str | None
    data_type: str


@dataclass(frozen=True)
class ScoredPoint:
    """带相关性得分与命中原因的候选点位。"""

    point: PointCandidate
    score: float
    why: str


def expand_code(code: str) -> tuple[str, ...]:
    """将测点编码拆段并展开为中文语义词。Args: code。"""
    found: list[str] = []
    for part in _SPLIT.split(code.upper()):
        if not part:
            continue
        found.extend(ABBREVIATIONS.get(part, (part,)))
    return tuple(found)


def unit_meanings(unit: str | None) -> tuple[str, ...]:
    """返回单位对应的测量语义词。Args: unit。"""
    if unit is None:
        return ()
    return UNIT_MEANINGS.get(unit.strip(), ())


def score_point(
    point: PointCandidate,
    *,
    keyword: str,
    expect_unit: str | None = None,
    expect_type: str | None = None,
) -> ScoredPoint:
    """计算单个候选点位的相关性得分与命中说明。

    Args: point, keyword, expect_unit, expect_type。
    """
    marks: list[tuple[float, str]] = []
    marks.extend(_name_marks(point, keyword))
    marks.extend(_code_marks(point, keyword))
    marks.extend(_unit_marks(point, keyword, expect_unit))
    if expect_type is not None and point.data_type == expect_type:
        marks.append((0.5, f"类型是 {expect_type}"))
    total = sum(weight for weight, _ in marks)
    why = "；".join(note for _, note in marks) or "没有明显对得上的地方"
    return ScoredPoint(point=point, score=round(total, 3), why=why)


def rank(
    points: list[PointCandidate],
    *,
    keyword: str,
    limit: int = 20,
    expect_unit: str | None = None,
    expect_type: str | None = None,
) -> list[ScoredPoint]:
    """对候选点位排序并返回得分大于零的前若干项。

    Args: points, keyword, limit, expect_unit, expect_type。
    """
    scored = [
        score_point(
            point,
            keyword=keyword,
            expect_unit=expect_unit,
            expect_type=expect_type,
        )
        for point in points
    ]
    hits = [one for one in scored if one.score > 0]
    hits.sort(key=lambda one: (-one.score, one.point.node_key))
    return hits[:limit]


def _name_marks(point: PointCandidate, keyword: str) -> list[tuple[float, str]]:
    """计算点位名称对关键词的匹配得分项。Args: point, keyword。"""
    name = point.name
    if not name or not keyword:
        return []
    if keyword == name:
        return [(5.0, "名字完全一样")]
    if keyword in name:
        return [(3.0, "名字里含这个词")]
    shared = _shared_terms(keyword, name)
    if shared:
        return [(1.5 * len(shared), f"名字里有 {'、'.join(shared)}")]
    return []


def _code_marks(point: PointCandidate, keyword: str) -> list[tuple[float, str]]:
    """计算点位编码对关键词的匹配得分项。Args: point, keyword。"""
    terms = [term for term in expand_code(point.code) if term in keyword]
    if not terms:
        return []
    return [(1.0 * len(terms), f"编码解读出 {'、'.join(sorted(set(terms)))}")]


def _unit_marks(
    point: PointCandidate, keyword: str, expect_unit: str | None
) -> list[tuple[float, str]]:
    """计算点位单位的匹配得分项。Args: point, keyword, expect_unit。"""
    found: list[tuple[float, str]] = []
    if expect_unit is not None and point.unit == expect_unit:
        found.append((1.0, f"单位是 {expect_unit}"))
    meanings = [one for one in unit_meanings(point.unit) if one in keyword]
    if meanings:
        found.append((1.0, f"单位对得上{meanings[0]}"))
    return found


def _shared_terms(keyword: str, name: str) -> list[str]:
    """提取关键词与点位名称共有的词片段。Args: keyword, name。"""
    windows = {
        keyword[index : index + _MIN_TOKEN]
        for index in range(len(keyword) - _MIN_TOKEN + 1)
    }
    return sorted(one for one in windows if one in name)
