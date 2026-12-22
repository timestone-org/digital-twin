"""验证隔离分步交互检查（DT-13）与授权只读实时运行态检查（DT-14）。"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, ClassVar

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import DependencyUnavailable
from lib.utils.ids import uuid7
from platform_server.apps.collect.services.snapshot_source import PointReading
from platform_server.apps.collect.services.state_source import (
    SourceStateSource,
)
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.p2_runtime import (
    InteractionStepIn,
    LiveRuntimeIn,
    VerifyInteractionsIn,
)
from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateCheckIn,
    CandidateDashboardPatch,
)
from platform_server.apps.dashboard.services import (
    interaction_verify_service,
    live_runtime_service,
    load_module_catalog,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.apps.dataset.services import record_read
from unit.dashboard_sqlite import dashboard_sqlite_session


class _StubPoints:
    """测试用空点位目录桩。"""

    async def known_node_keys(self, node_keys: Iterable[str]) -> set[str]:
        """将全部请求点位键视为存在。Args: node_keys。"""
        return set(node_keys)


class _FakeSnapshotSource:
    """可编程模拟实时快照读取、故障与重连恢复的测试替身。"""

    def __init__(
        self,
        batches: list[dict[str, PointReading] | Exception],
    ) -> None:
        """初始化按调用序返回的快照批次队列。Args: batches。"""
        self._batches = list(batches)
        self._cursor = 0

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """按顺序返回当前批次的点位读数或抛出依赖异常。Args: node_keys。"""
        current = self._batches[min(self._cursor, len(self._batches) - 1)]
        self._cursor += 1
        if isinstance(current, Exception):
            raise current
        return {k: current[k] for k in node_keys if k in current}

    async def ping(self) -> bool:
        """返回模拟连通状态。"""
        return True

    async def close(self) -> None:
        """测试替身关闭空操作。"""
        return


class _FakeHistorySource:
    """可编程返回数据源采集运行态表的只读测试替身。"""

    def __init__(self, batches: list[list[Mapping[str, object]]]) -> None:
        """初始化按调用序返回的状态行批次。Args: batches。"""
        self._batches = list(batches)
        self._cursor = 0

    async def fetch_all(
        self, query: str, params: Mapping[str, object]
    ) -> Sequence[Mapping[str, object]]:
        """返回当前批次的数据源状态行。Args: query, params。"""
        del query, params
        rows = self._batches[min(self._cursor, len(self._batches) - 1)]
        self._cursor += 1
        return rows


def _make_context() -> ValidationContext:
    """构造带真实模块目录的大屏校验上下文。"""
    return ValidationContext(
        catalog=load_module_catalog(), points=_StubPoints()
    )


async def _seed_interaction_dashboards(
    session: AsyncSession,
) -> tuple[Dashboard, Dashboard, Dashboard, dict[str, DashboardNode]]:
    """构造含弹窗、页签、显隐与跨屏联动规则的测试大屏集合。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="P2 交互测试项目", created_at=now, updated_at=now
    )
    session.add(project)
    await session.flush()
    pub_target = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="已发布子屏",
        is_public=True,
        public_token="pub-sub-token",
        created_at=now,
        updated_at=now,
    )
    draft_target = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="未发布子屏",
        is_public=False,
        public_token=None,
        created_at=now,
        updated_at=now,
    )
    session.add_all([pub_target, draft_target])
    btn_id = uuid7()
    modal_id = uuid7()
    tab_id = uuid7()
    pane_a_id = uuid7()
    pane_b_id = uuid7()
    nav_pub_id = uuid7()
    nav_draft_id = uuid7()
    nav_ext_id = uuid7()
    nav_by_val_id = uuid7()
    toggle_btn_id = uuid7()
    main_dash = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="P2 主屏",
        created_at=now,
        updated_at=now,
        chrome_json={
            "interactions": [
                {
                    "id": "r-modal",
                    "source": {"nodeId": str(btn_id), "event": "click"},
                    "action": {
                        "type": "openModal",
                        "target": str(modal_id),
                        "title": "测点说明",
                    },
                },
                {
                    "id": "r-tabs",
                    "source": {"nodeId": str(tab_id), "event": "select"},
                    "action": {
                        "type": "setActive",
                        "groups": [
                            {"value": "tabA", "targets": [str(pane_a_id)]},
                            {"value": "tabB", "targets": [str(pane_b_id)]},
                        ],
                    },
                },
                {
                    "id": "r-toggle",
                    "source": {"nodeId": str(toggle_btn_id), "event": "click"},
                    "action": {"type": "toggle", "targets": [str(pane_a_id)]},
                },
                {
                    "id": "r-nav-pub",
                    "source": {"nodeId": str(nav_pub_id), "event": "click"},
                    "action": {
                        "type": "navigate",
                        "target": str(pub_target.id),
                    },
                },
                {
                    "id": "r-nav-draft",
                    "source": {"nodeId": str(nav_draft_id), "event": "click"},
                    "action": {
                        "type": "navigate",
                        "target": str(draft_target.id),
                    },
                },
                {
                    "id": "r-nav-ext",
                    "source": {"nodeId": str(nav_ext_id), "event": "click"},
                    "action": {
                        "type": "navigate",
                        "target": "https://evil.example/steal",
                    },
                },
                {
                    "id": "r-nav-val",
                    "source": {"nodeId": str(nav_by_val_id), "event": "select"},
                    "action": {
                        "type": "navigateByValue",
                        "routes": [
                            {"value": "go-pub", "target": "pub-sub-token"},
                            {"value": "go-missing", "target": "no-such-token"},
                            {"value": "go-empty", "target": ""},
                        ],
                    },
                },
            ]
        },
    )
    session.add(main_dash)
    await session.flush()

    def _card(
        node_id: Any, *, x_pos: int, y_pos: int = 0, is_visible: bool = True
    ) -> DashboardNode:
        """构造紧凑测试大屏节点。Args: node_id, x_pos, y_pos, is_visible。"""
        return DashboardNode(
            id=node_id,
            dashboard_id=main_dash.id,
            module_type="text-block",
            x_px=x_pos,
            y_px=y_pos,
            width_px=120,
            height_px=40,
            is_visible=is_visible,
            config_json={},
            created_at=now,
            updated_at=now,
        )

    nodes = {
        "btn": _card(btn_id, x_pos=0),
        "modal": _card(modal_id, x_pos=100, y_pos=100, is_visible=False),
        "tab": _card(tab_id, x_pos=0, y_pos=60),
        "pane_a": _card(pane_a_id, x_pos=0, y_pos=120),
        "pane_b": _card(pane_b_id, x_pos=0, y_pos=120, is_visible=False),
        "toggle_btn": _card(toggle_btn_id, x_pos=220),
        "nav_pub": _card(nav_pub_id, x_pos=340),
        "nav_draft": _card(nav_draft_id, x_pos=460),
        "nav_ext": _card(nav_ext_id, x_pos=580),
        "nav_by_val": _card(nav_by_val_id, x_pos=700),
    }
    session.add_all(nodes.values())
    await session.flush()
    return main_dash, pub_target, draft_target, nodes


@pytest.mark.asyncio
async def test_verify_interactions_modal_escape_restore_and_tabs() -> None:
    """验证点击打开测点说明弹窗、Escape 关闭恢复及页签显隐切换（DT-13）。"""
    async with dashboard_sqlite_session() as session:
        dash, _, _, nodes = await _seed_interaction_dashboards(session)
        out = await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dash.id,
            payload=VerifyInteractionsIn(
                steps=[
                    InteractionStepIn(
                        action="click_node", node_id=nodes["btn"].id
                    ),
                    InteractionStepIn(action="press_escape"),
                    InteractionStepIn(
                        action="select_value",
                        node_id=nodes["tab"].id,
                        value="tabB",
                    ),
                    InteractionStepIn(
                        action="select_value",
                        node_id=nodes["tab"].id,
                        value="tabA",
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["toggle_btn"].id
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["toggle_btn"].id
                    ),
                ]
            ),
            context=_make_context(),
        )
        assert out.is_isolated is True
        assert out.document_source == "saved_document"
        assert out.base_version == 1
        assert out.is_all_passed is True
        assert out.blocked_count == 0
        assert out.steps[0].active_modal is not None
        assert out.steps[0].active_modal.title == "测点说明"
        assert out.steps[1].active_modal is None
        assert out.steps[1].is_restored_to_initial is True
        assert out.steps[2].active_tab_value == "tabB"
        assert out.steps[2].visibility_changes[str(nodes["pane_b"].id)] is True
        assert out.steps[2].visibility_changes[str(nodes["pane_a"].id)] is False
        assert out.steps[3].is_restored_to_initial is True
        assert out.steps[4].visibility_changes[str(nodes["pane_a"].id)] is False
        assert out.is_restored_to_initial is True


@pytest.mark.asyncio
async def test_verify_interactions_navigation_and_isolation_blocks() -> None:
    """验证已发布/未发布/缺失跳转目标及站外、写点、业务变更隔离拦截。"""
    async with dashboard_sqlite_session() as session:
        dash, pub, draft, nodes = await _seed_interaction_dashboards(session)
        out = await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dash.id,
            payload=VerifyInteractionsIn(
                steps=[
                    InteractionStepIn(
                        action="click_node", node_id=nodes["nav_pub"].id
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["nav_draft"].id
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["nav_ext"].id
                    ),
                    InteractionStepIn(
                        action="select_value",
                        node_id=nodes["nav_by_val"].id,
                        value="go-pub",
                    ),
                    InteractionStepIn(
                        action="select_value",
                        node_id=nodes["nav_by_val"].id,
                        value="go-missing",
                    ),
                    InteractionStepIn(
                        action="select_value",
                        node_id=nodes["nav_by_val"].id,
                        value="go-empty",
                    ),
                    InteractionStepIn(
                        action="external_url", url="https://outside.invalid"
                    ),
                    InteractionStepIn(action="write_point"),
                    InteractionStepIn(action="mutate_business"),
                    InteractionStepIn(action="click_node"),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["pane_b"].id
                    ),
                ]
            ),
            context=_make_context(),
        )
        assert out.is_all_passed is False
        assert out.steps[0].status == "ok"
        assert out.steps[0].navigation is not None
        assert out.steps[0].navigation.target_dashboard_id == pub.id
        assert out.steps[0].navigation.is_published is True
        assert out.steps[1].status == "target_unpublished"
        assert out.steps[1].navigation is not None
        assert out.steps[1].navigation.target_dashboard_id == draft.id
        assert out.steps[2].status == "blocked"
        assert out.steps[3].status == "ok"
        assert out.steps[4].status == "target_missing"
        assert out.steps[5].status == "target_missing"
        assert out.steps[6].status == "blocked"
        assert out.steps[7].status == "blocked"
        assert out.steps[8].status == "blocked"
        assert out.steps[9].status == "no_rule"
        assert out.steps[10].status == "no_rule"
        assert out.blocked_count == 4


@pytest.mark.asyncio
async def test_verify_interactions_candidate_and_unsupported_rule() -> None:
    """验证候选内存中联动规则与未知非只读动作拦截及 show/hide/closeModal。"""
    async with dashboard_sqlite_session() as session:
        dash, _, _, nodes = await _seed_interaction_dashboards(session)
        out = await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dash.id,
            payload=VerifyInteractionsIn(
                candidate=CandidateCheckIn(
                    expected_version=1,
                    dashboard=CandidateDashboardPatch(
                        chrome_json={
                            "interactions": [
                                {
                                    "id": "r-show",
                                    "source": {
                                        "nodeId": str(nodes["btn"].id),
                                        "event": "click",
                                    },
                                    "action": {
                                        "type": "show",
                                        "targets": [str(nodes["pane_b"].id)],
                                    },
                                },
                                {
                                    "id": "r-hide",
                                    "source": {
                                        "nodeId": str(nodes["toggle_btn"].id),
                                        "event": "click",
                                    },
                                    "action": {
                                        "type": "hide",
                                        "targets": [str(nodes["pane_b"].id)],
                                    },
                                },
                                {
                                    "id": "r-close",
                                    "source": {
                                        "nodeId": str(nodes["tab"].id),
                                        "event": "click",
                                    },
                                    "action": {"type": "closeModal"},
                                },
                                {
                                    "id": "r-bad",
                                    "source": {
                                        "nodeId": str(nodes["nav_ext"].id),
                                        "event": "click",
                                    },
                                    "action": {"type": "writeOpcua"},
                                },
                            ]
                        }
                    ),
                ),
                steps=[
                    InteractionStepIn(
                        action="click_node", node_id=nodes["btn"].id
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["toggle_btn"].id
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["tab"].id
                    ),
                    InteractionStepIn(
                        action="click_node", node_id=nodes["nav_ext"].id
                    ),
                ],
            ),
            context=_make_context(),
        )
        assert out.document_source == "candidate_in_memory"
        assert out.steps[0].visibility_changes[str(nodes["pane_b"].id)] is True
        assert out.steps[1].visibility_changes[str(nodes["pane_b"].id)] is False
        assert out.steps[2].status == "ok"
        assert out.steps[3].status == "blocked"
        assert dash.row_version == 1


@pytest.mark.asyncio
async def test_live_runtime_fresh_stale_disconnect_recovery_and_perms(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证授权只读实时通道的首帧、陈旧、断线恢复、台账与权限隔离（DT-14）。"""
    async with dashboard_sqlite_session() as session:
        now = datetime.now(UTC)
        project = DashboardProject(
            id=uuid7(), name="实时验收项目", created_at=now, updated_at=now
        )
        session.add(project)
        await session.flush()
        dash = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="实时大屏",
            created_at=now,
            updated_at=now,
        )
        session.add(dash)
        await session.flush()
        src_online = uuid7()
        src_recover = uuid7()
        key_fresh = f"{src_online}:temp"
        key_prev_owner = f"{src_online}:press"
        key_waiting = f"{src_online}:flow"
        key_recover = f"{src_recover}:level"
        node_main = DashboardNode(
            id=uuid7(),
            dashboard_id=dash.id,
            module_type="text-card",
            x_px=0,
            y_px=0,
            width_px=200,
            height_px=100,
            config_json={},
            created_at=now,
            updated_at=now,
        )
        node_empty = DashboardNode(
            id=uuid7(),
            dashboard_id=dash.id,
            module_type="text-card",
            x_px=220,
            y_px=0,
            width_px=200,
            height_px=100,
            config_json={},
            created_at=now,
            updated_at=now,
        )
        session.add_all([node_main, node_empty])
        await session.flush()
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_fresh",
                    source_kind="opcua",
                    node_key=key_fresh,
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_stale",
                    source_kind="opcua",
                    node_key=key_prev_owner,
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_wait",
                    source_kind="opcua",
                    node_key=key_waiting,
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_recover",
                    source_kind="opcua",
                    node_key=key_recover,
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_dataset",
                    source_kind="dataset",
                    detail_json={"dataset_key": "ds:energy:kwh"},
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_dataset_bad",
                    source_kind="dataset",
                    detail_json={"dataset_key": "broken"},
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_static",
                    source_kind="static",
                    static_value_json=42,
                    created_at=now,
                    updated_at=now,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_main.id,
                    field_key="f_computed",
                    source_kind="computed",
                    compute_json={"op": "sum", "inputs": []},
                    created_at=now,
                    updated_at=now,
                ),
            ]
        )
        await session.flush()

        now_dt = datetime.now(UTC)
        now_ms = int(now_dt.timestamp() * 1000)

        class _FakeLatest:
            column_keys = frozenset({"kwh"})
            values: ClassVar[dict[str, Any]] = {"kwh": 123.4}
            computed: ClassVar[dict[str, Any]] = {}
            ts = now_dt - timedelta(seconds=10)
            collect_mode = "aggregate"
            is_enabled = True
            collect_interval_ms = 60_000

        async def _fake_latest_by_code(
            db_session: AsyncSession, *, code: str
        ) -> Any:
            del db_session
            return _FakeLatest() if code == "energy" else None

        monkeypatch.setattr(
            record_read, "read_latest_by_code", _fake_latest_by_code
        )

        snapshots = _FakeSnapshotSource(
            [
                {
                    key_fresh: PointReading(25.5, now_ms, "good", True),
                    key_prev_owner: PointReading(1.2, now_ms, "good", False),
                    key_recover: PointReading(50.0, now_ms, "good", False),
                },
                {
                    key_fresh: PointReading(25.6, now_ms + 50, "good", True),
                    key_prev_owner: PointReading(1.2, now_ms, "good", False),
                    key_recover: PointReading(51.0, now_ms + 50, "good", True),
                },
            ]
        )
        history = _FakeHistorySource(
            [
                [
                    {
                        "source_id": str(src_online),
                        "state": "online",
                        "point_count": 3,
                        "leader_instance": "col-1",
                        "updated_at": now_dt,
                    },
                    {
                        "source_id": str(src_recover),
                        "state": "offline",
                        "point_count": 1,
                        "error_category": "network",
                        "error_detail": "链路断开",
                        "updated_at": now_dt,
                    },
                ],
                [
                    {
                        "source_id": str(src_online),
                        "state": "online",
                        "point_count": 3,
                        "leader_instance": "col-1",
                        "updated_at": now_dt,
                    },
                    {
                        "source_id": str(src_recover),
                        "state": "online",
                        "point_count": 1,
                        "leader_instance": "col-1",
                        "updated_at": now_dt,
                    },
                ],
            ]
        )
        out = await live_runtime_service.inspect_live_runtime(
            session,
            dashboard_id=dash.id,
            payload=LiveRuntimeIn(recheck_delay_ms=1),
            snapshots=snapshots,
            states=SourceStateSource(history=history),
            permissions=frozenset({"collect:view", "dataset:view"}),
        )
        assert out.channel_mode == "live_readonly"
        assert out.is_simulated is False
        assert out.has_rechecked is True
        by_key = {item.field_key: item for item in out.items}
        assert by_key["f_fresh"].refresh_state == "fresh"
        assert by_key["f_fresh"].value == 25.6
        assert by_key["f_stale"].refresh_state == "stale"
        assert by_key["f_stale"].is_stale is True
        assert by_key["f_wait"].refresh_state == "waiting"
        assert by_key["f_wait"].has_first_frame is False
        assert by_key["f_recover"].refresh_state == "fresh"
        assert by_key["f_recover"].has_recovered_after_recheck is True
        assert by_key["f_dataset"].refresh_state == "fresh"
        assert by_key["f_dataset"].value == 123.4
        assert by_key["f_dataset_bad"].refresh_state == "error"
        assert by_key["f_static"].refresh_state == "static"
        assert by_key["f_computed"].refresh_state == "computed"
        assert by_key[""].refresh_state == "unbound"
        assert len(out.sources) == 2

        denied = await live_runtime_service.inspect_live_runtime(
            session,
            dashboard_id=dash.id,
            payload=LiveRuntimeIn(),
            snapshots=_FakeSnapshotSource([]),
            states=SourceStateSource(history=_FakeHistorySource([[]])),
            permissions=frozenset(),
        )
        denied_map = {item.field_key: item for item in denied.items}
        assert denied_map["f_fresh"].refresh_state == "permission_denied"
        assert denied_map["f_fresh"].value is None
        assert denied_map["f_fresh"].source_ref is None
        assert denied_map["f_dataset"].refresh_state == "permission_denied"
        assert denied_map["f_dataset"].value is None

        errored = await live_runtime_service.inspect_live_runtime(
            session,
            dashboard_id=dash.id,
            payload=LiveRuntimeIn(node_ids=[node_main.id]),
            snapshots=_FakeSnapshotSource(
                [DependencyUnavailable("redis down")]
            ),
            states=SourceStateSource(history=_FakeHistorySource([[]])),
            permissions=frozenset({"collect:view"}),
        )
        err_map = {item.field_key: item for item in errored.items}
        assert err_map["f_fresh"].refresh_state == "error"
        assert err_map["f_fresh"].is_disconnected is True
