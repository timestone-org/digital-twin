"""内置模板静态目录的后端检索、分类与分页。"""

from dataclasses import dataclass

from lib.web import Page, PageParams
from platform_server.apps.modeling.builtin_template_catalog import (
    BUILTIN_TEMPLATE_CATALOG,
)
from platform_server.apps.modeling.schemas.builtin_template import (
    BuiltinModelingTemplateOut,
    BuiltinTemplateFilter,
)


@dataclass(frozen=True)
class _IndexedTemplate:
    """封装单个内置模板的只读出参模型与检索文本。"""

    item: BuiltinModelingTemplateOut
    search_text: str


_TEMPLATES: tuple[_IndexedTemplate, ...] = tuple(  # 预构建内置模板索引
    _IndexedTemplate(
        item=BuiltinModelingTemplateOut.model_validate(
            {"key": key, "label": label, "hint": hint, "category": kind}
        ),
        search_text=f"{label} {hint}".casefold(),
    )
    for key, label, hint, kind in BUILTIN_TEMPLATE_CATALOG
)


def list_templates(
    page: PageParams, keyword: str | None, category: BuiltinTemplateFilter
) -> Page[BuiltinModelingTemplateOut]:
    """按关键词与分类检索并分页返回内置模板列表。

    Args: page, keyword, category。
    """
    word = (keyword or "").casefold()
    selected = [
        entry.item
        for entry in _TEMPLATES
        if (
            category == "all"
            or (entry.item.key != "blank" and entry.item.category == category)
        )
        and word in entry.search_text
    ]
    return Page(
        items=selected[page.offset : page.offset + page.size],
        page=page.page,
        size=page.size,
        total=len(selected),
    )
