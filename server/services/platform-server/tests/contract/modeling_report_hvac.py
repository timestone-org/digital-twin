"""空调取数算子的报告契约样本。"""

from datetime import UTC, datetime, timedelta
from functools import cache
from uuid import UUID

from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
)
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    Frame,
    FrameColumn,
)
from platform_server.apps.modeling.operators.hvac_source import (
    HvacFrame,
    HvacSourceContract,
    StartupTrainingFrame,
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


@cache
def startup_training_frame(size: int = 30) -> StartupTrainingFrame:
    """用指定数量的真实零标签夹具验证工件与折外输出契约。Args: size。"""
    start = datetime(2026, 1, 1, tzinfo=UTC)
    samples = tuple(
        EpisodeSample(
            StartConditions(start + timedelta(days=i), ("K01",), None, {}), 0
        )
        for i in range(size)
    )
    return StartupTrainingFrame(
        columns=(FrameColumn("duration_minutes", "达标时长", DTYPE_NUMBER),),
        rows=tuple((0,) for _ in samples),
        index=tuple(
            int(s.conditions.started_at.timestamp() * 1000) for s in samples
        ),
        source=HvacSourceContract(
            "hvac_startup",
            ROOM_ID,
            None,
            "room",
            4,
            precomputed_batch_fingerprint="batch",
            precomputed_batch_logic_version=4,
        ),
        batch_id=UUID(ROOM_ID),
        window_start=start,
        window_end=samples[-1].conditions.started_at,
        samples=samples,
        units=(RoomUnit("K01", {}),),
        timezone="Asia/Shanghai",
    )
