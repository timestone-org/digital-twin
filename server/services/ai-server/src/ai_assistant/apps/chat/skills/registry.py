"""助手技能目录的加载与默认目录获取。"""

from functools import cache
from pathlib import Path

from llmcore.skills import SkillCatalog
from llmcore.skills import load_catalog as load_shared_catalog

BUILTIN_ROOT = Path(__file__).resolve().parent  # 内置技能根目录


def load_catalog(
    extra_directory: Path | None = None, routes_file: Path | None = None
) -> SkillCatalog:
    """加载助手技能目录。Args: extra_directory, routes_file。"""
    return load_shared_catalog(
        BUILTIN_ROOT, extra_directory, routes_file, path_prefix="/ai"
    )


@cache
def default_catalog() -> SkillCatalog:
    """获取默认助手技能目录。"""
    return load_catalog()
