"""助手页面路径的归一化与匹配规则编译。"""

import re

from llmcore.skills.routing import RouteBinding
from llmcore.skills.routing import compile_path as compile_shared_path
from llmcore.skills.routing import page_path as shared_page_path


def page_path(given: object) -> str | None:
    """规范化助手页面路径。Args: given。"""
    return shared_page_path(given, prefix="/ai")


def compile_path(path: str) -> re.Pattern[str]:
    """编译助手页面路径匹配模式。Args: path。"""
    return compile_shared_path(path, prefix="/ai")


__all__ = ["RouteBinding", "compile_path", "page_path"]
