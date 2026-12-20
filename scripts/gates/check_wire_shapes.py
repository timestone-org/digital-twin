#!/usr/bin/env python3
"""接口出参线形契约覆盖检查闸。

校验各服务接口契约中的所有成功响应形状均已在前端契约测试中覆盖或显式豁免。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import cast

from _report import (
    ROOT,
    SERVICES,
    Violation,
    at,
    main,
    read,
    service_artifact_dirs,
)

# 前端契约测试目录。
CONTRACT_TESTS = ROOT / "web" / "app" / "tests" / "contract"

# 通用响应信封与分页包装形状前缀匹配模式。
WRAPPERS = re.compile(r"^(?:ApiResponse|Page|CursorPage)_")
# 错误体与表单请求体形状匹配模式。
ERROR_SHAPES = re.compile(r"Error|HTTPValidation|FieldError|^Body_")

# 模块清单真源归属前端时的统一豁免理由。
_CATALOG_IS_FRONTEND_OWNED = (
    "模块清单的真源在前端，服务端那份是构建期导出的产物；"
    "两侧逐字一致由 web/packages/modules/tests/catalog.contract.spec.ts 守"
)
# 导入导出包逐字段运行时窄化时的统一豁免理由。
_PARSED_FIELD_BY_FIELD = (
    "导出包来自用户随手挑的文件，由 dashboardTransferWire 逐字段窄化、"
    "认不出就抛——键名不对是当场失败，不是静默读到 undefined"
)
EXEMPT: dict[str, str] = {  # 豁免出参形状与理由映射。
    "platform-server:ModuleCatalogOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ModuleTypeOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:BindingSpecOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ConfigFieldOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ConfigOptionOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ConfigFieldConditionOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ModuleDefaultSizeOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ModuleTypeDetailOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ConfigPresetOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ModuleSubEditorOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:CatalogTypeDocOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:ChromeKeyOut": _CATALOG_IS_FRONTEND_OWNED,
    "platform-server:DashboardExportOut": _PARSED_FIELD_BY_FIELD,
    "platform-server:UnresolvedBindingOut": _PARSED_FIELD_BY_FIELD,
    "platform-server:ExportNodeIn": _PARSED_FIELD_BY_FIELD,
    "platform-server:ExportBindingIn": _PARSED_FIELD_BY_FIELD,
}


def _spec_files() -> list[Path]:
    """收集各服务目录下存在的接口契约描述文件。"""
    return [
        spec
        for directory in service_artifact_dirs()
        if (spec := directory / "openapi.json").is_file()
    ]


def _spec_owner(path: Path) -> str:
    """提取契约文件相对于服务根目录的归属标识。

    Args: path。
    """
    return path.parent.relative_to(SERVICES).as_posix()


def _references_nested_spec(text: str, owner: str) -> bool:
    """判断测试文本是否引用指定嵌套子契约文件路径。

    Args: text, owner。
    """
    parts = (*owner.split("/"), "openapi.json")
    quoted_parts = r"\s*,\s*".join(
        rf"""['"`]{re.escape(part)}['"`]""" for part in parts
    )
    return f"{owner}/openapi.json" in text or bool(
        re.search(quoted_parts, text)
    )


def _leaf_output_shapes(spec: dict[str, object]) -> set[str]:
    """收集契约中全部成功响应可达的非包装叶子出参形状名。

    Args: spec。
    """
    schemas = cast("dict[str, object]", spec.get("components", {}))
    known = cast("dict[str, object]", schemas.get("schemas", {}))
    seen: set[str] = set()
    for response in _success_responses(spec):
        _walk(response, known, seen)
    return {
        name
        for name in seen
        if not WRAPPERS.match(name) and not ERROR_SHAPES.search(name)
    }


def _success_responses(spec: dict[str, object]) -> list[object]:
    """提取契约文档中全部成功状态码对应的响应定义。

    Args: spec。
    """
    found: list[object] = []
    paths = cast("dict[str, object]", spec.get("paths", {}))
    for operations in paths.values():
        for operation in cast("dict[str, object]", operations).values():
            if not isinstance(operation, dict):
                continue
            responses = cast("dict[str, object]", operation).get("responses")
            found.extend(
                response
                for code, response in cast(
                    "dict[str, object]", responses or {}
                ).items()
                if code.startswith("2")
            )
    return found


def _walk(node: object, known: dict[str, object], seen: set[str]) -> None:
    """收集从节点引用可达的全部形状名称。

    Args: node, known, seen。
    """
    if isinstance(node, list):
        for item in cast("list[object]", node):
            _walk(item, known, seen)
        return
    if not isinstance(node, dict):
        return
    fields = cast("dict[str, object]", node)
    reference = fields.get("$ref")
    if isinstance(reference, str):
        name = reference.rsplit("/", maxsplit=1)[-1]
        if name not in seen:
            seen.add(name)
            _walk(known.get(name), known, seen)
    for value in fields.values():
        _walk(value, known, seen)


def _pinned() -> dict[str, set[str]]:
    """按服务归属汇总前端契约测试中已覆盖的出参形状名。"""
    found: dict[str, set[str]] = {}
    if not CONTRACT_TESTS.is_dir():
        return found
    key = re.compile(r"^\s*(?P<name>[A-Z]\w+)\s*:\s*\{", re.MULTILINE)
    quoted = re.compile(r"['\"`](?P<name>[A-Z]\w+)['\"`]")
    services = {_spec_owner(path) for path in _spec_files()}
    quoted_word = re.compile(r"['\"`](?P<word>[a-z][a-z0-9-]*)['\"`]")
    for path in sorted(CONTRACT_TESTS.glob("*.ts")):
        text = read(path)
        owners = {
            match.group("word") for match in quoted_word.finditer(text)
        } & services
        owners.update(
            owner
            for owner in services
            if "/" in owner and _references_nested_spec(text, owner)
        )
        if not owners:
            continue
        names = {match.group("name") for match in key.finditer(text)}
        names |= {match.group("name") for match in quoted.finditer(text)}
        for owner in owners:
            found.setdefault(owner, set()).update(names)
    return found


def check_every_output_shape_is_pinned() -> list[Violation]:
    """检查每个服务成功响应出参形状是否已覆盖或豁免。"""
    pinned = _pinned()
    found: list[Violation] = []
    for path in _spec_files():
        service = _spec_owner(path)
        spec = cast("dict[str, object]", json.loads(read(path)))
        for name in sorted(_leaf_output_shapes(spec)):
            if name in pinned.get(service, set()):
                continue
            if f"{service}:{name}" in EXEMPT:
                continue
            found.append(
                Violation(
                    "出参形状没有契约用例钉住",
                    at(path),
                    f"{name}；手写类型比真接口宽松时全绿，只在运行时崩",
                )
            )
    return found


def check_exemptions_still_exist() -> list[Violation]:
    """检查豁免表中的所有条目是否仍对应有效出参形状。"""
    live: set[str] = set()
    for path in _spec_files():
        spec = cast("dict[str, object]", json.loads(read(path)))
        live |= {
            f"{_spec_owner(path)}:{name}" for name in _leaf_output_shapes(spec)
        }
    return [
        Violation(
            "豁免表里的形状已经不存在",
            "scripts/gates/check_wire_shapes.py EXEMPT",
            f"{entry}；删掉它，别让豁免表变成许愿池",
        )
        for entry in sorted(EXEMPT)
        if entry not in live
    ]


CHECKS = (  # 本闸执行的全部检查项。
    check_every_output_shape_is_pinned,
    check_exemptions_still_exist,
)


if __name__ == "__main__":
    raise SystemExit(main("线形覆盖检查", CHECKS))
