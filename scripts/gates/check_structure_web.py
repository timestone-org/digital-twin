#!/usr/bin/env python3
"""前端目录结构与布局规范检查闸。

校验测试目录隔离、包与应用壳边界、导出桶文件约束、页面目录结构及包命名约定。
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from _report import (
    ROOT,
    TS,
    Violation,
    at,
    iter_files,
    main,
    read,
    strip_ts_comments,
    web_members,
)

WEB = ROOT / "web"  # 前端工作区根目录。
PACKAGES = WEB / "packages"  # 前端共享包根目录。
APP = WEB / "app"  # 前端应用壳根目录。

SCRIPT = frozenset({".ts", ".tsx"})  # 页面脚本扩展名集合。
# 测试文件名匹配模式。
TEST_SUFFIX = re.compile(r"\.(test|spec)\.[cm]?[jt]sx?$")
# 包内部深链导入模式。
DEEP_LINK = re.compile(r"""from\s+['"]@dt/[a-z-]+/src/""")
APP_IMPORT = re.compile(r"""from\s+['"](@/|.*\bapp/src/)""")  # 应用壳导入模式。
# 测试目录导入模式。
TESTING_IMPORT = re.compile(r"""from\s+['"][^'"]*src/testing""")
PAGE_DIR = re.compile(r"[A-Z][A-Za-z0-9]*")  # 页面目录大驼峰命名模式。


def _sources(root: Path) -> list[Path]:
    """列出指定目录下的全部前端源码与脚本文件。

    Args: root。
    """
    return list(iter_files(root, TS | frozenset({".js"})))


def check_no_tests_beside_sources() -> list[Violation]:
    """检查源码目录下是否混放了测试文件。"""
    return [
        Violation(
            "测试不许与源码同目录",
            at(path),
            "移到本成员的 tests/ 下，目录镜像 src/",
        )
        for member in web_members()
        for path in _sources(member / "src")
        if TEST_SUFFIX.search(path.name)
    ]


def check_tests_mirror_sources() -> list[Violation]:
    """检查测试目录下是否混放了非测试源码文件。"""
    return [
        Violation(
            "tests/ 下只放测试文件",
            at(path),
            "共用夹具放 src/testing/，被测代码放 src/",
        )
        for member in web_members()
        for path in _sources(member / "tests")
        if not TEST_SUFFIX.search(path.name) and path.name != "setup.ts"
    ]


def check_packages_do_not_import_app() -> list[Violation]:
    """检查共享包是否反向依赖前端应用壳。"""
    return [
        Violation("packages/* 不许依赖 app/", at(path), "@/ 或 app/src")
        for package in _packages()
        for path in _sources(package)
        if APP_IMPORT.search(read(path))
    ]


def _packages() -> list[Path]:
    """列出前端工作区中的全部共享包目录。"""
    if not PACKAGES.is_dir():
        return []
    return sorted(path for path in PACKAGES.iterdir() if path.is_dir())


def check_no_deep_links() -> list[Violation]:
    """检查是否存在绕过包公开入口的深链导入。"""
    found: list[Violation] = []
    for member in web_members():
        for path in _sources(member):
            match = DEEP_LINK.search(read(path))
            if match is not None:
                found.append(
                    Violation("不许深链包内部路径", at(path), match.group(0))
                )
    return found


def check_production_avoids_testing_dir() -> list[Violation]:
    """检查生产源码是否引用测试辅助目录。"""
    return [
        Violation("生产代码不许引用 src/testing", at(path), "src/testing")
        for member in web_members()
        for path in _sources(member / "src")
        if "testing" not in path.parts and TESTING_IMPORT.search(read(path))
    ]


def check_barrels_only_reexport() -> list[Violation]:
    """检查共享包公开入口文件是否仅包含导出与导入语句。"""
    found: list[Violation] = []
    for package in _packages():
        barrel = package / "src" / "index.ts"
        if barrel.is_file():
            found.extend(_non_reexport_statements(barrel))
    return found


def _non_reexport_statements(path: Path) -> list[Violation]:
    """查找入口文件中不属于导入或导出的顶层语句。

    Args: path。
    """
    found: list[Violation] = []
    depth = 0
    for number, raw in enumerate(
        strip_ts_comments(read(path)).splitlines(), start=1
    ):
        line = raw.strip()
        if depth == 0 and line and not line.startswith(("export", "import")):
            found.append(
                Violation(
                    "桶文件只允许 export 语句", at(path, number), line[:40]
                )
            )
        depth += line.count("{") + line.count("(")
        depth -= line.count("}") + line.count(")")
        depth = max(depth, 0)
    return found


def check_page_directories() -> list[Violation]:
    """检查页面目录命名与主组件及私有组件放置规范。"""
    pages = APP / "src" / "pages"
    return _check_page_dir(pages) if pages.is_dir() else []


def _check_page_dir(parent: Path) -> list[Violation]:
    """校验页面目录及其子分组目录结构。

    Args: parent。
    """
    found: list[Violation] = []
    for entry in sorted(parent.iterdir()):
        if entry.name in {"components", "scripts"}:
            continue
        if not entry.is_dir():
            found.append(
                Violation("pages/ 下只放页面目录", at(entry), entry.name)
            )
            continue
        if not PAGE_DIR.fullmatch(entry.name):
            found.append(
                Violation("页面目录名必须是 PascalCase", at(entry), entry.name)
            )
        if (entry / "index.vue").is_file():
            found.extend(_check_leaf_page(entry))
        else:
            found.extend(_check_page_dir(entry))
    return found


def _check_leaf_page(page: Path) -> list[Violation]:
    """检查叶子页面根目录下是否存在多余的组件文件。

    Args: page。
    """
    return [
        Violation("页面私有组件放本目录的 components/", at(extra), extra.name)
        for extra in sorted(page.glob("*.vue"))
        if extra.name != "index.vue"
    ]


def check_page_scripts_in_one_dir() -> list[Violation]:
    """检查页面及分组目录的脚本文件是否集中放在专属 scripts 目录。"""
    pages = APP / "src" / "pages"
    if not pages.is_dir():
        return []
    return [
        Violation("页面脚本放本目录的 scripts/", at(path), path.name)
        for owner in _page_owners(pages)
        for path in _owned_scripts(owner)
        if path.parent != owner / "scripts"
    ]


def _page_owners(parent: Path) -> list[Path]:
    """收集页面目录及其下所有子页面与分组目录。

    Args: parent。
    """
    owners: list[Path] = []
    for entry in sorted(parent.iterdir()):
        if not entry.is_dir() or entry.name in {"components", "scripts"}:
            continue
        owners.append(entry)
        if not (entry / "index.vue").is_file():
            owners.extend(_page_owners(entry))
    return owners


def _owned_scripts(owner: Path) -> list[Path]:
    """列出归属于指定页面或分组目录的脚本文件。

    Args: owner。
    """
    nested = _page_owners(owner) if not (owner / "index.vue").is_file() else []
    return [
        path
        for path in sorted(iter_files(owner, SCRIPT))
        if not any(sub in path.parents for sub in nested)
    ]


def check_package_names() -> list[Violation]:
    """检查共享包清单中的包名是否符合命名规范。"""
    found: list[Violation] = []
    for package in _packages():
        manifest = package / "package.json"
        if not manifest.is_file():
            continue
        name = json.loads(read(manifest)).get("name", "")
        if not re.fullmatch(r"@dt/[a-z][a-z0-9-]*", name):
            found.append(
                Violation("包名必须是 @dt/<kebab-case>", at(manifest), name)
            )
    return found


CHECKS = (  # 本闸执行的全部检查项。
    check_no_tests_beside_sources,
    check_tests_mirror_sources,
    check_packages_do_not_import_app,
    check_no_deep_links,
    check_production_avoids_testing_dir,
    check_barrels_only_reexport,
    check_page_directories,
    check_page_scripts_in_one_dir,
    check_package_names,
)


if __name__ == "__main__":
    raise SystemExit(main("前端结构检查", CHECKS))
