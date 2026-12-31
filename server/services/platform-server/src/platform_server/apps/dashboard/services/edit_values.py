"""校验大屏节点局部编辑参数并执行顶层合并与嵌套路径修补。"""

import math
import re
from collections.abc import Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, NoReturn, cast

from pydantic import JsonValue

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.schemas.module_type import (
    ChromeKeyOut,
    ConfigFieldOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.dashboard.services.twin2d_edits import (
    apply_twin2d_ops,
)

# 补丁路径段匹配规则
_PATH_STEP = re.compile(r"^([A-Za-z_][A-Za-z0-9_-]*)(?:\[(\d+)\])?$")
_CARD_STYLE_DEPTH = 2  # 卡片外观路径最大深度
_NUMBER3_LEN = 3  # 三元数值数组所需长度


@dataclass(frozen=True)
class _PathStep:
    """表示解析后的单个配置修补路径段。"""

    key: str
    index: int | None = None


def invalid(path: str, expected: str) -> NoReturn:
    """抛出节点局部编辑校验失败错误。

    Args: path, expected。
    """
    raise ValidationFailed(
        "节点修改参数不符合模块契约",
        details=(
            FieldError(field=path, code="invalid_edit", message=expected),
        ),
    )


def _validate_edit(
    edit: NodeEdit, module: str, catalog: ModuleCatalog
) -> dict[str, list[_PathStep]]:
    """校验单条节点修改并返回已解析的嵌套修补路径段映射。

    Args: edit, module, catalog。
    """
    manifest = catalog.find(module)
    if manifest is None:
        invalid("module_type", "找不到模块清单")
    changed = dict(edit.set_config)
    if "__cardStyle" in changed:
        _check_card_style(changed.pop("__cardStyle"), catalog, "set_config")
    _fields(changed, manifest.config_schema, "set_config")
    _check_finite_json(edit.set_config, "set_config")
    parsed_patches: dict[str, list[_PathStep]] = {}
    for raw_path, value in edit.patch_config.items():
        parsed_patches[raw_path] = _check_patch_entry(
            raw_path, value, manifest, catalog
        )
    _check_finite_json(edit.patch_config, "patch_config")
    if edit.twin2d_ops and module != "twin-2d-view":
        invalid("twin2d_ops", "仅 twin-2d-view 模块支持 twin2d_ops")
    return parsed_patches


def check_edit(edit: NodeEdit, module: str, catalog: ModuleCatalog) -> None:
    """按模块清单校验单条节点修改的顶层配置与嵌套路径修补。

    Args: edit, module, catalog。
    """
    _validate_edit(edit, module, catalog)


def apply_config_edit(
    current_config: Mapping[str, Any],
    edit: NodeEdit,
    module: str,
    catalog: ModuleCatalog,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """校验并在深拷贝上应用顶层合并、嵌套修补与 2D 局部编辑。

    Args: current_config, edit, module, catalog。
    """
    parsed_patches = _validate_edit(edit, module, catalog)
    updated: dict[str, Any] = deepcopy(dict(current_config))
    delta: dict[str, dict[str, Any]] = {}
    for key, value in edit.set_config.items():
        delta[f"config_json.{key}"] = {
            "wasSet": key in updated,
            "before": deepcopy(updated.get(key)),
            "after": deepcopy(value),
        }
        updated[key] = deepcopy(value)
    for raw_path, value in edit.patch_config.items():
        delta[f"config_json.{raw_path}"] = _apply_patch_entry(
            updated, raw_path, value, steps=parsed_patches[raw_path]
        )
    if edit.twin2d_ops:
        twin2d_delta, _ = apply_twin2d_ops(updated, edit.twin2d_ops, module)
        delta.update(twin2d_delta)
    return updated, delta


def _is_finite_number(value: object) -> bool:
    """判断值是否为有限数值且非布尔值。

    Args: value。
    """
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
    )


def _check_finite_json(value: object, path: str) -> None:
    """校验嵌套 JSON 值中不包含非有限浮点数。

    Args: value, path。
    """
    if isinstance(value, float) and not math.isfinite(value):
        invalid(path, "需要有限数值")
    elif isinstance(value, dict):
        for key, item in cast(dict[object, object], value).items():
            _check_finite_json(item, f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(cast(list[object], value)):
            _check_finite_json(item, f"{path}[{index}]")


def _check_chrome_value(
    value: JsonValue, spec: ChromeKeyOut, path: str
) -> None:
    """按外观键规格校验取值合法性。

    Args: value, spec, path。
    """
    if spec.type == "boolean":
        if not isinstance(value, bool):
            invalid(path, "需要布尔值")
    elif spec.type == "color":
        if not isinstance(value, str):
            invalid(path, "需要颜色字符串")
    elif spec.type == "enum":
        if not isinstance(value, str) or value not in (spec.values or ()):
            invalid(path, "值不在外观枚举选项内")
    elif spec.type == "number":
        if not _is_finite_number(value):
            invalid(path, "需要有限数值")
    elif spec.type == "number3" and (
        not isinstance(value, list)
        or len(value) != _NUMBER3_LEN
        or not all(_is_finite_number(item) for item in value)
    ):
        invalid(path, "需要包含 3 个有限数值的数组")


def _check_card_style(
    shell: JsonValue, catalog: ModuleCatalog, prefix: str
) -> None:
    """校验卡片外壳样式对象的键与取值。

    Args: shell, catalog, prefix。
    """
    if not isinstance(shell, dict):
        invalid(f"{prefix}.__cardStyle", "需要使用清单声明的外观键")
    for key, value in shell.items():
        spec = catalog.chrome_key(key)
        if spec is None:
            invalid(f"{prefix}.__cardStyle", "需要使用清单声明的外观键")
        _check_chrome_value(value, spec, f"{prefix}.__cardStyle.{key}")


def _parse_patch_path(raw_path: str) -> list[_PathStep]:
    """将配置修补路径字符串解析为路径段列表。

    Args: raw_path。
    """
    full_path = f"patch_config.{raw_path}"
    if not raw_path or raw_path.strip() != raw_path:
        invalid(full_path, "路径不能为空或包含首尾空白")
    steps: list[_PathStep] = []
    for segment in raw_path.split("."):
        if "[]" in segment:
            invalid(
                full_path,
                "路径不支持通配下标，请指定具体索引（如 items[0].trueColor）",
            )
        match = _PATH_STEP.fullmatch(segment)
        if match is None:
            invalid(
                full_path,
                "路径语法无效，支持字段名与非负数组下标"
                "（如 items[0].trueColor）",
            )
        raw_index = match.group(2)
        steps.append(
            _PathStep(
                key=match.group(1),
                index=int(raw_index) if raw_index is not None else None,
            )
        )
    return steps


def _check_patch_entry(
    raw_path: str,
    value: JsonValue,
    manifest: ModuleTypeOut,
    catalog: ModuleCatalog,
) -> list[_PathStep]:
    """校验单条嵌套路径修补的目标键及取值并返回解析后的路径段。

    Args: raw_path, value, manifest, catalog。
    """
    steps = _parse_patch_path(raw_path)
    full_path = f"patch_config.{raw_path}"
    if steps[0].key == "__cardStyle":
        _check_card_style_patch(steps, value, catalog, full_path)
        return steps
    fields: Sequence[ConfigFieldOut] = manifest.config_schema
    for step in steps[:-1]:
        spec = _find_field(fields, step.key, full_path)
        if step.index is not None:
            if spec.type != "array" or not spec.item_schema:
                invalid(full_path, "仅数组字段支持下标索引")
            fields = spec.item_schema
        else:
            if not spec.fields:
                invalid(full_path, "中间路径必须是对象或带下标的数组字段")
            fields = spec.fields
    last = steps[-1]
    spec = _find_field(fields, last.key, full_path)
    if last.index is not None:
        if spec.type != "array" or not spec.item_schema:
            invalid(full_path, "仅数组字段支持下标索引")
        elif not isinstance(value, dict):
            invalid(full_path, "需要对象")
        else:
            _fields(value, spec.item_schema, full_path)
    else:
        _value(value, spec, full_path)
    return steps


def _check_card_style_patch(
    steps: Sequence[_PathStep],
    value: JsonValue,
    catalog: ModuleCatalog,
    full_path: str,
) -> None:
    """校验针对卡片外壳外观的嵌套路径修补。

    Args: steps, value, catalog, full_path。
    """
    if steps[0].index is not None:
        invalid(full_path, "卡片外观不支持下标索引")
    elif len(steps) == 1:
        _check_card_style(value, catalog, "patch_config")
    elif len(steps) > _CARD_STYLE_DEPTH or steps[1].index is not None:
        invalid(full_path, "卡片外观键不支持下标或更深层级")
    else:
        spec = catalog.chrome_key(steps[1].key)
        if spec is None:
            invalid(full_path, "需要使用清单声明的外观键")
        _check_chrome_value(value, spec, full_path)


def _find_field(
    fields: Sequence[ConfigFieldOut], key: str, full_path: str
) -> ConfigFieldOut:
    """在字段清单中按名称查找配置字段定义。

    Args: fields, key, full_path。
    """
    for field in fields:
        if field.key == key:
            return field
    invalid(full_path, "未知配置键，请查看模块或节点手册")


def _apply_patch_entry(
    config: dict[str, Any],
    raw_path: str,
    value: JsonValue,
    *,
    steps: Sequence[_PathStep] | None = None,
) -> dict[str, Any]:
    """将单条嵌套路径修补写入配置并返回字段变更摘要。

    Args: config, raw_path, value, steps。
    """
    resolved_steps = steps if steps is not None else _parse_patch_path(raw_path)
    full_path = f"patch_config.{raw_path}"
    container = _descend_container(config, resolved_steps[:-1], full_path)
    last = resolved_steps[-1]
    if last.index is not None:
        items = _require_list_at(container, last.key, last.index, full_path)
        before = deepcopy(items[last.index])
        items[last.index] = deepcopy(value)
        return {"wasSet": True, "before": before, "after": deepcopy(value)}
    was_set = last.key in container
    before = deepcopy(container.get(last.key))
    container[last.key] = deepcopy(value)
    return {"wasSet": was_set, "before": before, "after": deepcopy(value)}


def _descend_container(
    root: dict[str, Any], steps: Sequence[_PathStep], full_path: str
) -> dict[str, Any]:
    """沿路径段定位并返回待修补的目标对象容器。

    Args: root, steps, full_path。
    """
    container = root
    for step in steps:
        if step.index is not None:
            items = _require_list_at(container, step.key, step.index, full_path)
            element = items[step.index]
            if not isinstance(element, dict):
                invalid(full_path, "目标数组项不是对象")
            container = cast(dict[str, Any], element)
        else:
            if step.key not in container:
                container[step.key] = {}
            child = container[step.key]
            if not isinstance(child, dict):
                invalid(full_path, "目标配置段不是对象")
            container = cast(dict[str, Any], child)
    return container


def _require_list_at(
    container: dict[str, Any], key: str, index: int, full_path: str
) -> list[Any]:
    """获取容器指定键下的数组并校验索引未越界。

    Args: container, key, index, full_path。
    """
    items = container.get(key)
    if not isinstance(items, list):
        invalid(full_path, "当前节点缺少可局部修改的数组")
    typed_items = cast(list[Any], items)
    if index >= len(typed_items):
        invalid(
            full_path,
            f"数组索引 {index} 超出当前长度 {len(typed_items)}",
        )
    return typed_items


def _fields(
    values: dict[str, JsonValue], fields: Sequence[ConfigFieldOut], path: str
) -> None:
    """按配置字段列表逐项校验对象键值。

    Args: values, fields, path。
    """
    by_key = {f.key: f for f in fields}
    for key, value in values.items():
        name = f"{path}.{key}"
        spec = by_key.get(key)
        if spec is None:
            invalid(name, "未知配置键，请查看模块或节点手册")
        else:
            _value(value, spec, name)


def _value(value: JsonValue, spec: ConfigFieldOut, path: str) -> None:
    """按单个字段定义校验配置取值类型与约束。

    Args: value, spec, path。
    """
    if spec.type == "enum" and value not in [
        v.value for v in spec.options or []
    ]:
        invalid(path, "值不在枚举选项内")
    if spec.type == "boolean" and not isinstance(value, bool):
        invalid(path, "需要布尔值")
    if spec.type in {
        "string",
        "textarea",
        "color",
        "image",
        "dashboard-ref",
        "report-template",
    } and not isinstance(value, str):
        invalid(path, "需要字符串")
    if spec.type in {"number", "range"}:
        _number(value, spec, path)
    if spec.type == "array":
        _array(value, spec, path)
    if spec.type in {"object", "style", "font"} and not isinstance(value, dict):
        invalid(path, "需要对象")
    if spec.fields:
        if isinstance(value, dict):
            _fields(value, spec.fields, path)
        else:
            invalid(path, "需要对象")


def _number(value: JsonValue, spec: ConfigFieldOut, path: str) -> None:
    """校验数值字段是否为有限数且落在上下限内。

    Args: value, spec, path。
    """
    if not _is_finite_number(value):
        invalid(path, "需要有限数值")
    elif isinstance(value, (int, float)) and (
        (spec.min is not None and value < spec.min)
        or (spec.max is not None and value > spec.max)
    ):
        invalid(path, f"数值范围 {spec.min} 至 {spec.max}")


def _array(value: JsonValue, spec: ConfigFieldOut, path: str) -> None:
    """校验数组字段的长度约束与元素结构。

    Args: value, spec, path。
    """
    if not isinstance(value, list):
        invalid(path, "需要数组")
    if (spec.min_items is not None and len(value) < spec.min_items) or (
        spec.max_items is not None and len(value) > spec.max_items
    ):
        invalid(path, "数组长度超出清单范围")
    if spec.item_schema:
        for index, item in enumerate(value):
            if not isinstance(item, dict):
                invalid(f"{path}[{index}]", "需要对象")
            else:
                _fields(item, spec.item_schema, f"{path}[{index}]")
