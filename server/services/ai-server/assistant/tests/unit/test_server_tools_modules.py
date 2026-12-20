"""验证模块清单工具的列表摘要、详情展开与预设查询契约。"""

from collections.abc import Callable

import httpx

from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.upstream import PlatformClient

Handler = Callable[[httpx.Request], httpx.Response]

HEADERS = {"X-Auth-User-Id": "u1", "X-Auth-Sig": "s1"}  # 测试用鉴权请求头


def _tools(handler: Handler) -> ServerTools:
    """构造绑定模拟传输层的服务端工具调用器。

    Args: handler。
    """
    client = PlatformClient(base_url="http://platform.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(handler))
    return ServerTools(platform=client, headers=dict(HEADERS))


def _catalog(modules: list[dict[str, object]]) -> Handler:
    """构造返回模块目录列表的模拟处理器。

    Args: modules。
    """

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回包含版本与模块列表的模拟响应。

        Args: _request。
        """
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": {"catalog_version": 1, "modules": modules},
            },
        )

    return handler


def _module(module_type: str, name: str) -> dict[str, object]:
    """构造单个模块目录项样本。

    Args: module_type, name。
    """
    return {
        "type": module_type,
        "display_name": name,
        "category": "数据",
        "keywords": [module_type, "shuzhi"],
        "chrome": "card",
        "default_size": {"width": 320, "height": 160, "min_width": 80},
        "config_schema": [{"key": "title"}, {"key": "unit"}],
        "bindings": [
            {
                "key": "itemValues",
                "label": "读数",
                "data_type": "number",
                "is_array": True,
                "is_entity_pinned": True,
                "array_fields": [
                    {"key": "value", "label": "值", "data_type": "number"},
                    {"key": "time", "label": "时刻", "data_type": "string"},
                ],
            }
        ],
    }


_LEGENDS: dict[str, object] = {  # 模拟模块详情返回的类型图例
    "field_types": [
        {"type": "enum", "doc": "下拉单选，值必须逐字等于 options[].value。"},
        {"type": "boolean", "doc": "开关，只认真正的 true / false。"},
    ],
    "binding_data_types": [
        {"type": "number", "doc": "数值。状态码这类数字编码也走这一档。"}
    ],
}


def _detail(module_type: str, name: str) -> dict[str, object]:
    """构造模块详情响应样本。

    Args: module_type, name。
    """
    module = _module(module_type, name)
    module["config_presets"] = [
        {
            "id": "compact",
            "label": "紧凑",
            "hint": "小字号 + 窄间距。",
            "config": {"title": "", "unit": "kW", "__cardStyle": {"pad": 4}},
        }
    ]
    module["sub_editor"] = {
        "config_key": "twin",
        "route_name": "twin-editor",
        "label": "打开孪生编辑器",
    }
    module["default_config"] = {"__cardStyle": {"corners": False}}
    return {**module, **_LEGENDS}


def _detail_handler(module_type: str, name: str) -> Handler:
    """构造返回指定模块详情的模拟处理器。

    Args: module_type, name。
    """

    def handler(request: httpx.Request) -> httpx.Response:
        """校验模块路径并返回对应详情响应。

        Args: request。
        """
        assert request.url.path.endswith(f"/{module_type}")
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "trace_id": "t",
                "data": _detail(module_type, name),
            },
        )

    return handler


async def test_the_module_list_gives_cards_not_config_fields() -> None:
    """验证模块列表返回摘要名片与槽位结构而不展开完整配置表。"""
    tools = _tools(_catalog([_module("info-card", "信息卡片")]))
    got = await tools("modules.catalog", {})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    card = modules[0]
    assert "config_schema" not in card
    assert card["config_field_count"] == 2
    assert [
        (one["key"], one["data_type"])
        for one in card["slots"][0]["array_fields"]
    ] == [("value", "number"), ("time", "string")]
    assert card["slots"][0]["is_entity_pinned"] is True


async def test_the_card_says_whether_it_holds_children() -> None:
    """验证模块名片会标明是否支持容纳子节点。"""
    holder = _module("container", "容器")
    holder["is_container"] = True
    holder["region"] = None
    tools = _tools(_catalog([holder]))

    got = await tools("modules.catalog", {})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert modules[0]["is_container"] is True


async def test_a_pinned_module_says_which_region_it_lives_in() -> None:
    """验证固定区域模块会在名片中标明所属区域。"""
    header = _module("header", "页头")
    header["region"] = "header"
    tools = _tools(_catalog([header]))

    got = await tools("modules.catalog", {})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert modules[0]["region"] == "header"


async def test_naming_a_module_type_pulls_its_full_schema() -> None:
    """验证指定模块类型后会返回其完整配置字段定义。"""
    got = await _tools(_detail_handler("info-card", "信息卡片"))(
        "modules.catalog", {"module_type": "info-card"}
    )
    assert isinstance(got, dict)
    assert got["config_schema"] == [{"key": "title"}, {"key": "unit"}]


async def test_the_expansion_carries_the_type_legends() -> None:
    """验证模块详情展开时会附带字段类型与绑定类型图例。"""
    got = await _tools(_detail_handler("info-card", "信息卡片"))(
        "modules.catalog", {"module_type": "info-card"}
    )
    assert isinstance(got, dict)
    kinds = {row["type"] for row in got["field_types"]}
    assert kinds == {"enum", "boolean"}
    assert [row["type"] for row in got["binding_data_types"]] == ["number"]


async def test_the_expansion_lists_presets_without_their_values() -> None:
    """验证模块详情默认仅列出预设索引而不展开预设配置体。"""
    got = await _tools(_detail_handler("info-card", "信息卡片"))(
        "modules.catalog", {"module_type": "info-card"}
    )
    assert isinstance(got, dict)
    assert got["presets"] == [
        {"id": "compact", "label": "紧凑", "hint": "小字号 + 窄间距。"}
    ]
    assert "config" not in got["presets"][0]
    assert "preset=" in got["note"]


async def test_naming_a_preset_pulls_that_one_whole_config() -> None:
    """验证指定预设标识后会返回该预设的完整配置及说明。"""
    got = await _tools(_detail_handler("info-card", "信息卡片"))(
        "modules.catalog", {"module_type": "info-card", "preset": "compact"}
    )
    assert isinstance(got, dict)
    preset = got["preset"]
    assert isinstance(preset, dict)
    assert preset["config"]["unit"] == "kW"
    assert "__cardStyle" in preset["config"]
    assert "浅合并" in got["note"]


async def test_an_unknown_preset_id_answers_with_the_menu() -> None:
    """验证指定不存在的预设标识时返回空预设并附带可选清单。"""
    got = await _tools(_detail_handler("info-card", "信息卡片"))(
        "modules.catalog", {"module_type": "info-card", "preset": "没有这个"}
    )
    assert isinstance(got, dict)
    assert got["preset"] is None
    assert [one["id"] for one in got["presets"]] == ["compact"]


async def test_the_expansion_flags_the_segment_a_sub_editor_owns() -> None:
    """验证模块详情会标注由子编辑器托管的配置段。"""
    got = await _tools(_detail_handler("twin-view", "数字孪生"))(
        "modules.catalog", {"module_type": "twin-view"}
    )
    assert isinstance(got, dict)
    assert got["sub_editor"]["config_key"] == "twin"
    assert "sub_editor" in got["note"]


async def test_the_expansion_carries_the_seeded_factory_config() -> None:
    """验证模块详情会包含默认出厂配置字段。"""
    got = await _tools(_detail_handler("info-card", "信息卡片"))(
        "modules.catalog", {"module_type": "info-card"}
    )
    assert isinstance(got, dict)
    assert got["default_config"] == {"__cardStyle": {"corners": False}}


async def test_the_keyword_filters_by_chinese_name_and_alias() -> None:
    """验证关键词可按模块中文名与别名筛选结果。"""
    tools = _tools(
        _catalog(
            [
                _module("info-card", "信息卡片"),
                _module("text-block", "文本块"),
            ]
        )
    )
    got = await tools("modules.catalog", {"keyword": "文本"})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert [one["type"] for one in modules] == ["text-block"]


async def test_a_keyword_that_matches_nothing_still_lists_everything() -> None:
    """验证关键词无匹配时仍回退返回全部模块名片。"""
    tools = _tools(_catalog([_module("info-card", "信息卡片")]))
    got = await tools("modules.catalog", {"keyword": "毫不相干"})
    assert isinstance(got, dict)
    assert len(got["modules"]) == 1


def _described(module_type: str, name: str, said: str) -> dict[str, object]:
    """构造附带用途说明的模块样本。

    Args: module_type, name, said。
    """
    body = _module(module_type, name)
    body["description"] = said
    return body


async def test_a_narrowed_card_says_what_the_module_is_for() -> None:
    """验证按关键词筛选后的模块名片会附带用途说明。"""
    tools = _tools(
        _catalog(
            [
                _described("info-card", "信息卡片", "一块摆 1..N 个读数。"),
                _described("text-block", "文本块", "一段死文字。"),
            ]
        )
    )

    got = await tools("modules.catalog", {"keyword": "信息卡片"})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert modules[0]["description"] == "一块摆 1..N 个读数。"


async def test_the_whole_table_stays_lean_and_says_where_to_get_more() -> None:
    """验证全量模块列表不附带用途说明并提示可用关键词缩小范围。"""
    tools = _tools(
        _catalog(
            [
                _described("info-card", "信息卡片", "一块摆 1..N 个读数。"),
                _described("text-block", "文本块", "一段死文字。"),
            ]
        )
    )

    got = await tools("modules.catalog", {})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert all("description" not in one for one in modules)
    assert "keyword" in str(got["note"])


async def test_a_module_without_keywords_is_still_searchable_by_name() -> None:
    """验证缺失别名关键词列表的模块仍可按名称检索。"""
    bare = _module("info-card", "信息卡片")
    bare["keywords"] = None
    tools = _tools(_catalog([bare]))

    got = await tools("modules.catalog", {"keyword": "信息卡片"})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert modules[0]["type"] == "info-card"


async def test_a_module_without_a_description_gets_none_invented() -> None:
    """验证缺失说明的模块不会被补造默认描述字段。"""
    tools = _tools(_catalog([_module("info-card", "信息卡片")]))

    got = await tools("modules.catalog", {"keyword": "信息卡片"})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    assert "description" not in modules[0]


async def test_a_card_carries_every_flag_that_changes_how_a_slot_is_fed() -> (
    None
):
    """验证模块名片会保留必绑、时序与枚举映射等槽位标记。"""
    module = _module("info-list", "信息列表")
    module["bindings"] = [
        {
            "key": "trend",
            "label": "趋势",
            "data_type": "number",
            "is_required": True,
            "is_time_series": True,
        },
        {
            "key": "state",
            "label": "状态",
            "data_type": "enum",
            "enum_map": {"0": "离线", "1": "运行"},
        },
    ]
    got = await _tools(_catalog([module]))("modules.catalog", {})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)
    trend, state = modules[0]["slots"]

    assert trend["is_required"] is True
    assert trend["is_time_series"] is True
    assert "is_entity_pinned" not in trend
    assert state["enum_map"] == {"0": "离线", "1": "运行"}


async def test_a_sub_slot_without_a_type_is_listed_by_key_alone() -> None:
    """验证缺失子槽类型时保留键名并将类型置空。"""
    module = _module("info-card", "信息卡片")
    module["bindings"] = [
        {
            "key": "itemValues",
            "label": "读数",
            "data_type": "number",
            "is_array": True,
            "array_fields": [{"key": "value", "label": "值"}],
        }
    ]
    got = await _tools(_catalog([module]))("modules.catalog", {})
    assert isinstance(got, dict)
    modules = got["modules"]
    assert isinstance(modules, list)

    assert modules[0]["slots"][0]["array_fields"][0]["key"] == "value"
    assert modules[0]["slots"][0]["array_fields"][0]["data_type"] is None
