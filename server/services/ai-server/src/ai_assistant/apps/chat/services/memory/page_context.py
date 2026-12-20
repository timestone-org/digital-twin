"""提供页面上下文路径提取与快照脱敏能力。"""

from typing import Any, cast

from ai_assistant.apps.chat.skills.routing import page_path


def path_of(context: dict[str, Any] | None) -> str | None:
    """从上下文中提取规范化的页面路径。Args: context。"""
    if context is None or "page" not in context:
        return None
    page: object = context["page"]
    if not isinstance(page, dict):
        return ""
    return page_path(cast("dict[str, object]", page).get("path")) or ""


def snapshot_of(
    context: dict[str, Any] | None, label: str
) -> dict[str, Any] | None:
    """构建仅含受控页面路径与标签的上下文快照。Args: context, label。"""
    if context is None and not label:
        return None
    result = dict(context or {})
    path = path_of(context)
    if path is not None or label:
        result["page"] = {"path": path or "", "label": label[:64]}
    return result
