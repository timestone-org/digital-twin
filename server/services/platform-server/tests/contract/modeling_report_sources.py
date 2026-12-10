"""外部观测取数的报告负载。"""

from typing import Any

from contract.modeling_report_bdm import bdm_frames, bdm_loads
from contract.modeling_report_hvac import (
    ROOM_ID,
    full_events,
    hvac_frames,
)
from platform_server.apps.modeling.operators.base import PREFETCHED_KEY
from platform_server.apps.modeling.operators.frame import Frame

type _Case = tuple[dict[str, Any], dict[str, Any]]


def source_frames(wide: Frame, categorical: Frame) -> dict[str, Frame]:
    """共用输入帧。Args: wide, categorical。"""
    return {
        **bdm_frames(wide, categorical),
        **hvac_frames(wide),
        "all_events": full_events(wide),
    }


def source_loads(pool: dict[str, Frame]) -> dict[str, tuple[_Case, ...]]:
    """来源算子的最坏配置。Args: pool。"""
    return {
        "bdm_source": bdm_loads(pool),
        "hvac_startup_events": (
            ({PREFETCHED_KEY: pool["all_events"]}, {"room_id": ROOM_ID}),
        ),
        "hvac_startup_filter": (
            ({"frame": pool["all_events"]}, {"max_minutes": 60}),
        ),
        **{
            f"{kind}_source": (
                ({PREFETCHED_KEY: pool[kind]}, {"room_id": ROOM_ID}),
            )
            for kind in ("hvac_startup", "hvac_shutdown")
        },
    }
