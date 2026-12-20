"""管理节点与运行级结果报告的字节预算及降级裁剪。"""

import json
from collections.abc import Callable, Sequence
from typing import Any

from platform_server.apps.modeling.operators import (
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    ReportBlock,
)
from platform_server.apps.modeling.services.preview import (
    REPORT_MAX_BYTES,
    RUN_REPORT_MAX_BYTES,
)

OVERSIZE_NOTE = "这一步的讲解太大，只留下了每一步都有的那几行"  # 单节点超限说明
RUN_OVERSIZE_NOTE = "本次运行的结果讲解已用满预算"  # 运行级超限说明
DEFAULT_PRIMARY = True  # 未标注主次时视为主体图


def fit_report(blocks: Sequence[ReportBlock]) -> dict[str, Any] | None:
    """将报告块压缩至单节点预算上限，无块时返回空。Args: blocks。"""
    if not blocks:
        return None
    kept = list(blocks)
    dropped: list[str] = []
    report = _rendered(kept, dropped, "")
    for level, drops in enumerate(LADDER):
        if size_of(report) <= REPORT_MAX_BYTES:
            return report
        kept, gone = _split(kept, drops)
        dropped.extend(gone)
        report = _rendered(kept, dropped, _note_at(level))
    if size_of(report) > REPORT_MAX_BYTES:
        return _bare(list(blocks), OVERSIZE_NOTE)
    return report


class RunReportBudget:
    """维护单次运行中全部结果报告的累计字节预算。"""

    def __init__(self) -> None:
        """初始化运行级报告预算计数器。"""
        self._used = 0

    def take(self, report: dict[str, Any] | None) -> dict[str, Any] | None:
        """扣减单份报告预算，超额时返回保留留痕的占位报告。Args: report。"""
        if report is None:
            return None
        size = size_of(report)
        if self._used + size > RUN_REPORT_MAX_BYTES:
            return _stub(report)
        self._used += size
        return report


def size_of(report: dict[str, Any]) -> int:
    """计算报告序列化后的字节大小。Args: report。"""
    return len(json.dumps(report, ensure_ascii=False, allow_nan=False).encode())


def _is_bulky_table(block: ReportBlock) -> bool:
    """判断是否为表格区域的大体积报告块。Args: block。"""
    return block.tier >= TIER_LARGE and block.zone == "table"


def _is_aux_chart(block: ReportBlock) -> bool:
    """判断是否为图表区域的非主体大报告块。Args: block。"""
    return (
        block.tier >= TIER_LARGE
        and block.zone == "charts"
        and not _is_primary(block)
    )


def _is_small_aside(block: ReportBlock) -> bool:
    """判断是否为非首区的小体积报告块。Args: block。"""
    return block.tier == TIER_SMALL and block.zone != "step"


def _is_beyond_the_gist(block: ReportBlock) -> bool:
    """判断是否属于首区核心标量之外的报告块。Args: block。"""
    return not (block.zone == "step" and block.tier == TIER_SCALAR)


LADDER: tuple[Callable[[ReportBlock], bool], ...] = (  # 按区优先级逐档裁剪规则
    _is_bulky_table,
    _is_aux_chart,
    _is_small_aside,
    _is_beyond_the_gist,
)


def _is_primary(block: ReportBlock) -> bool:
    """判断报告块是否标记为主体内容。Args: block。"""
    return bool(block.payload.get("is_primary", DEFAULT_PRIMARY))


def _split(
    blocks: list[ReportBlock], drops: Callable[[ReportBlock], bool]
) -> tuple[list[ReportBlock], list[str]]:
    """按裁剪条件拆分保留块与被丢弃块标题。Args: blocks, drops。"""
    kept = [block for block in blocks if not drops(block)]
    gone = [block.title for block in blocks if drops(block)]
    return kept, gone


def _note_at(level: int) -> str:
    """返回指定降级档位对应的提示说明。Args: level。"""
    return OVERSIZE_NOTE if level == len(LADDER) - 1 else ""


def _rendered(
    blocks: list[ReportBlock], dropped: list[str], note: str
) -> dict[str, Any]:
    """组装包含块列表、丢弃记录与说明的报告结构。

    Args: blocks, dropped, note。
    """
    return {
        "blocks": [_as_json(block) for block in blocks],
        "dropped": list(dropped),
        "note": note,
    }


def _bare(blocks: list[ReportBlock], note: str) -> dict[str, Any]:
    """构造仅保留丢弃标题与说明的空报告。Args: blocks, note。"""
    return {
        "blocks": [],
        "dropped": [block.title for block in blocks],
        "note": note,
    }


def _stub(report: dict[str, Any]) -> dict[str, Any]:
    """将超额报告收缩为仅保留留痕与说明的占位报告。Args: report。"""
    blocks: Sequence[Any] = report.get("blocks") or ()
    titles = [str(block.get("title", "")) for block in blocks]
    return {
        "blocks": [],
        "dropped": list(report.get("dropped") or ()) + titles,
        "note": RUN_OVERSIZE_NOTE,
    }


def _as_json(block: ReportBlock) -> dict[str, Any]:
    """将报告块转换为可序列化字典。Args: block。"""
    return {
        "kind": block.kind,
        "zone": block.zone,
        "port": block.port,
        "title": block.title,
        "tier": block.tier,
        "payload": block.payload,
    }
