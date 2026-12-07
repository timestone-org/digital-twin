"""搜索操作、模块、工具及常用业务说法。"""

from typing import Any

ALIASES = {
    "bindings.create_binding": ("绑点", "绑定点位", "接入数据"),
    "bindings.list_bindings": ("绑点", "查看绑定"),
    "design.update_dashboard": ("修改大屏标题", "大屏名称", "重命名大屏"),
    "design.apply_node_edits": (
        "修改大屏标题",
        "修改画布文字",
        "改样式",
        "批量修改",
        "布局",
        "保存候选",
    ),
    "design.read_node_outline": (
        "布局",
        "找节点",
        "右下图",
        "大屏结构",
        "按位置查找",
    ),
    "design.read_edit_receipt": ("回包丢失", "核对写入", "恢复", "回执"),
    "publication.unpublish_dashboard": ("撤回发布", "下线大屏", "取消公开"),
    "publication.validate_dashboard": ("预检", "自检", "验证配置"),
}
MODULE_ALIASES = {
    "trend-chart": ("折线图", "时序曲线"),
    "category-combo-chart": ("折线图", "双轴图", "分组柱图"),
    "text-block": ("修改大屏标题", "修改画布文字", "标题文字"),
}
TOOL_ALIASES = {
    "dashboard_preview": ("截图", "预览", "区域截图", "遮挡", "预检", "试改"),
    "platform_describe": (
        "模块手册",
        "节点手册",
        "模块参数",
        "使用方法",
        "配置字段",
    ),
}


def matches(query: str, terms: list[str]) -> bool:
    needle = "".join(query.casefold().split())
    return any(needle in "".join(t.casefold().split()) for t in terms)


def extras(
    query: str, group: str, modules: list[dict[str, Any]]
) -> dict[str, object]:
    hits = [
        {
            "module_type": m["type"],
            "name": m["display_name"],
            "usage": m["description"],
            "nextCall": {
                "name": "platform_describe",
                "arguments": {"module_type": m["type"]},
            },
        }
        for m in modules
        if matches(
            query,
            [
                m["type"],
                m["display_name"],
                m.get("category") or "",
                *(m.get("keywords") or []),
                *MODULE_ALIASES.get(m["type"], ()),
            ],
        )
    ]
    tools = [
        {
            "name": t,
            "matches": names,
            "nextCall": {
                "name": t,
                "arguments": (
                    {"dashboard_id": "<大屏 UUID>"}
                    if t == "dashboard_preview"
                    else {"module_type": "<模块类型>"}
                ),
            },
        }
        for t, names in TOOL_ALIASES.items()
        if matches(query, [t, *names])
    ]
    return {
        "modules": hits if group in {"", "modules"} else [],
        "tools": tools if group in {"", "tools"} else [],
    }
