"""旧图筛选显式化，冻结记录和新来源保持原样。"""

from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.legacy_hvac_graph import (
    explicit_event_filters,
)


def test_old_source_becomes_full_source_and_one_idempotent_filter() -> None:
    """验证旧启动源节点被幂等地拆分为全量事件源与筛选节点。"""
    source = {
        "id": "s",
        "operator": "hvac_startup_source",
        "config": {
            "room_id": "r",
            "running_set": ["K01", "K02"],
            "row_limit": 141,
        },
    }
    clean = {
        "id": "event_filter_1",
        "operator": "fill_missing",
        "position": {"left": 320, "top": 0},
    }
    edge = {
        "id": "events_to_filter_1",
        "from_node": "s",
        "from_port": "frame",
        "to_node": "event_filter_1",
        "to_port": "frame",
    }
    graph = PipelineGraph.model_validate(
        {"nodes": [source, clean], "edges": [edge]}
    )
    converted = explicit_event_filters(graph)
    full, gate, _ = converted.nodes
    assert full.operator == "hvac_startup_events"
    assert full.config == {"room_id": "r"}
    assert gate.operator == "hvac_startup_filter"
    assert gate.config == {"running_set": ["K01", "K02"], "row_limit": 141}
    assert gate.id != "event_filter_1"
    assert gate.position.left - full.position.left >= 320
    assert (
        converted.nodes[-1].position.left
        == clean.get("position", {}).get("left", 0) + 320
    )
    assert [(e.from_node, e.to_node) for e in converted.edges] == [
        ("s", gate.id),
        (gate.id, "event_filter_1"),
    ]
    assert explicit_event_filters(converted) == converted
    assert graph.nodes[0].operator == "hvac_startup_source"
