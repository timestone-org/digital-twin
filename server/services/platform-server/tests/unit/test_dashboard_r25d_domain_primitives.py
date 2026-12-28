"""验证 R25d 台账原语、联动原语、树排序列映射与候选草稿校验契约。"""

from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock

import pytest

from lib.utils.ids import uuid7
from platform_server.apps.dashboard import services as dashboard_services_pkg
from platform_server.apps.dashboard.errors import ExportPayloadInvalid
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    LayoutNodeIn,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingTargetIn,
)
from platform_server.apps.dashboard.schemas.p2_runtime import (
    InteractionStepIn,
    VerifyInteractionsIn,
)
from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateCheckIn,
    CandidateIssueOut,
)
from platform_server.apps.dashboard.schemas.transfer import (
    DashboardExportIn,
    ExportBindingIn,
    ExportNodeIn,
)
from platform_server.apps.dashboard.services import (
    _dataset_primitives,
    _interaction_primitives,
    batch_binding_planner,
    candidate_check,
    candidate_refs,
    candidate_rules,
    data_quality_service,
    interaction_transfer,
    interaction_verify_service,
    layout_plan,
    live_runtime_service,
    node_clone_service,
    public_dataset,
    public_interactions,
    transfer_service,
)
from platform_server.apps.dashboard.services.drafts import BindingDraft
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dataset.services.record_read import LatestByCode
from unit.dashboard_sqlite import (
    CONTEXT,
    dashboard_sqlite_session,
    seed_dashboard,
    seed_node,
)

BASE_TS = datetime(2026, 12, 28, 12, 0, 0, tzinfo=UTC)  # 基准采样时刻
INTERVAL_MS = 60_000  # 测试聚合周期毫秒数
DEADLINE = BASE_TS + timedelta(  # 基准聚合陈旧截止时刻
    milliseconds=INTERVAL_MS * 2
    + _dataset_primitives.AGGREGATE_STALE_TOLERANCE_MS
)
DEADLINE_MS = int(DEADLINE.timestamp() * 1000)  # 基准截止毫秒时间戳


def _latest(
    columns: frozenset[str],
    *,
    values: dict[str, Any] | None = None,
    computed: dict[str, Any] | None = None,
    collect_mode: str = "aggregate",
    is_enabled: bool = True,
) -> LatestByCode:
    """构造测试用台账最新值快照。

    Args: columns, values, computed, collect_mode, is_enabled。
    """
    return LatestByCode(
        table_id=uuid7(),
        ts=BASE_TS,
        values=values or {},
        computed=computed or {},
        column_keys=columns,
        collect_mode=collect_mode,
        collect_interval_ms=INTERVAL_MS,
        is_enabled=is_enabled,
    )


def _memory_node() -> DashboardNode:
    """构造内存态测试画布节点实例。"""
    return DashboardNode(
        id=uuid7(),
        dashboard_id=uuid7(),
        module_type="kpi-card",
        x_px=0,
        y_px=0,
        width_px=200,
        height_px=120,
        config_json={},
    )


def test_parse_dataset_key_handles_strip_and_malformed_inputs() -> None:
    """校验台账键解析对去空白开关与非法形态的处理边界。"""
    parse_key = _dataset_primitives.parse_dataset_key
    for raw, should_strip, expected in [
        ("ds:boiler:temp", False, ("boiler", "temp")),
        ("ds:boiler:temp", True, ("boiler", "temp")),
        ("ds: boiler : temp ", False, (" boiler ", " temp ")),
        ("ds: boiler : temp ", True, ("boiler", "temp")),
        ("ds: :temp", False, (" ", "temp")),
        ("ds: :temp", True, None),
        ("ds:boiler: ", False, ("boiler", " ")),
        ("ds:boiler: ", True, None),
        ("ds::temp", False, None),
        ("ds:boiler:", False, None),
        (" ds:boiler:temp", True, None),
        ("ts:boiler:temp", True, None),
        ("ds:boiler", True, None),
        ("ds:boiler:temp:extra", True, None),
        ("", True, None),
        (None, True, None),
        (123, False, None),
    ]:
        assert parse_key(raw, should_strip=should_strip) == expected


def test_aggregate_staleness_window_and_boundary_semantics() -> None:
    """校验周期聚合陈旧截止时刻公式、严格大于边界、非聚合与禁用态语义。"""
    disabled_at = _dataset_primitives.DISABLED_STALE_DEADLINE
    base_ms = int(BASE_TS.timestamp() * 1000)
    stale_at = _dataset_primitives.compute_aggregate_stale_at
    check = _dataset_primitives.is_aggregate_stale
    cases = [
        (BASE_TS, "aggregate", True, DEADLINE, DEADLINE_MS - 1, False),
        (BASE_TS, "aggregate", True, DEADLINE, DEADLINE_MS, False),
        (BASE_TS, "aggregate", True, DEADLINE, DEADLINE_MS + 1, True),
        (BASE_TS, "aggregate", False, disabled_at, base_ms, True),
        (BASE_TS, "manual", False, None, DEADLINE_MS + 999_999, False),
        (None, "aggregate", False, None, DEADLINE_MS + 999_999, False),
    ]
    for ts, mode, is_enabled, expected_at, now_ms, is_stale in cases:
        params: dict[str, Any] = {
            "collect_mode": mode,
            "collect_interval_ms": INTERVAL_MS,
            "is_enabled": is_enabled,
        }
        assert stale_at(ts, **params) == expected_at
        assert check(ts, now_ms=now_ms, **params) is is_stale


async def test_public_dataset_preserves_no_strip_and_no_computed_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证公开台账接口保持不去空白、不回退 computed 与禁用截止时刻契约。

    Args: monkeypatch。
    """
    seen_codes: list[str] = []

    async def fake_read_latest(
        _session: object, *, code: str, cache: object = None
    ) -> LatestByCode | None:
        """记录查询编码并返回含禁用与计算列的模拟台账快照。

        Args: _session, code, cache。
        """
        del _session, cache
        seen_codes.append(code)
        if code == "boiler":
            return _latest(
                frozenset({"total"}),
                computed={"total": 88.5},
                is_enabled=False,
            )
        return None

    monkeypatch.setattr(
        public_dataset.record_read, "read_latest_by_code", fake_read_latest
    )
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        dashboard.is_public = True
        dashboard.public_token = "pub-r25d-token"
        node = await seed_node(session, dashboard, module_type="kpi-card")
        keys = ("ds:boiler:total", "ds: boiler : total ", "ds:boiler:")
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key=f"slot_{index}",
                    source_kind="dataset",
                    detail_json={"dataset_key": ds_key},
                )
                for index, ds_key in enumerate(keys)
            ]
        )
        await session.flush()

        result = await public_dataset.read_public_dataset_latest(
            session, public_token="pub-r25d-token"
        )
        by_key = {item.dataset_key: item for item in result.items}
        assert seen_codes == [" boiler ", "boiler"]
        assert by_key["ds: boiler : total "].status == "error"
        assert by_key["ds:boiler:"].status == "error"
        ok_item = by_key["ds:boiler:total"]
        assert ok_item.status == "ok"
        assert ok_item.value is None
        assert ok_item.stale_at == _dataset_primitives.DISABLED_STALE_DEADLINE


async def test_candidate_refs_preserves_camel_case_dataset_key_compat(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证候选检查继续兼容 datasetKey 键名并对空白段报格式非法。

    Args: monkeypatch。
    """
    latest = _latest(
        frozenset({"steam"}), values={"steam": 10}, collect_mode="manual"
    )
    monkeypatch.setattr(
        candidate_refs.record_read,
        "read_latest_by_code",
        AsyncMock(return_value=latest),
    )
    node_id = uuid7()
    drafts = [
        BindingDraft(
            node_id=node_id,
            field_key=slot,
            source_kind="dataset",
            field_path=f"nodes[0].bindings[{index}]",
            detail_json={"datasetKey": raw_key},
        )
        for index, (slot, raw_key) in enumerate(
            (("value", "ds: boiler : steam "), ("trend", "ds: :steam"))
        )
    ]
    blocking: list[CandidateIssueOut] = []
    warnings: list[CandidateIssueOut] = []
    async with dashboard_sqlite_session() as session:
        await candidate_refs.check_dataset_bindings(
            session, drafts, blocking, warnings
        )
    assert [(item.field, item.code) for item in blocking] == [
        ("nodes[0].bindings[1].detail_json.dataset_key", "dataset_key_invalid")
    ]
    assert warnings == []


async def test_batch_binding_planner_dataset_lookup_and_validation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量绑点台账预查跳过非法键且严格匹配未去空白目标键。

    Args: monkeypatch。
    """
    seen: list[str] = []

    async def fake_read(_session: object, *, code: str) -> LatestByCode | None:
        """记录被查询表编码并返回对应列集合。Args: _session, code。"""
        del _session
        seen.append(code)
        if code == "boiler":
            return _latest(
                frozenset({"steam"}), values={"steam": 1}, collect_mode="manual"
            )
        return None

    monkeypatch.setattr(
        batch_binding_planner.record_read, "read_latest_by_code", fake_read
    )
    async with dashboard_sqlite_session() as session:
        cols = await batch_binding_planner.lookup_datasets(
            session, ["ds:boiler:", "bad", "ds: boiler :steam"]
        )
    assert seen == ["boiler"]
    assert cols == {"boiler": frozenset({"steam"})}

    node = _memory_node()
    plan_context = batch_binding_planner.PlanContext(
        nodes_by_id={node.id: node},
        existing_by_slot={},
        duplicate_slots=frozenset(),
        candidates=[],
        point_specs={},
        known_points=frozenset(),
        dataset_columns=cols,
        should_overwrite=False,
        should_skip_existing=False,
    )
    statuses = [
        batch_binding_planner.evaluate_binding_item(
            index,
            BatchBindingTargetIn(
                node_id=node.id,
                field_key=slot,
                source_kind="dataset",
                dataset_key=ds_key,
            ),
            plan_context,
        ).row.status
        for index, (slot, ds_key) in enumerate(
            (("value", "ds:boiler:steam"), ("trend", "ds: boiler :steam"))
        )
    ]
    assert statuses == ["unique_match", "missing_candidate"]


async def test_data_quality_and_live_runtime_computed_fallback_and_staleness(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据质检与实时运行态均保留 computed 回退与严格大于陈旧边界。

    Args: monkeypatch。
    """
    enabled = _latest(
        frozenset({"eff"}), computed={"eff": 92.4}, is_enabled=True
    )
    disabled = _latest(
        frozenset({"eff"}), computed={"eff": 92.4}, is_enabled=False
    )
    monkeypatch.setattr(
        data_quality_service.record_read,
        "read_latest_by_code",
        AsyncMock(return_value=enabled),
    )
    async with dashboard_sqlite_session() as session:
        eval_dq = data_quality_service._eval_dataset_sample
        ts_iso = BASE_TS.isoformat()
        for cache, ds_key, now_ms, expected in [
            ({}, "ds: boiler : eff ", DEADLINE_MS, ("ok", 92.4, ts_iso)),
            ({}, "ds:boiler:eff", DEADLINE_MS + 1, ("stale", 92.4, ts_iso)),
            (
                {"boiler": disabled},
                "ds:boiler:eff",
                DEADLINE_MS,
                ("stale", 92.4, ts_iso),
            ),
            ({}, "ds: :eff", DEADLINE_MS, ("invalid_source", None, None)),
        ]:
            assert await eval_dq(session, cache, ds_key, now_ms) == expected

        node = _memory_node()
        binding = DashboardBinding(
            id=uuid7(),
            node_id=node.id,
            field_key="value",
            source_kind="dataset",
            detail_json={"dataset_key": "  ds:boiler:eff  "},
        )
        eval_lr = live_runtime_service._eval_dataset_item
        lr_results = [
            await eval_lr(
                session,
                node,
                binding,
                {"boiler": latest},
                can_view_dataset=True,
                now_ms=now_ms,
            )
            for latest, now_ms in (
                (enabled, DEADLINE_MS),
                (enabled, DEADLINE_MS + 1),
                (disabled, DEADLINE_MS),
            )
        ]
        first = lr_results[0]
        assert (first.refresh_state, first.value, first.source_ref) == (
            "fresh",
            92.4,
            "ds:boiler:eff",
        )
        assert [i.refresh_state for i in lr_results[1:]] == ["stale", "stale"]


def test_live_runtime_parse_source_id_reuses_split_node_key() -> None:
    """验证实时运行态点位解析遵循 split_node_key 语义并拒绝空点位编码。"""
    source_id = uuid7()
    parse = live_runtime_service._parse_source_id
    assert parse(f"{source_id}:temp") == source_id
    assert parse(f"{source_id}:ns=2;s=Temp:1") == source_id
    assert parse(f"{source_id}:") is None
    assert parse("not-a-uuid:temp") is None
    assert parse("no-colon") is None


def test_interaction_primitives_extraction_and_filtering() -> None:
    """验证底层联动访问原语对规则列表、本屏节点目标与跨屏跳转目标的提取契约。"""
    uid = uuid7()
    mod = _interaction_primitives
    assert mod.as_dict({"a": 1}) == {"a": 1}
    assert mod.as_dict(["a"]) is None
    assert mod.parse_uuid(str(uid)) == uid
    assert mod.parse_uuid("bad-uuid") is None
    assert mod.parse_uuid(123) is None

    chrome = {"interactions": [{}, {"id": "r1"}, "bad"]}
    assert mod.extract_interaction_rules(None) == []
    assert mod.extract_interaction_rules(chrome) == [{}, {"id": "r1"}]
    assert mod.extract_interaction_rules(chrome, should_drop_empty=True) == [
        {"id": "r1"}
    ]

    node_cases: list[tuple[dict[str, Any], list[tuple[str, object]]]] = [
        (
            {"type": "show", "targets": ["n1", "", 12]},
            [
                ("a.targets[0]", "n1"),
                ("a.targets[1]", ""),
                ("a.targets[2]", 12),
            ],
        ),
        ({"type": "show", "targets": "bad"}, []),
        (
            {
                "type": "setActive",
                "groups": ["skip", {"targets": ["g1"]}, {"targets": "bad"}],
            },
            [("a.groups[1].targets[0]", "g1")],
        ),
        ({"type": "setActive", "groups": "bad"}, []),
        ({"type": "openModal", "target": "m1"}, [("a.target", "m1")]),
        ({"type": "unknown"}, []),
    ]
    for action, expected in node_cases:
        assert mod.iter_action_node_targets(action, action_path="a") == expected

    assert mod.extract_action_node_target_ids(
        {"type": "show", "targets": ["n1", "", 12]}
    ) == ["n1", ""]
    assert (
        mod.extract_action_node_target_ids({"type": "openModal", "target": ""})
        == []
    )
    assert mod.extract_action_node_target_ids(
        {"type": "openModal", "target": "m1"}
    ) == ["m1"]

    dash_cases: list[tuple[dict[str, Any], list[tuple[str, object]]]] = [
        ({"type": "navigate", "target": str(uid)}, [("a.target", str(uid))]),
        (
            {
                "type": "navigateByValue",
                "routes": ["bad", {"value": "x", "target": str(uid)}],
            },
            [("a.routes[1].target", str(uid))],
        ),
        ({"type": "navigateByValue", "routes": "bad"}, []),
        ({"type": "show"}, []),
    ]
    for action, expected in dash_cases:
        assert (
            mod.iter_action_dashboard_targets(action, action_path="a")
            == expected
        )
    assert mod.extract_action_dashboard_target_ids(
        {
            "type": "navigateByValue",
            "routes": [{"target": str(uid)}, {"target": 123}],
        }
    ) == [str(uid)]


def _rule(
    rule_id: str, src: str, event: str, action: dict[str, Any]
) -> dict[str, Any]:
    """构造测试用单条联动规则字典。Args: rule_id, src, event, action。"""
    return {
        "id": rule_id,
        "source": {"nodeId": src, "event": event},
        "action": action,
    }


def test_interaction_consumers_preserve_error_and_filter_policies() -> None:
    """验证公开页静默过滤、导入导出严格报错与克隆分流策略均保持独立语义。"""
    target_dash, other_dash = uuid7(), uuid7()
    malformed_chrome: dict[str, Any] = {
        "card": {"radius": 6},
        "interactions": [
            {},
            "bad-rule",
            {
                "id": "r-pub",
                "action": {"type": "navigate", "target": str(target_dash)},
            },
            {
                "id": "r-drop",
                "action": {"type": "navigate", "target": str(other_dash)},
            },
        ],
    }
    rewritten = public_interactions.public_chrome(
        malformed_chrome, tokens={target_dash: "tok-ok"}
    )
    assert public_interactions.INTERACTIONS_CHROME_KEY == "interactions"
    assert rewritten == {
        "card": {"radius": 6},
        "interactions": [
            {"id": "r-pub", "action": {"type": "navigate", "target": "tok-ok"}}
        ],
    }
    assert public_interactions.navigate_target_ids(malformed_chrome) == {
        target_dash,
        other_dash,
    }
    assert not public_interactions.navigate_target_ids(
        {"interactions": [{"id": "r-no-action"}]}
    )

    for call, args, code in [
        (
            interaction_transfer.export_node_references,
            ({"interactions": ["bad-rule"]}, {}),
            "interaction_rule_invalid",
        ),
        (
            interaction_transfer.import_node_references,
            ({"interactions": "not-a-list"}, {}, None),
            "interaction_list_invalid",
        ),
    ]:
        with pytest.raises(ExportPayloadInvalid) as failure:
            call(*args)
        assert failure.value.details[0].code == code

    node_a, node_b, node_out = str(uuid7()), str(uuid7()), str(uuid7())
    cloned_a, cloned_b = str(uuid7()), str(uuid7())
    set_active = {
        "type": "setActive",
        "groups": [{"value": "a", "targets": [node_b]}, "ignore"],
    }
    cloned_rules, external_refs = node_clone_service._partition_interactions(
        {
            "interactions": [
                _rule("r-in-grp", node_a, "click", set_active),
                _rule(
                    "r-out",
                    node_a,
                    "click",
                    {"type": "openModal", "target": node_out},
                ),
                _rule(
                    "r-in",
                    node_out,
                    "click",
                    {"type": "show", "targets": [node_b]},
                ),
            ]
        },
        {node_a: cloned_a, node_b: cloned_b},
    )
    assert len(cloned_rules) == 1
    assert cloned_rules[0]["source"]["nodeId"] == cloned_a
    assert cloned_rules[0]["action"]["groups"][0]["targets"] == [cloned_b]
    assert [ref.direction for ref in external_refs] == ["outgoing", "incoming"]

    node_targets, dash_targets = candidate_rules.collect_rule_targets(
        {"type": "navigateByValue", "routes": [{"target": str(target_dash)}]},
        "chrome_json.interactions[0].action",
    )
    assert node_targets == []
    assert dash_targets == [
        (
            "chrome_json.interactions[0].action.routes[0].target",
            str(target_dash),
        )
    ]


async def test_interaction_verify_preserves_simulation_and_nav_check() -> None:
    """验证隔离交互验证服务的只读仿真、页签切换与跨屏目标检查行为不变。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        target_dash = Dashboard(
            id=uuid7(),
            project_id=dashboard.project_id,
            name="子屏",
            is_public=True,
            public_token="tok-child",
        )
        session.add(target_dash)
        trigger = await seed_node(session, dashboard, module_type="kpi-card")
        panel = await seed_node(session, dashboard, module_type="kpi-card")
        nav_action = {
            "type": "navigateByValue",
            "routes": [{"value": "go", "target": str(target_dash.id)}],
        }
        dashboard.chrome_json = {
            "interactions": [
                _rule(
                    "r-t",
                    str(trigger.id),
                    "click",
                    {"type": "toggle", "targets": [str(panel.id)]},
                ),
                _rule("r-n", str(trigger.id), "select", nav_action),
            ]
        }
        await session.flush()

        out = await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dashboard.id,
            payload=VerifyInteractionsIn(
                steps=[
                    InteractionStepIn(action="click_node", node_id=trigger.id),
                    InteractionStepIn(
                        action="select_value", node_id=trigger.id, value="go"
                    ),
                ]
            ),
            context=CONTEXT,
        )
        assert out.is_all_passed is True
        assert out.steps[0].visibility_changes == {str(panel.id): False}
        assert out.steps[1].navigation is not None
        assert out.steps[1].navigation.target_dashboard_id == target_dash.id
        assert out.steps[1].navigation.is_allowed is True


def test_parent_first_order_and_column_mapping_parity() -> None:
    """验证布局规划与导入传输的拓扑排序及节点/绑定列字典映射完全一致。"""
    root_id, child_id, grand_id, outside = uuid7(), uuid7(), uuid7(), uuid7()
    binding_raw: dict[str, Any] = {
        "field_key": "value",
        "source_kind": "static",
        "static_value_json": 42,
        "detail_json": {"k": "v"},
        "transform_json": {"scale": 2},
    }
    node_raw: dict[str, Any] = {
        "client_key": "child",
        "module_type": "kpi-card",
        "x_px": 10,
        "y_px": 20,
        "width_px": 300,
        "height_px": 180,
        "z_index": 3,
        "is_visible": False,
        "config_json": {"title": "压力"},
    }
    layout_binding = BindingCreateIn(**binding_raw)
    export_binding = ExportBindingIn(**binding_raw)
    layout_node = LayoutNodeIn(
        id=child_id, parent_id=root_id, bindings=[layout_binding], **node_raw
    )
    export_node = ExportNodeIn(
        parent_key="root", bindings=[export_binding], **node_raw
    )
    assert layout_plan.node_values(
        layout_node
    ) == layout_plan.node_column_values(export_node, parent_id=root_id)
    assert layout_plan.binding_values(
        layout_binding
    ) == layout_plan.binding_values(export_binding)

    box = {"x": 0, "y": 0, "w": 100, "h": 100}
    grand_l = LayoutNodeIn.model_validate(
        box
        | {
            "id": grand_id,
            "parent_id": child_id,
            "client_key": "g",
            "module_type": "kpi-card",
        }
    )
    root_l = LayoutNodeIn.model_validate(
        box
        | {
            "id": root_id,
            "parent_id": outside,
            "client_key": "root",
            "module_type": "container",
        }
    )
    grand_e = ExportNodeIn.model_validate(
        box
        | {"client_key": "g", "parent_key": "child", "module_type": "kpi-card"}
    )
    root_e = ExportNodeIn.model_validate(
        box | {"client_key": "root", "module_type": "container"}
    )
    plan = layout_plan.build_plan(
        ReplaceLayoutIn(
            expected_version=1, nodes=[grand_l, layout_node, root_l]
        )
    )
    imported = transfer_service.plan_import(
        DashboardExportIn(
            schema_version=1,
            name="测试屏",
            description=None,
            design_width=1920,
            design_height=1080,
            nodes=[grand_e, export_node, root_e],
        )
    )
    layout_keys = [
        n.entry.client_key
        for n in layout_plan.in_parent_first_order(plan.nodes)
    ]
    import_keys = [
        i.entry.client_key
        for i in transfer_service.in_parent_first_order(imported)
    ]
    assert layout_keys == import_keys == ["root", "child", "g"]


async def test_layout_plan_binding_drafts_and_candidate_compute_check() -> None:
    """验证默认跳过未改计算校验而候选检查全量校验历史错误计算规格。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, module_type="kpi-card")
        broken_compute = DashboardBinding(
            id=uuid7(),
            node_id=node.id,
            field_key="value",
            source_kind="computed",
            compute_json={"op": "sum", "inputs": []},
        )
        session.add(broken_compute)
        await session.flush()

        state = DashboardState(nodes=[node], bindings=[broken_compute])
        binding_in = {
            "id": broken_compute.id,
            "field_key": "value",
            "source_kind": "computed",
            "compute_json": {"op": "sum", "inputs": []},
        }
        layout_node = LayoutNodeIn.model_validate(
            {
                "id": node.id,
                "parent_id": node.parent_id,
                "client_key": node.client_key,
                "module_type": node.module_type,
                "x": node.x_px,
                "y": node.y_px,
                "w": node.width_px,
                "h": node.height_px,
                "z_index": node.z_index,
                "is_visible": node.is_visible,
                "config_json": dict(node.config_json or {}),
                "bindings": [binding_in],
            }
        )
        version = dashboard.row_version
        plan = layout_plan.build_plan(
            ReplaceLayoutIn(expected_version=version, nodes=[layout_node])
        )
        assert not plan.binding_drafts(state)[0].should_check_compute_details
        assert plan.binding_drafts(state, should_check_all_compute=True)[
            0
        ].should_check_compute_details

        result = await candidate_check.check_candidate(
            session,
            dashboard_id=dashboard.id,
            payload=CandidateCheckIn(
                expected_version=version, nodes=[layout_node]
            ),
            context=CONTEXT,
        )
        assert not result.is_ready
        assert any(
            "compute" in item.code or "input" in item.code
            for item in result.blocking_issues
        )


def test_primitive_modules_not_exported_and_have_no_cross_app_imports() -> None:
    """验证新建底层原语模块未暴露于 services/__init__.py 且无跨模块导入。"""
    init_source = inspect.getsource(dashboard_services_pkg)
    for name in ("_dataset_primitives", "_interaction_primitives"):
        assert name not in dashboard_services_pkg.__all__
        assert name not in init_source
    for module in (_dataset_primitives, _interaction_primitives):
        source = inspect.getsource(module)
        assert all(
            banned not in source
            for banned in ("apps.collect", "apps.dataset", "sqlalchemy")
        )
