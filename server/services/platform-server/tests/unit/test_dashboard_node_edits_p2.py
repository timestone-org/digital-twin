"""验证节点编辑补丁路径、外观与字段校验、布尔变更检测及非有限数拒绝契约。"""

from __future__ import annotations

import uuid
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import JsonValue, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import attributes
from sqlalchemy.orm.attributes import instance_state

from lib.errors import ValidationFailed
from lib.errors.handlers import register_exception_handlers
from lib.web import ok
from platform_server.apps.dashboard.models import DashboardNode
from platform_server.apps.dashboard.schemas.module_type import (
    ConfigFieldOut,
    ModuleDefaultSizeOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    NodeEdit,
)
from platform_server.apps.dashboard.services import node_edits
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
    check_edit,
)
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
    load_module_catalog,
)


def test_bug095_patch_config_accepts_hyphenated_data_card_part_keys() -> None:
    """校验 patch_config 接受模块清单声明的连字符配置键。"""
    catalog = load_module_catalog()
    node_id = uuid.uuid4()
    updated, delta = apply_config_edit(
        {"parts": [{}]},
        NodeEdit(
            node_id=node_id,
            patch_config={
                "parts[0].tag-text": "运行中",
                "parts[0].label-dot": True,
            },
        ),
        "data-card",
        catalog,
    )
    assert updated["parts"][0]["tag-text"] == "运行中"
    assert updated["parts"][0]["label-dot"] is True
    assert delta["config_json.parts[0].tag-text"]["after"] == "运行中"


@pytest.mark.parametrize(
    ("set_config", "patch_config"),
    [
        ({"__cardStyle": {"borderStyle": 99999}}, {}),
        ({"__cardStyle": {"borderStyle": "NOT_AN_OPTION"}}, {}),
        ({"__cardStyle": {"corners": "yes"}}, {}),
        ({"__cardStyle": {"bg": 123}}, {}),
        ({"__cardStyle": {"radius": True}}, {}),
        ({"__cardStyle": {"titlePadding": [10, 12]}}, {}),
        ({"__cardStyle": {"titlePadding": [10, True, 8]}}, {}),
        ({}, {"__cardStyle.radius": {"evil": [1, 2]}}),
        ({}, {"__cardStyle.borderStyle": "BOGUS"}),
        ({}, {"__cardStyle.titlePadding": "10px"}),
    ],
)
def test_bug102a_card_style_rejects_wrong_types_and_enum_values(
    set_config: dict[str, Any],
    patch_config: dict[str, Any],
) -> None:
    """校验外观配置拒绝非法值类型与未知枚举值。

    Args: set_config, patch_config。
    """
    catalog = load_module_catalog()
    module_type = catalog.modules[0].type
    edit = NodeEdit(
        node_id=uuid.uuid4(),
        set_config=set_config,
        patch_config=patch_config,
    )
    with pytest.raises(ValidationFailed):
        check_edit(edit, module_type, catalog)


def test_bug102a_card_style_accepts_valid_chrome_values() -> None:
    """校验合法的布尔、颜色、枚举、数值与三元数值外观配置均放行。"""
    catalog = load_module_catalog()
    module_type = catalog.modules[0].type
    edit = NodeEdit(
        node_id=uuid.uuid4(),
        set_config={
            "__cardStyle": {
                "corners": True,
                "bg": "#0f172a",
                "borderStyle": "glow",
                "radius": 12,
                "titlePadding": [10, 12, 8],
            }
        },
        patch_config={"__cardStyle.borderStyle": "solid"},
    )
    updated, _ = apply_config_edit({}, edit, module_type, catalog)
    assert updated["__cardStyle"]["borderStyle"] == "solid"
    assert updated["__cardStyle"]["titlePadding"] == [10, 12, 8]


def test_bug102b_image_and_dashboard_ref_require_strings() -> None:
    """校验图片与大屏引用字段拒绝非字符串输入。"""
    catalog = load_module_catalog()
    node_id = uuid.uuid4()
    check_edit(
        NodeEdit(node_id=node_id, set_config={"backgroundImage": "asset:1"}),
        "container",
        catalog,
    )
    bad_values: tuple[JsonValue, ...] = (12345, ["a"], {"bad": 1})
    for bad_value in bad_values:
        with pytest.raises(ValidationFailed):
            check_edit(
                NodeEdit(
                    node_id=node_id, set_config={"backgroundImage": bad_value}
                ),
                "container",
                catalog,
            )

    stub_catalog = ModuleCatalog(
        catalog_version=1,
        modules=(
            ModuleTypeOut(
                type="nav-card",
                display_name="导航",
                category="基础",
                default_size=ModuleDefaultSizeOut(width=100, height=40),
                config_schema=[
                    ConfigFieldOut(
                        key="target", label="目标", type="dashboard-ref"
                    )
                ],
            ),
        ),
    )
    check_edit(
        NodeEdit(node_id=node_id, set_config={"target": "dash-1"}),
        "nav-card",
        stub_catalog,
    )
    with pytest.raises(ValidationFailed):
        check_edit(
            NodeEdit(node_id=node_id, set_config={"target": {"bad": 1}}),
            "nav-card",
            stub_catalog,
        )


@pytest.mark.parametrize(
    ("initial", "is_disabled"),
    [
        (0, False),
        (1, True),
    ],
)
async def test_bug102c_bool_vs_int_config_change_marks_dirty_and_changed(
    monkeypatch: pytest.MonkeyPatch,
    initial: int,
    is_disabled: bool,
) -> None:
    """校验整数与布尔等值切换仍计入变更并标脏配置列。

    Args: monkeypatch, initial, is_disabled。
    """
    catalog = load_module_catalog()
    node_id = uuid.uuid4()
    dashboard_id = uuid.uuid4()
    node = DashboardNode(
        id=node_id,
        dashboard_id=dashboard_id,
        parent_id=None,
        client_key="n1",
        module_type="action-button",
        x_px=0,
        y_px=0,
        width_px=200,
        height_px=100,
        z_index=0,
        is_visible=True,
        config_json={"disabled": initial},
    )
    state = instance_state(node)
    state._commit_all(state.dict)  # pyright: ignore[reportPrivateUsage]

    batch = EditBatch(
        expected_version=1,
        edits=[NodeEdit(node_id=node_id, set_config={"disabled": is_disabled})],
    )
    monkeypatch.setattr(
        node_edits, "edit_targets", AsyncMock(return_value={node_id: node})
    )
    changed = (
        await node_edits._apply_targets(  # pyright: ignore[reportPrivateUsage]
            AsyncMock(spec=AsyncSession), dashboard_id, batch, catalog
        )
    )
    assert changed == [node_id]
    assert node.config_json == {"disabled": is_disabled}
    assert type(node.config_json["disabled"]) is bool
    assert attributes.get_history(node, "config_json").has_changes() is True


@pytest.mark.parametrize(
    "raw_json",
    [
        b'{"expected_version":1,"edits":[{"node_id":"00000000-0000-4000-8000-000000000101","set_config":{"count":NaN}}]}',
        b'{"expected_version":1,"edits":[{"node_id":"00000000-0000-4000-8000-000000000101","set_config":{"count":Infinity}}]}',
        b'{"expected_version":1,"edits":[{"node_id":"00000000-0000-4000-8000-000000000101","patch_config":{"__cardStyle.radius":-Infinity}}]}',
    ],
)
def test_bug112_edit_batch_and_number_reject_non_finite_floats(
    raw_json: bytes,
) -> None:
    """校验编辑批次入参与数值字段校验均拒绝非有限浮点数。

    Args: raw_json。
    """
    with pytest.raises(ValidationError):
        EditBatch.model_validate_json(raw_json)

    app = FastAPI()
    register_exception_handlers(app)

    @app.post("/edits")
    async def endpoint(batch: EditBatch) -> object:
        """返回编辑批次条目数用于测试校验拦截。

        Args: batch。
        """
        return ok({"count": len(batch.edits)})

    response = TestClient(app, raise_server_exceptions=False).post(
        "/edits",
        content=raw_json,
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 400

    catalog = ModuleCatalog(
        catalog_version=1,
        modules=(
            ModuleTypeOut(
                type="meter",
                display_name="仪表",
                category="基础",
                default_size=ModuleDefaultSizeOut(width=100, height=100),
                config_schema=[
                    ConfigFieldOut(
                        key="count", label="数量", type="number", min=0, max=10
                    )
                ],
            ),
        ),
    )
    for bad in (float("nan"), float("inf"), float("-inf")):
        raw_edit = NodeEdit.model_construct(
            node_id=uuid.uuid4(),
            set_config={"count": bad},
            patch_config={},
        )
        with pytest.raises(ValidationFailed):
            check_edit(raw_edit, "meter", catalog)
