"""完整事件源、显式训练筛选及真实空标签的集成契约。"""

from datetime import timedelta
from uuid import UUID

import pytest
from conftest import AppContext

from integration.ac_model_helpers import BASE, seed_room
from integration.hvac_workflow_helpers import startup_training_reader
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupExclusion,
)
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.operators.hvac_source import (
    HvacEventSourceConfig,
)
from platform_server.apps.modeling.services.hvac_event_frame import (
    all_startup_events,
)

pytestmark = pytest.mark.requires_postgres


CASES: tuple[tuple[str, int | None], ...] = (  # 测试事件结果与时长样本
    ("usable", 0),
    ("usable", 12),
    ("usable", 75),
    ("usable", 9),
    ("timeout", None),
    ("data_gap", None),
    ("unassessed", None),
    ("set_changed", None),
)


async def _seed_events(app_context: AppContext) -> UUID:
    """播种各类开机事件及人工排除记录并返回房间标识。Args: app_context。"""
    session = app_context.session
    room = await seed_room(session)
    batch = await ac_startup_batch_crud.find_current(session, room.room_id)
    assert batch is not None
    for offset, (outcome, duration) in enumerate(CASES):
        started = BASE + timedelta(days=offset)
        session.add(
            AcStartupEpisode(
                room_id=room.room_id,
                batch_id=batch.id,
                started_at=started,
                running_set=[room.serials[0]],
                outcome=outcome,
                duration_minutes=duration,
                complied_at=(
                    started + timedelta(minutes=duration)
                    if duration is not None
                    else None
                ),
                readings={
                    serial: {"workshop_temp_avg": 30} for serial in room.serials
                },
            )
        )
    session.add(
        AcStartupExclusion(
            room_id=room.room_id,
            started_at=BASE + timedelta(days=3),
            reason="维护",
            excluded_by="tester",
        )
    )
    await session.flush()
    return room.room_id


async def test_source_retains_unlabeled_excluded_and_long_events(
    app_context: AppContext,
) -> None:
    """验证事件源保留无标签、排除与长耗时事件且支持筛选。Args: app_context。"""
    room_id = await _seed_events(app_context)
    full = await all_startup_events(
        app_context.sessions,
        HvacEventSourceConfig(room_id=room_id),
        startup_training_reader(),
    )
    assert full.values_of("duration_minutes") == [
        0,
        12,
        75,
        9,
        None,
        None,
        None,
        None,
    ]
    assert full.values_of("outcome") == [s for s, _ in CASES]
    assert full.values_of("exclusion_reason")[3] == "维护"
    assert not full.provenance.is_truncated
    gate, _ = registry.build("hvac_startup_filter", {})
    selected = gate.run({"frame": full})["frame"]
    assert selected.values_of("duration_minutes") == [0, 12]
    assert "outcome" not in selected.keys
    assert "event_readings" not in selected.keys
    expanded, _ = registry.build(
        "hvac_startup_filter",
        {"max_minutes": None, "should_exclude_manual": False},
    )
    assert expanded.run({"frame": full})["frame"].values_of(
        "duration_minutes"
    ) == [0, 12, 75, 9]
    assert full.row_count == len(CASES)
