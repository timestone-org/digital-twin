"""BUG-097/098/099/100/101 回归单测：绑定删检、点位反查、台账稀疏列与并发锁。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.collect.errors import SourceNotFound
from platform_server.apps.collect.models import CollectSource
from platform_server.apps.collect.schemas import (
    AddressCheckOut,
    PointCreateIn,
    PointItemIn,
)
from platform_server.apps.collect.services import point_service, source_service
from platform_server.apps.collect.services.audit import AuditActor
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.dashboard.errors import LayoutInvalid
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    BindingUpdateIn,
    LayoutNodeIn,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.services import (
    binding_service,
    layout_service,
    point_usage,
    public_dataset,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.apps.dataset.services.record_read import LatestByCode


class _AllKnownPoints:
    async def known_node_keys(
        self, node_keys: frozenset[str]
    ) -> frozenset[str]:
        return node_keys


def _make_dashboard(dashboard_id: uuid.UUID) -> Dashboard:
    return Dashboard(
        id=dashboard_id,
        project_id=uuid.uuid4(),
        name="大屏A",
        design_width=1920,
        design_height=1080,
        row_version=1,
        schema_version=1,
    )


def _make_node(
    dashboard_id: uuid.UUID, *, module_type: str = "info-feed"
) -> DashboardNode:
    return DashboardNode(
        id=uuid.uuid4(),
        dashboard_id=dashboard_id,
        parent_id=None,
        client_key="n1",
        module_type=module_type,
        x_px=0,
        y_px=0,
        width_px=400,
        height_px=300,
        z_index=0,
        is_visible=True,
        config_json={},
    )


async def test_bug097_delete_binding_rejects_non_tail_array_gap_and_allows_tail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-097: 删非实体钉死数组槽中间索引被拒，删尾部索引放行。"""
    catalog = load_module_catalog()
    context = ValidationContext(catalog=catalog, points=_AllKnownPoints())
    dashboard_id = uuid.uuid4()
    dashboard = _make_dashboard(dashboard_id)
    node = _make_node(dashboard_id, module_type="info-feed")
    first = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node.id,
        field_key="feedValues[0].text",
        source_kind="static",
        static_value_json="first",
    )
    second = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node.id,
        field_key="feedValues[1].text",
        source_kind="static",
        static_value_json="second",
    )
    state = DashboardState(nodes=[node], bindings=[first, second])
    delete_mock = AsyncMock()
    monkeypatch.setattr(
        binding_service, "load_state", AsyncMock(return_value=state)
    )
    monkeypatch.setattr(binding_service.binding_crud, "delete", delete_mock)

    monkeypatch.setattr(
        binding_service,
        "locked_binding",
        AsyncMock(return_value=(first, dashboard)),
    )
    with pytest.raises(LayoutInvalid) as exc_info:
        await binding_service.delete_binding(
            AsyncMock(spec=AsyncSession), binding_id=first.id, context=context
        )
    assert exc_info.value.details[0].code == "array_index_gap"
    assert delete_mock.await_count == 0

    monkeypatch.setattr(
        binding_service,
        "locked_binding",
        AsyncMock(return_value=(second, dashboard)),
    )
    await binding_service.delete_binding(
        AsyncMock(spec=AsyncSession), binding_id=second.id, context=context
    )
    assert delete_mock.await_count == 1


async def test_bug098_point_usage_filters_source_kind_and_patch_clears_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-098: 反查仅过滤 opcua/archive，切离 opcua 时清掉残留 node_key。"""
    statements: list[Any] = []

    class _CapturingSession:
        async def execute(self, statement: Any) -> Any:
            statements.append(statement)
            result = MagicMock()
            result.all.return_value = []
            return result

    node_key = f"{uuid.uuid4()}:temp1"
    await point_usage.dashboards_binding(
        _CapturingSession(),  # pyright: ignore[reportArgumentType]
        [node_key],
    )
    compiled = str(
        statements[0].compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    )
    assert "source_kind IN ('opcua', 'archive')" in compiled
    assert "source_kind = 'opcua'" in compiled
    assert "ELSE " not in compiled

    catalog = load_module_catalog()
    context = ValidationContext(catalog=catalog, points=_AllKnownPoints())
    dashboard_id = uuid.uuid4()
    dashboard = _make_dashboard(dashboard_id)
    node = _make_node(dashboard_id, module_type="twin-view")
    now = datetime(2026, 12, 18, 0, 0, tzinfo=UTC)
    binding = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node.id,
        field_key="anchorValues[0].value",
        source_kind="opcua",
        node_key=node_key,
        created_at=now,
        updated_at=now,
    )
    monkeypatch.setattr(
        binding_service,
        "locked_binding",
        AsyncMock(return_value=(binding, dashboard)),
    )
    monkeypatch.setattr(
        binding_service,
        "load_state",
        AsyncMock(
            return_value=DashboardState(nodes=[node], bindings=[binding])
        ),
    )
    session = AsyncMock(spec=AsyncSession)
    payload = BindingUpdateIn.model_validate(
        {"source_kind": "static", "static_value_json": 42}
    )
    await binding_service.update_binding(
        session, binding_id=binding.id, payload=payload, context=context
    )
    assert binding.source_kind == "static"
    assert binding.node_key is None


def test_bug099_public_dataset_uses_schema_columns_for_sparse_and_empty() -> (
    None
):
    """BUG-099: 定义列缺值返回 ok/None，未定义列在空表返回 error。"""
    ts = datetime(2026, 8, 23, 10, 0, tzinfo=UTC)
    sparse = LatestByCode(
        ts=ts,
        values={"temp_a": 25.5},
        collect_mode="aggregate",
        collect_interval_ms=3_600_000,
        is_enabled=True,
        column_keys=frozenset({"temp_a", "temp_b", "remark"}),
    )
    # pyright: ignore 的理由 —— 单测直接验证公开台账列投影辅助函数
    value_of = public_dataset._value_of  # pyright: ignore[reportPrivateUsage]
    populated = value_of("ds:t:temp_a", column="temp_a", latest=sparse)
    assert populated.status == "ok"
    assert populated.value == 25.5
    assert populated.ts == ts

    unpopulated = value_of("ds:t:temp_b", column="temp_b", latest=sparse)
    assert unpopulated.status == "ok"
    assert unpopulated.value is None
    assert unpopulated.ts == ts
    assert unpopulated.stale_at is not None

    undefined = value_of("ds:t:ghost", column="ghost", latest=sparse)
    assert undefined.status == "error"

    empty = LatestByCode(
        ts=None,
        values={},
        collect_mode="manual",
        collect_interval_ms=60_000,
        is_enabled=True,
        column_keys=frozenset({"shown"}),
    )
    valid_empty = value_of("ds:t:shown", column="shown", latest=empty)
    assert valid_empty.status == "ok"
    assert valid_empty.value is None
    missing_empty = value_of("ds:t:no_col", column="no_col", latest=empty)
    assert missing_empty.status == "error"


async def test_bug100_create_points_relocks_source_and_maps_fk_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-100: 建点释放读事务后写前重锁数据源，外键冲突收敛为 404。"""
    source_id = uuid.uuid4()
    source = CollectSource(
        id=source_id,
        code="s1",
        name="S1",
        protocol="opcua",
        endpoint="opc.tcp://127.0.0.1:4840",
        read_mode="poll",
        poll_interval_ms=1000,
        is_enabled=True,
    )
    lock_calls: list[bool] = []

    async def fake_require_source(
        _session: AsyncSession,
        _source_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> CollectSource:
        lock_calls.append(should_lock)
        return source

    class _FakePgCause(Exception):
        constraint_name = "fk_collect_points_source_id"

    class _FakeOrig(Exception):
        def __init__(self) -> None:
            self.__cause__ = _FakePgCause()

    session = AsyncMock(spec=AsyncSession)
    session.flush = AsyncMock(
        side_effect=IntegrityError("INSERT", {}, _FakeOrig())
    )
    monkeypatch.setattr(source_service, "require_source", fake_require_source)
    monkeypatch.setattr(
        point_service,
        "check_addresses",
        AsyncMock(
            return_value=[
                AddressCheckOut(
                    address="ns=2;s=p1", status="passed", detail=None
                )
            ]
        ),
    )
    monkeypatch.setattr(
        point_service.point_crud, "taken_codes", AsyncMock(return_value=set())
    )
    payload = PointCreateIn(
        source_id=source_id,
        items=[PointItemIn(code="p1", name="P1", address="ns=2;s=p1")],
    )
    actor = AuditActor(id=uuid.uuid4(), source_ip=None, trace_id="0" * 32)
    with pytest.raises(SourceNotFound):
        await point_service.create_points(
            session,
            bus=MagicMock(spec=CommandBus),
            payload=payload,
            actor=actor,
        )
    assert lock_calls == [False, True]


def _recording_context(
    events: list[tuple[str, list[str]]],
) -> ValidationContext:
    async def record_lock(_session: AsyncSession, keys: Sequence[str]) -> None:
        events.append(("lock", list(keys)))

    class _RecordingPoints:
        async def known_node_keys(
            self, node_keys: frozenset[str]
        ) -> frozenset[str]:
            events.append(("known", sorted(node_keys)))
            return node_keys

    return ValidationContext(
        catalog=load_module_catalog(),
        points=_RecordingPoints(),
        lock_point_references=record_lock,
    )


async def test_bug101_create_binding_locks_point_refs_before_known_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-101: 建绑定在查 known_node_keys 前获取点位咨询锁。"""
    events: list[tuple[str, list[str]]] = []
    context = _recording_context(events)
    dashboard_id = uuid.uuid4()
    dashboard = _make_dashboard(dashboard_id)
    node = _make_node(dashboard_id, module_type="twin-view")
    point_key = f"{uuid.uuid4()}:p1"
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        binding_service,
        "locked_node",
        AsyncMock(return_value=(node, dashboard)),
    )
    monkeypatch.setattr(
        binding_service,
        "load_state",
        AsyncMock(return_value=DashboardState(nodes=[node], bindings=[])),
    )
    monkeypatch.setattr(binding_service, "to_binding_out", MagicMock())
    await binding_service.create_binding(
        session,
        node_id=node.id,
        payload=BindingCreateIn(
            field_key="anchorValues[0].value",
            source_kind="opcua",
            node_key=point_key,
        ),
        context=context,
    )
    assert events == [("lock", [point_key]), ("known", [point_key])]


async def test_bug101_replace_layout_locks_point_refs_before_known_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-101: 整树替换在查 known_node_keys 前获取点位咨询锁。"""
    events: list[tuple[str, list[str]]] = []
    context = _recording_context(events)
    dashboard_id = uuid.uuid4()
    dashboard = _make_dashboard(dashboard_id)
    node = _make_node(dashboard_id, module_type="twin-view")
    point_key = f"{uuid.uuid4()}:p1"
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        layout_service,
        "locked_dashboard",
        AsyncMock(return_value=dashboard),
    )
    monkeypatch.setattr(
        layout_service,
        "load_state",
        AsyncMock(return_value=DashboardState(nodes=[], bindings=[])),
    )
    monkeypatch.setattr(
        layout_service,
        "present_dashboard",
        AsyncMock(return_value=MagicMock()),
    )
    monkeypatch.setattr(
        layout_service.binding_crud, "delete_by_ids", AsyncMock()
    )
    monkeypatch.setattr(layout_service.node_crud, "delete_by_ids", AsyncMock())
    await layout_service.replace_layout(
        session,
        dashboard_id=dashboard_id,
        payload=ReplaceLayoutIn(
            expected_version=dashboard.row_version,
            nodes=[
                LayoutNodeIn(
                    id=node.id,
                    module_type="twin-view",
                    x_px=0,
                    y_px=0,
                    width_px=400,
                    height_px=300,
                    bindings=[
                        BindingCreateIn(
                            field_key="anchorValues[0].value",
                            source_kind="opcua",
                            node_key=point_key,
                        )
                    ],
                )
            ],
        ),
        context=context,
    )
    assert events == [("lock", [point_key]), ("known", [point_key])]
