"""空调取数算子的报告契约测试夹具。"""

from platform_server.apps.modeling.operators.frame import (
    Frame,
    FrameColumn,
)
from platform_server.apps.modeling.operators.hvac_event_filter import (
    AUDIT_COLUMNS,
)
from platform_server.apps.modeling.operators.hvac_source import (
    HvacFrame,
    HvacSourceContract,
)

ROOM_ID = "00000000-0000-0000-0000-000000000001"  # 契约测试使用的固定房间标识


def hvac_frames(source: Frame) -> dict[str, Frame]:
    """为启停两类空调观测源生成输入帧。Args: source。"""
    return {
        kind: HvacFrame(
            columns=source.columns,
            rows=source.rows,
            index=source.index,
            provenance=source.provenance,
            source=HvacSourceContract(kind, ROOM_ID, None, "fingerprint", 4),
        )
        for kind in ("hvac_startup", "hvac_shutdown")
    }


def full_events(source: Frame) -> HvacFrame:
    """构造包含审计列与目标列的空调事件输入帧。Args: source。"""
    facts = tuple(
        {
            "outcome": "usable",
            "running_set": "K01",
            "is_excluded": False,
            "is_assessed": True,
            "is_label_consistent": True,
        }.get(col.key)
        for col in AUDIT_COLUMNS
    )
    return HvacFrame(
        columns=(
            *source.columns,
            FrameColumn("duration_minutes", "时长", "number", role="target"),
            *AUDIT_COLUMNS,
        ),
        rows=tuple((*row, 0.0, *facts) for row in source.rows),
        index=source.index,
        provenance=source.provenance,
        source=HvacSourceContract(
            "hvac_startup", ROOM_ID, None, "fingerprint", 4
        ),
    )
