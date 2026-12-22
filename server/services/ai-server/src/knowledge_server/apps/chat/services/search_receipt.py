"""点位搜索回执的结构化压缩，给后续选择与实时卡片工具留预算。"""

import json
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

SEARCH_RECEIPTS_MAX_CHARS = 700  # 标准上下文搜索回执总字符上限
WIDE_SEARCH_RECEIPTS_MAX_CHARS = 2400  # 宽上下文搜索回执总字符上限
MIN_RECEIPT_CHARS = 160  # 单条搜索回执允许的最小字符预算
MAX_DESCRIPTION_CHARS = 60  # 候选点位描述截取最大字符数


class PointCandidate(BaseModel):
    """搜索回执中定位点位所需的字段。"""

    node_key: str
    name: str
    source_id: str
    source_name: str
    source_protocol: str | None = None
    is_enabled: bool = True
    unit: str | None = None
    description: str | None = None


class SearchReceipt(BaseModel):
    """平台点位搜索回执的读取边界。"""

    items: list[PointCandidate] = Field(max_length=12)
    mode: Literal["hybrid", "keyword"]
    pending_count: int = Field(ge=0)
    note: str | None = None


def _read(raw: str) -> SearchReceipt | None:
    """尝试将工具回执文本解析为点位搜索回执对象。

    Args: raw。
    """
    try:
        return SearchReceipt.model_validate_json(raw)
    except ValidationError:
        return None


def compact_search_receipts(
    texts: list[str], *, max_chars: int = SEARCH_RECEIPTS_MAX_CHARS
) -> list[str]:
    """一批搜索共用预算，其余工具回执保持原样。Args: texts, max_chars。"""
    parsed = [_read(raw) for raw in texts]
    count = sum(one is not None for one in parsed)
    limit = max_chars // max(1, count)
    return [
        _compact(one, limit) if one is not None else raw
        for one, raw in zip(parsed, texts, strict=True)
    ]


def _compact(receipt: SearchReceipt, limit: int) -> str:
    """在指定字符上限内压缩单条点位搜索回执。

    Args: receipt, limit。
    """
    if limit < MIN_RECEIPT_CHARS:
        return "搜索批次过大，请一次只查询一组关键词。"
    if limit > SEARCH_RECEIPTS_MAX_CHARS:
        detailed = _render(
            receipt, len(receipt.items), should_include_details=True
        )
        if len(detailed) <= limit:
            return detailed
    for kept in range(len(receipt.items), -1, -1):
        rendered = _render(receipt, kept, should_include_details=False)
        if len(rendered) <= limit:
            return rendered
    return "搜索回执过大，请缩小关键词后重新查询。"


def _item_payload(
    one: PointCandidate, *, should_include_details: bool
) -> dict[str, str]:
    """将单个候选点位转换为压缩后的回执字典。

    Args: one, should_include_details。
    """
    payload: dict[str, str] = {"node_key": one.node_key, "name": one.name}
    if one.unit:
        payload["unit"] = one.unit
    if should_include_details and one.description:
        payload["description"] = one.description[:MAX_DESCRIPTION_CHARS]
    return payload


_MULTI_HINT = (  # 宽预算多候选时的反问与跨源纠偏引导提示
    "若候选与目标明显无关或问题实为日报/周报/月报/年报统计、手册或报警解决方案，"
    "勿强选点位，请立即改调 kb.list_bases 与 kb.search 查知识库；"
    "已指明具体点位或机号（如1#/2#）且候选精确对应时直接选用；"
    "未指明哪台或同名歧义时调 user.ask(allow_multiple=true,"
    "question禁提node_key,value填node_key)，禁正文反问。"
)
_EMPTY_HINT = (  # 宽预算无匹配点位时的换词与改查知识库提示
    "未找到匹配的现场仪表点位；请拆短词重试，若涉及日报/周报/月报/年报统计数据"
    "（综合能耗/单耗/产量/同比环比）、设备使用说明/操作手册或报警记录解决方案，"
    "请立即改调 kb.list_bases 与 kb.search 查询知识库，勿编造 node_key。"
)
_DISABLED_HINT = (  # 宽预算包含停用采集源时的历史查询提示
    "is_enabled=false源仍可调collect.query_history查历史，禁正文提node_key。"
)


def _join_note(
    existing: str | None, omitted: int, extra: str = ""
) -> str | None:
    """在回执说明后附加被省略数量及多候选引导提示。

    Args: existing, omitted, extra。
    """
    parts: list[str] = []
    if existing:
        parts.append(existing)
    if omitted:
        parts.append(f"省略{omitted}个候选，需要时缩小关键词再查。")
    if extra:
        parts.append(extra)
    if not parts:
        return None
    joined = parts[0]
    for tail in parts[1:]:
        sep = "" if joined[-1] in "。；！？" else "；"
        joined = f"{joined}{sep}{tail}"
    return joined


def _render(
    receipt: SearchReceipt,
    kept: int,
    *,
    should_include_details: bool = False,
) -> str:
    """序列化保留指定数量候选点位的搜索回执文本。

    Args: receipt, kept, should_include_details。
    """
    points = receipt.items[:kept]
    sources = {
        one.source_id: {
            "source_id": one.source_id,
            "name": one.source_name,
            "protocol": one.source_protocol,
            "is_enabled": one.is_enabled,
        }
        for one in points
    }
    omitted = len(receipt.items) - kept
    extras: list[str] = []
    if should_include_details and not points:
        extras.append(_EMPTY_HINT)
    if should_include_details and len(points) > 1:
        extras.append(_MULTI_HINT)
    if should_include_details and any(not one.is_enabled for one in points):
        extras.append(_DISABLED_HINT)
    extra = "；".join(extras)
    return json.dumps(
        {
            "mode": receipt.mode,
            "pending_count": receipt.pending_count,
            "note": _join_note(receipt.note, omitted, extra),
            "sources": list(sources.values()),
            "items": [
                _item_payload(
                    one, should_include_details=should_include_details
                )
                for one in points
            ],
            "omitted_count": omitted,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
