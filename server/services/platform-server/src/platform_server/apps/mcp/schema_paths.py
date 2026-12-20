"""按字段路径读取子编辑器类型文档，保留联合变体及其引用。"""

from typing import Any, cast


def _choices(
    schema: dict[str, Any], defs: dict[str, Any]
) -> list[dict[str, Any]]:
    """展开模式定义中的引用与联合变体。Args: schema, defs。"""
    if ref := schema.get("$ref"):
        return _choices(defs[ref.split("/")[-1]], defs)
    choices: list[dict[str, Any]] = schema.get("anyOf", schema.get("allOf", []))
    if choices:
        return [
            entry for variant in choices for entry in _choices(variant, defs)
        ]
    return [schema]


def field_schema(schema: dict[str, Any], path: str) -> dict[str, Any] | None:
    """按字段路径提取子模式及其依赖定义。Args: schema, path。"""
    defs = schema["$defs"]
    found = [schema]
    for part in path.replace("[]", ".[]").split("."):
        fields: list[dict[str, Any]] = []
        for item in found:
            for shape in _choices(item, defs):
                child = (
                    shape.get("items")
                    if part == "[]"
                    else shape.get("properties", {}).get(part)
                )
                if child and child not in fields:
                    fields.append(child)
        found = fields
    if not found:
        return None
    result = found[0] if len(found) == 1 else {"anyOf": found}
    needed: dict[str, Any] = {}
    pending: list[Any] = [result]
    while pending:
        item = pending.pop()
        if isinstance(item, dict):
            values: dict[str, Any] = cast(dict[str, Any], item)
            ref = values.get("$ref")
            if ref and ref.split("/")[-1] not in needed:
                key = ref.split("/")[-1]
                needed[key] = defs[key]
                pending.append(needed[key])
            pending.extend(values.values())
        elif isinstance(item, list):
            pending.extend(cast(list[Any], item))
    return {**result, "$defs": needed}
