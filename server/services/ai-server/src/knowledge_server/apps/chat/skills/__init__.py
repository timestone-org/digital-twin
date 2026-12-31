"""提供知识库对话固定标准技能目录的加载入口。"""

from functools import cache
from pathlib import Path

from llmcore.skills import SkillCatalog
from llmcore.skills import load_catalog as load_shared_catalog

ROOT = Path(__file__).resolve().parent  # 内置技能目录根路径


def load_catalog(extra_directory: Path | None = None) -> SkillCatalog:
    """加载内置技能目录并可选合并扩展目录。

    Args: extra_directory。
    """
    return load_shared_catalog(
        ROOT, extra_directory, should_include_routes=False
    )


@cache
def default_catalog() -> SkillCatalog:
    """获取默认的内置技能目录。"""
    return load_catalog()
