"""外部观测取数的报告负载。"""

from typing import Any

from contract.modeling_report_bdm import bdm_frames, bdm_loads
from contract.modeling_report_hvac import (
    ROOM_ID,
    hvac_frames,
    startup_training_frame,
)
from platform_server.apps.modeling.operators.base import PREFETCHED_KEY
from platform_server.apps.modeling.operators.frame import Frame

type _Case = tuple[dict[str, Any], dict[str, Any]]


def source_frames(wide: Frame, categorical: Frame) -> dict[str, Frame]:
    """共用输入帧。Args: wide, categorical。"""
    return {
        **bdm_frames(wide, categorical),
        **hvac_frames(wide),
        "startup_training": startup_training_frame(wide.row_count),
    }


def source_loads(pool: dict[str, Frame]) -> dict[str, tuple[_Case, ...]]:
    """来源算子的最坏配置。Args: pool。"""
    return {
        "hvac_startup_model": (({"train": pool["startup_training"]}, {}),),
        "bdm_source": bdm_loads(pool),
        **{
            f"{kind}_source": (
                ({PREFETCHED_KEY: pool[kind]}, {"room_id": ROOM_ID}),
            )
            for kind in ("hvac_startup", "hvac_shutdown")
        },
    }
