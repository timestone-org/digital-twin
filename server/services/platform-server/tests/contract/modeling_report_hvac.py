"""空调取数算子的报告契约样本。"""

from platform_server.apps.modeling.operators.frame import (
    Frame,
)
from platform_server.apps.modeling.operators.hvac_source import (
    HvacFrame,
    HvacSourceContract,
)

ROOM_ID = "00000000-0000-0000-0000-000000000001"


def hvac_frames(source: Frame) -> dict[str, Frame]:
    """为两种观测源提供同尺寸夹具。Args: source。"""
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
