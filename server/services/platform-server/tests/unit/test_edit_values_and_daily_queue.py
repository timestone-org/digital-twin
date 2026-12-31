"""覆盖节点局部编辑配置契约校验（edit_values）与空调日增量队列信封（ac_daily_queue）。"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any, cast

import pytest

from lib.errors import ValidationFailed
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.dashboard.schemas.module_type import (
    ChromeKeyOut,
    ConfigFieldOut,
    ConfigOptionOut,
    ModuleDefaultSizeOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
    check_edit,
)
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
    load_module_catalog,
)
from platform_server.apps.hvac.services.ac_daily_queue import (
    ENVELOPE_VERSION,
    build,
    decode,
    publish_daily,
)

NODE_ID = uuid.UUID("00000000-0000-4000-8000-000000000101")  # 测试节点标识


class _StubCatalog:
    """提供固定模块清单的目录测试桩。"""

    def __init__(self, manifest: ModuleTypeOut | None) -> None:
        """初始化目录桩并保存模块清单。Args: manifest。"""
        self._manifest = manifest

    def find(self, _module: str) -> ModuleTypeOut | None:
        """返回预设模块清单。Args: _module。"""
        return self._manifest

    @staticmethod
    def chrome_key_names() -> set[str]:
        """返回支持的外框样式键集合。"""
        return {"borderRadius", "padding"}

    @staticmethod
    def chrome_key(key: str) -> ChromeKeyOut | None:
        """返回指定外框样式键的定义。Args: key。"""
        if key in {"borderRadius", "padding"}:
            return ChromeKeyOut(key=key, type="number")
        return None


def _manifest() -> ModuleTypeOut:
    """构造覆盖多种字段类型的测试模块清单。"""
    return ModuleTypeOut(
        type="kpi-card",
        display_name="指标卡",
        category="基础",
        default_size=ModuleDefaultSizeOut(width=200, height=120),
        config_schema=[
            ConfigFieldOut(
                key="mode",
                label="模式",
                type="enum",
                options=[ConfigOptionOut(value="a", label="A")],
            ),
            ConfigFieldOut(key="flag", label="开关", type="boolean"),
            ConfigFieldOut(key="title", label="标题", type="string"),
            ConfigFieldOut(
                key="count", label="数量", type="number", min=1, max=10
            ),
            ConfigFieldOut(key="style", label="样式", type="style"),
            ConfigFieldOut(
                key="nested",
                label="嵌套",
                type="object",
                fields=[
                    ConfigFieldOut(key="inner", label="内层", type="string"),
                ],
            ),
            ConfigFieldOut(
                key="rows",
                label="行",
                type="array",
                min_items=1,
                max_items=2,
                item_schema=[
                    ConfigFieldOut(key="label", label="名称", type="string"),
                ],
            ),
        ],
    )


def _edit(set_config: dict[str, Any]) -> NodeEdit:
    """构造仅含整包配置更新的节点编辑对象。Args: set_config。"""
    return NodeEdit(node_id=NODE_ID, set_config=set_config)


def test_check_edit_accepts_valid_payload_and_rejects_missing_manifest() -> (
    None
):
    """验证配置校验接受合法载荷并拒绝缺失模块清单。"""
    catalog = cast(ModuleCatalog, _StubCatalog(_manifest()))
    check_edit(
        _edit(
            {
                "__cardStyle": {"borderRadius": 8},
                "mode": "a",
                "flag": True,
                "title": "温度",
                "count": 5,
                "style": {"color": "#fff"},
                "nested": {"inner": "ok"},
                "rows": [{"label": "r1"}],
            }
        ),
        "kpi-card",
        catalog,
    )

    missing = cast(ModuleCatalog, _StubCatalog(None))
    with pytest.raises(ValidationFailed):
        check_edit(_edit({"title": "x"}), "unknown", missing)


@pytest.mark.parametrize(
    "bad_config",
    [
        {"__cardStyle": "bad"},
        {"__cardStyle": {"unknownKey": 1}},
        {"mystery": 1},
        {"mode": "z"},
        {"flag": "yes"},
        {"title": 123},
        {"count": True},
        {"count": "5"},
        {"count": 0},
        {"count": 99},
        {"style": "not-obj"},
        {"nested": "not-obj"},
        {"nested": {"inner": 1}},
        {"rows": "not-list"},
        {"rows": []},
        {"rows": [{"label": "a"}, {"label": "b"}, {"label": "c"}]},
        {"rows": ["not-obj"]},
        {"rows": [{"label": 1}]},
    ],
)
def test_check_edit_rejects_contract_violations(
    bad_config: dict[str, Any],
) -> None:
    """验证配置校验拒绝各类契约违规字段。Args: bad_config。"""
    catalog = cast(ModuleCatalog, _StubCatalog(_manifest()))
    with pytest.raises(ValidationFailed):
        check_edit(_edit(bad_config), "kpi-card", catalog)


def test_apply_config_edit_patches_nested_and_array_paths() -> None:
    """验证局部配置编辑正确更新嵌套字段、数组项与外框样式。"""
    catalog = cast(ModuleCatalog, _StubCatalog(_manifest()))
    original: dict[str, Any] = {
        "__label": "保留标签",
        "title": "旧标题",
        "rows": [{"label": "第1行"}, {"label": "第2行"}],
    }
    edit = NodeEdit(
        node_id=NODE_ID,
        set_config={"title": "新标题"},
        patch_config={
            "rows[0].label": "改后第1行",
            "nested.inner": "嵌套写入",
            "__cardStyle.borderRadius": 12,
        },
    )
    updated, delta = apply_config_edit(original, edit, "kpi-card", catalog)
    assert original["rows"][0]["label"] == "第1行"
    assert updated["__label"] == "保留标签"
    assert updated["title"] == "新标题"
    assert updated["rows"] == [{"label": "改后第1行"}, {"label": "第2行"}]
    assert updated["nested"] == {"inner": "嵌套写入"}
    assert updated["__cardStyle"] == {"borderRadius": 12}
    assert delta["config_json.rows[0].label"] == {
        "wasSet": True,
        "before": "第1行",
        "after": "改后第1行",
    }
    assert delta["config_json.nested.inner"] == {
        "wasSet": False,
        "before": None,
        "after": "嵌套写入",
    }

    replace_item = NodeEdit(
        node_id=NODE_ID,
        patch_config={
            "rows[1]": {"label": "整项替换"},
            "__cardStyle": {"padding": 4},
        },
    )
    replaced, item_delta = apply_config_edit(
        updated, replace_item, "kpi-card", catalog
    )
    assert replaced["rows"][1] == {"label": "整项替换"}
    assert replaced["__cardStyle"] == {"padding": 4}
    assert item_delta["config_json.rows[1]"]["before"] == {"label": "第2行"}


def test_apply_config_edit_patches_info_card_item_fields() -> None:
    """验证信息卡配置编辑仅更新目标条目字段。"""
    catalog = load_module_catalog()
    original: dict[str, Any] = {
        "__label": "1号空压机",
        "items": [
            {
                "label": "",
                "valueKind": "boolean",
                "trueText": "▶ 运行",
                "falseText": "■ 停机",
                "precision": 0,
                "unit": "",
            },
            {
                "label": "",
                "color": "#73edff",
                "valueKind": "number",
                "precision": 2,
                "unit": "MPa",
            },
        ],
    }
    edit = NodeEdit(
        node_id=NODE_ID,
        patch_config={
            "items[0].color": "var(--state-success)",
            "items[0].falseText": "已停机",
        },
    )
    updated, delta = apply_config_edit(original, edit, "info-card", catalog)
    assert updated["items"][0]["color"] == "var(--state-success)"
    assert updated["items"][0]["falseText"] == "已停机"
    assert updated["items"][0]["trueText"] == "▶ 运行"
    assert updated["items"][1] == original["items"][1]
    assert delta["config_json.items[0].color"]["wasSet"] is False
    assert delta["config_json.items[0].falseText"]["wasSet"] is True


@pytest.mark.parametrize(
    ("current", "bad_patch"),
    [
        ({}, {"": "x"}),
        ({}, {" rows[0].label ": "x"}),
        ({}, {"rows[].label": "x"}),
        ({}, {"rows[-1].label": "x"}),
        ({}, {"unknown": "x"}),
        ({}, {"title[0]": "x"}),
        ({}, {"title.sub": "x"}),
        ({}, {"title[0].sub": "x"}),
        ({}, {"rows[0]": "not-dict"}),
        ({}, {"rows[0].label": 123}),
        ({}, {"rows[0].unknown": "x"}),
        ({}, {"__cardStyle[0]": {}}),
        ({}, {"__cardStyle.unknown": 1}),
        ({}, {"__cardStyle.borderRadius.deep": 1}),
        ({}, {"rows[0].label": "缺数组"}),
        ({"rows": []}, {"rows[0].label": "越界"}),
        ({"rows": ["not-dict"]}, {"rows[0].label": "非对象项"}),
        ({"nested": "not-dict"}, {"nested.inner": "非对象段"}),
        ({"rows": [{"label": "a"}]}, {"rows[5]": {"label": "越界替换"}}),
    ],
)
def test_apply_config_edit_rejects_invalid_patch_paths_and_targets(
    current: dict[str, Any], bad_patch: dict[str, Any]
) -> None:
    """验证局部编辑拒绝非法路径与不匹配目标。Args: current, bad_patch。"""
    catalog = cast(ModuleCatalog, _StubCatalog(_manifest()))
    edit = NodeEdit(node_id=NODE_ID, patch_config=bad_patch)
    with pytest.raises(ValidationFailed):
        apply_config_edit(current, edit, "kpi-card", catalog)


async def test_ac_daily_queue_build_decode_and_publish() -> None:
    """验证空调日增量队列消息构建、解码校验与发布行为。"""
    room_id = uuid.uuid4()
    day = date(2026, 4, 15)
    msg = build(room_id, day)
    fields = msg.to_fields()
    assert decode(fields) == msg

    assert decode({**fields, "envelope_version": "999"}) is None
    assert decode({**fields, "room_id": ""}) is None
    assert decode({**fields, "room_id": "not-a-uuid"}) is None
    assert decode({**fields, "business_date": "bad-date"}) is None
    assert decode({**fields, "traceparent": ""}) is None
    assert fields["envelope_version"] == ENVELOPE_VERSION

    published: list[tuple[str, dict[str, str]]] = []

    class _FakeStream:
        """记录发布消息并返回递增编号的流测试桩。"""

        async def publish(self, stream: str, payload: dict[str, str]) -> str:
            """记录待发布消息并返回模拟标识。Args: stream, payload。"""
            published.append((stream, payload))
            return f"id-{len(published)}"

    target = StreamGroup(stream="hvac:daily", group="workers", consumer="w-1")
    ids = await publish_daily(
        cast(StreamLike, _FakeStream()), target=target, messages=[msg]
    )
    assert ids == ["id-1"]
    assert published == [("hvac:daily", fields)]
