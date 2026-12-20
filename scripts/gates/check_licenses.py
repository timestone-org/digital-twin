#!/usr/bin/env python3
"""校验已安装依赖的许可证合规性并确保非白名单项经过评审登记。"""

from __future__ import annotations

import json
import re
from importlib import metadata
from pathlib import Path
from typing import cast

from _report import ROOT, Violation, at, main, read

# 已评审非白名单许可证结论清单路径
REVIEWED = Path(__file__).resolve().parent / "licenses-reviewed.json"
PNPM_STORE = ROOT / "web" / "node_modules" / ".pnpm"  # 前端 pnpm 依赖仓目录
NODETOOLS_LOCK = (  # platform-server nodetools 依赖锁文件
    ROOT
    / "server"
    / "services"
    / "platform-server"
    / "nodetools"
    / "package-lock.json"
)

ALLOWED = re.compile(  # 无需评审的宽松许可证白名单模式
    r"^(MIT|MIT-0|BSD|BSD-2-Clause|BSD-3-Clause|0BSD|Apache-2\.0|ISC"
    r"|Python-2\.0|PSF-2\.0|Unlicense|CC0-1\.0|BlueOak-1\.0\.0|Zlib"
    r"|Apache Software License|MIT License|BSD License"
    r"|ISC License \(ISCL\)|The Unlicense \(Unlicense\))$",
    re.IGNORECASE,
)
# SPDX 逻辑连接词匹配模式
SPDX_OPERATOR = re.compile(r"(?<![\w-])(AND|OR)(?![\w-])")
FORBIDDEN = re.compile(  # 禁止的传染性许可证匹配模式
    r"\b(?<!L)GPL|AGPL|SSPL|Commons Clause\b"
    r"|(?<!LESSER )GNU GENERAL PUBLIC LICENSE|AFFERO",
    re.IGNORECASE,
)
# Python 分发分类器许可证字段模式
CLASSIFIER = re.compile(r"^License :: (?:OSI Approved :: )?(?P<name>.+)$")


def _unwrap(text: str) -> str:
    """移除表达式最外层成对括号。

    Args: text。
    """
    stripped = text.strip()
    if stripped.startswith("(") and stripped.endswith(")"):
        return stripped[1:-1].strip()
    return stripped


def _split_top(expression: str, operator: str) -> list[str]:
    """按顶层连接词拆分 SPDX 许可表达式。

    Args: expression, operator。
    """
    chunks: list[str] = []
    start = 0
    for match in SPDX_OPERATOR.finditer(expression):
        head = expression[: match.start()]
        if match.group(1) != operator or head.count("(") != head.count(")"):
            continue
        chunks.append(expression[start : match.start()])
        start = match.end()
    chunks.append(expression[start:])
    return [chunk.strip() for chunk in chunks if chunk.strip()]


def _is_allowed(license_name: str) -> bool:
    """判断许可证表达式是否满足白名单许可条件。

    Args: license_name。
    """
    return any(
        all(_is_leaf_allowed(item) for item in _split_top(branch, "AND"))
        for branch in _split_top(license_name, "OR")
    )


def _is_leaf_allowed(item: str) -> bool:
    """判断单个许可子表达式是否属于白名单。

    Args: item。
    """
    inner = _unwrap(item)
    if inner != item.strip():
        return _is_allowed(inner)
    return bool(ALLOWED.match(inner))


def _first_party() -> set[str]:
    """收集仓库自有 Python 包名称集合。"""
    names: set[str] = set()
    for manifest in sorted((ROOT / "server").rglob("pyproject.toml")):
        match = re.search(
            r'^name\s*=\s*"(?P<name>[^"]+)"', read(manifest), re.MULTILINE
        )
        if match is not None:
            names.add(f"py:{match.group('name')}")
    return names


def _is_recorded(name: str, known: set[str]) -> bool:
    """判断依赖名是否命中已评审或豁免清单（支持前缀通配）。

    Args: name, known。
    """
    return any(
        name == entry or (entry.endswith("*") and name.startswith(entry[:-1]))
        for entry in known
    )


def _reviewed() -> dict[str, str]:
    """读取已评审非白名单许可证结论映射。"""
    if not REVIEWED.is_file():
        return {}
    loaded: dict[str, str] = json.loads(read(REVIEWED))
    return loaded


def _python_licenses() -> dict[str, str]:
    """收集已安装 Python 依赖的许可证声明。"""
    found: dict[str, str] = {}
    for distribution in metadata.distributions():
        name = distribution.metadata["Name"]
        if not name:
            continue
        found[f"py:{name}"] = _license_of(distribution)
    return found


def _license_of(distribution: metadata.Distribution) -> str:
    """提取单个 Python 分发包的许可证名称或表达式。

    Args: distribution。
    """
    expression = distribution.metadata.get("License-Expression")
    if expression:
        return str(expression)
    for value in distribution.metadata.get_all("Classifier") or []:
        match = CLASSIFIER.match(str(value))
        if match is not None:
            return match.group("name")
    return _first_line(str(distribution.metadata.get("License") or "未声明"))


def _first_line(value: str) -> str:
    """提取许可文本的首个非空行。

    Args: value。
    """
    for line in value.splitlines():
        if line.strip():
            return line.strip()
    return value.strip()


def _nodetools_licenses() -> dict[str, str]:
    """收集 nodetools 生产依赖的许可证声明。"""
    if not NODETOOLS_LOCK.is_file():
        return {}
    try:
        payload = _as_object(json.loads(read(NODETOOLS_LOCK)))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {}
    packages = _as_object(payload.get("packages"))
    found: dict[str, str] = {}
    for pkg_path, raw_entry in sorted(packages.items()):
        if not pkg_path:
            continue
        entry = _as_object(raw_entry)
        if entry.get("dev") is True:
            continue
        raw_name = entry.get("name")
        name = (
            raw_name
            if isinstance(raw_name, str) and raw_name
            else pkg_path.split("node_modules/")[-1]
        )
        raw_license = entry.get("license") or entry.get("licenses") or "未声明"
        found[f"npm:{name}"] = _spell(raw_license)
    return found


def _node_licenses() -> dict[str, str]:
    """汇总前端与 nodetools Node 依赖的许可证声明。"""
    found = _nodetools_licenses()
    if not PNPM_STORE.is_dir():
        return found
    for manifest in sorted(PNPM_STORE.glob("*/node_modules/*/package.json")):
        found.update(_node_entry(manifest))
    for manifest in sorted(PNPM_STORE.glob("*/node_modules/@*/*/package.json")):
        found.update(_node_entry(manifest))
    return found


def _node_entry(manifest: Path) -> dict[str, str]:
    """提取单个 Node 包清单中的名称与许可证声明。

    Args: manifest。
    """
    try:
        payload = _as_object(json.loads(read(manifest)))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {}
    name = payload.get("name")
    if not isinstance(name, str):
        return {}
    raw = payload.get("license") or payload.get("licenses") or "未声明"
    return {f"npm:{name}": _spell(raw)}


def _as_object(value: object) -> dict[str, object]:
    """将 JSON 值收窄为字典对象，不匹配时返回空字典。

    Args: value。
    """
    if isinstance(value, dict):
        return cast("dict[str, object]", value)
    return {}


def _spell(raw: object) -> str:
    """将多种形式的 Node 许可字段规范化为字符串表达式。

    Args: raw。
    """
    if isinstance(raw, list):
        items = cast("list[object]", raw)
        return " OR ".join(_spell(item) for item in items)
    if isinstance(raw, dict):
        return str(cast("dict[str, object]", raw).get("type", "未声明"))
    return str(raw)


def check_no_copyleft() -> list[Violation]:
    """校验不存在无宽松替代分支的传染性许可证依赖。"""
    found: list[Violation] = []
    for name, license_name in sorted(
        {**_python_licenses(), **_node_licenses()}.items()
    ):
        if FORBIDDEN.search(license_name) and not _is_allowed(license_name):
            found.append(
                Violation(
                    "禁止传染性许可证", at(ROOT), f"{name} → {license_name}"
                )
            )
    return found


def check_other_licenses_are_reviewed() -> list[Violation]:
    """校验非白名单及含双许可选择分支的依赖均已登记评审结论。"""
    known = set(_reviewed()) | _first_party()
    found: list[Violation] = []
    for name, license_name in sorted(
        {**_python_licenses(), **_node_licenses()}.items()
    ):
        if _is_allowed(license_name) and not FORBIDDEN.search(license_name):
            continue
        if FORBIDDEN.search(license_name) and not _is_allowed(license_name):
            continue
        if _is_recorded(name, known):
            continue
        found.append(
            Violation(
                "非白名单许可证需要记录结论",
                at(REVIEWED),
                f"{name} → {license_name}",
            )
        )
    return found


# 本门禁启用的全部检查项
CHECKS = (check_no_copyleft, check_other_licenses_are_reviewed)


if __name__ == "__main__":
    raise SystemExit(main("许可证检查", CHECKS))
