"""覆盖节点局部编辑配置契约校验（edit_values）与空调日增量队列信封（ac_daily_queue）。"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any, cast

import pytest

from lib.errors import ValidationFailed
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.dashboard.schemas.module_type import (
    ConfigFieldOut,
    ConfigOptionOut,
    ModuleDefaultSizeOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.services.edit_values import check_edit
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.hvac.services.ac_daily_queue import (
    ENVELOPE_VERSION,
    build,
    decode,
    publish_daily,
)

NODE_ID = uuid.UUID("00000000-0000-4000-8000-000000000101")


class _StubCatalog:
    def __init__(self, manifest: ModuleTypeOut | None) -> None:
        self._manifest = manifest

    def find(self, _module: str) -> ModuleTypeOut | None:
        return self._manifest

    @staticmethod
    def chrome_key_names() -> set[str]:
        return {"borderRadius", "padding"}


def _manifest() -> ModuleTypeOut:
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
    return NodeEdit(node_id=NODE_ID, set_config=set_config)


def test_check_edit_accepts_valid_payload_and_rejects_missing_manifest() -> (
    None
):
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
    catalog = cast(ModuleCatalog, _StubCatalog(_manifest()))
    with pytest.raises(ValidationFailed):
        check_edit(_edit(bad_config), "kpi-card", catalog)


async def test_ac_daily_queue_build_decode_and_publish() -> None:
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
        async def publish(self, stream: str, payload: dict[str, str]) -> str:
            published.append((stream, payload))
            return f"id-{len(published)}"

    target = StreamGroup(stream="hvac:daily", group="workers", consumer="w-1")
    ids = await publish_daily(
        cast(StreamLike, _FakeStream()), target=target, messages=[msg]
    )
    assert ids == ["id-1"]
    assert published == [("hvac:daily", fields)]
