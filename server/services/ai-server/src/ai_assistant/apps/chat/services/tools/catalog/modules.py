"""提供模块清单的分页名片视图、单模块详情展开与预设读取能力。"""

from typing import Any, cast

from ai_assistant.apps.chat.services.tools.pagination import ToolPage


def brief_of(
    module: dict[str, object], *, has_description: bool = True
) -> dict[str, Any]:
    """生成单个模块的名片摘要。

    Args: module, has_description。
    """
    return {
        **_description_of(module, has_description),
        "type": module.get("type"),
        "name": module.get("display_name"),
        "category": module.get("category"),
        "keywords": module.get("keywords") or [],
        "chrome": module.get("chrome") or "card",
        "default_size": _size_of(module.get("default_size")),
        "slots": [_slot_of(one) for one in _list_of(module.get("bindings"))],
        "config_field_count": len(_list_of(module.get("config_schema"))),
        "is_container": bool(module.get("is_container")),
        "region": module.get("region"),
    }


def catalog_of(
    body: object, keyword: str | None, arguments: dict[str, Any] | None = None
) -> dict[str, Any]:
    """按分类与关键词分页返回模块名片。Args: body, keyword, arguments。"""
    given = arguments or {}
    page = ToolPage.parse(given)
    modules = [_as_body(one) for one in _list_of(_as_body(body).get("modules"))]
    category = given.get("category")
    listed = [
        one
        for one in modules
        if not category or one.get("category") == category
    ]
    matched = _matching(listed, keyword) if keyword else []
    is_narrowed = bool(matched)
    listed = matched if is_narrowed else listed
    shown = page.select(listed)
    return {
        "modules": [
            brief_of(one, has_description=is_narrowed) for one in shown
        ],
        **page.describe(len(listed)),
        "note": (
            "关键词未命中，返回当前分类的名片页；可换词或按next_page继续。"
            if keyword and not matched
            else "按keyword筛选，用next_page继续；选定后用module_type读取详情。"
        ),
    }


def detail_of(body: object, preset_id: str | None) -> dict[str, Any]:
    """展开单个模块详情，或返回指定预设配置。

    Args: body, preset_id。
    """
    module = _as_body(body)
    if preset_id is not None:
        return _preset_of(module, preset_id)
    out: dict[str, Any] = {
        "type": module.get("type"),
        "name": module.get("display_name"),
        "category": module.get("category"),
        **_description_of(module, True),
        "chrome": module.get("chrome") or "card",
        "default_size": _size_of(module.get("default_size")),
        "is_container": bool(module.get("is_container")),
        "region": module.get("region"),
        "config_schema": _list_of(module.get("config_schema")),
        "content_keys": _list_of(module.get("content_keys")),
        "slots": [_slot_of(one) for one in _list_of(module.get("bindings"))],
    }
    seeded = module.get("default_config")
    if isinstance(seeded, dict) and seeded:
        out["default_config"] = seeded
    sub_editor = module.get("sub_editor")
    if isinstance(sub_editor, dict):
        out["sub_editor"] = sub_editor
    presets = _preset_index(module)
    if presets:
        out["presets"] = presets
    out["field_types"] = _list_of(module.get("field_types"))
    out["binding_data_types"] = _list_of(module.get("binding_data_types"))
    out["note"] = _detail_note(module, has_presets=bool(presets))
    return out


def _preset_index(module: dict[str, object]) -> list[dict[str, Any]]:
    """提取模块预设的索引列表。Args: module。"""
    index: list[dict[str, Any]] = []
    for one in _list_of(module.get("config_presets")):
        body = _as_body(one)
        row: dict[str, Any] = {
            "id": body.get("id"),
            "label": body.get("label"),
        }
        hint = body.get("hint")
        if isinstance(hint, str) and hint.strip():
            row["hint"] = hint.strip()
        index.append(row)
    return index


def _preset_of(module: dict[str, object], preset_id: str) -> dict[str, Any]:
    """读取模块下指定预设的完整配置或返回可选索引。Args: module, preset_id。"""
    wanted = preset_id.strip()
    for one in _list_of(module.get("config_presets")):
        body = _as_body(one)
        if body.get("id") != wanted:
            continue
        return {
            "type": module.get("type"),
            "preset": {
                "id": body.get("id"),
                "label": body.get("label"),
                "hint": body.get("hint"),
                "config": body.get("config") or {},
            },
            "note": (
                "把 `config` 里的键**逐键**写进节点配置（一个键一次 "
                "dashboard.set_config，路径就是那个键；`__cardStyle` 下的键"
                "路径是 ['__cardStyle','<键>']）。预设是浅合并：没列出的键"
                "原样保留，不要先清空再写。"
            ),
        }
    return {
        "type": module.get("type"),
        "preset": None,
        "presets": _preset_index(module),
        "note": f"这个模块没有叫 {wanted} 的预设，可选的在 presets 里。",
    }


def _detail_note(module: dict[str, object], *, has_presets: bool) -> str:
    """生成模块详情的配置写入提示。Args: module, has_presets。"""
    parts = [
        "改配置用 dashboard.set_config，`path` 就是 config_schema 里的 `key`"
        "（子字段接在后面，如 ['scale','ticks']）；数组字段增删项用 "
        "dashboard.add_config_item / remove_config_item，别整份重写。",
        "⚠ 每一格该写什么形状的值看 field_types；`default` 是**不落库**的渲染"
        "兜底，配置里没有这个键就是没配过——要恢复缺省是把键删掉（值给 null），"
        "不是写一个你以为的默认值进去。",
        "⚠ 带 `when` 的字段只在条件满足时才生效，且条件是链式的：控制它的那个"
        "字段自己不生效时，它也不生效。",
    ]
    if isinstance(module.get("sub_editor"), dict):
        parts.append(
            "⚠ sub_editor 说的那一段配置由整页子编辑器写入，形状不在清单里——"
            "不要往那个键里写。"
        )
    if has_presets:
        parts.append(
            "要一整套现成观感就别逐个字段凑：带 preset=<id> 再调一次本工具，"
            "拿到那一套的完整配置再写。"
        )
    return " ".join(parts)


def _description_of(
    module: dict[str, object], has_description: bool
) -> dict[str, Any]:
    """按需提取模块说明字段。Args: module, has_description。"""
    given = module.get("description")
    if not has_description or not isinstance(given, str) or not given.strip():
        return {}
    return {"description": given.strip()}


def _matching(
    modules: list[dict[str, object]], keyword: str
) -> list[dict[str, object]]:
    """按关键词筛选匹配的模块列表。Args: modules, keyword。"""
    needle = keyword.strip().lower()
    return [one for one in modules if needle in _searchable(one)]


def _searchable(module: dict[str, object]) -> str:
    """拼装模块用于关键词匹配的小写检索文本。Args: module。"""
    words = module.get("keywords")
    parts = [str(module.get("type")), str(module.get("display_name"))]
    if isinstance(words, list):
        parts.extend(str(word) for word in cast("list[object]", words))
    return " ".join(parts).lower()


def _slot_of(slot: object) -> dict[str, Any]:
    """标准化单个绑定槽的对外描述。Args: slot。"""
    body = _as_body(slot)
    fields = [_sub_slot_of(one) for one in _list_of(body.get("array_fields"))]
    out: dict[str, Any] = {
        "key": body.get("key"),
        "label": body.get("label"),
        "data_type": body.get("data_type"),
        "is_array": bool(body.get("is_array")),
        "array_fields": fields,
    }
    if body.get("is_required"):
        out["is_required"] = True
    if body.get("is_array"):
        out["is_entity_pinned"] = bool(body.get("is_entity_pinned"))
    if body.get("is_time_series"):
        out["is_time_series"] = True
    enum_map = body.get("enum_map")
    if isinstance(enum_map, dict):
        out["enum_map"] = enum_map
    return out


def _sub_slot_of(slot: object) -> dict[str, Any]:
    """标准化数组子槽的对外描述。Args: slot。"""
    return _slot_of(slot)


def _size_of(given: object) -> dict[str, Any]:
    """提取模块尺寸约束字段。Args: given。"""
    body = _as_body(given)
    return {
        key: body[key]
        for key in ("width", "height", "min_width", "min_height")
        if key in body
    }


def _as_body(given: object) -> dict[str, object]:
    """将输入收窄为字符串键字典。Args: given。"""
    if not isinstance(given, dict):
        return {}
    return cast("dict[str, object]", given)


def _list_of(given: object) -> list[object]:
    """将输入收窄为列表。Args: given。"""
    if not isinstance(given, list):
        return []
    return cast("list[object]", given)
