"""检查候选与提交使用的相同配置键和清单约束。"""

from collections.abc import Sequence

from pydantic import JsonValue

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.schemas.module_type import ConfigFieldOut
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog


def invalid(path: str, expected: str) -> None:
    raise ValidationFailed(
        "节点修改参数不符合模块契约",
        details=(
            FieldError(field=path, code="invalid_edit", message=expected),
        ),
    )


def check_edit(edit: NodeEdit, module: str, catalog: ModuleCatalog) -> None:
    manifest = catalog.find(module)
    if manifest is None:
        invalid("module_type", "找不到模块清单")
        return
    changed = dict(edit.set_config)
    if "__cardStyle" in changed:
        shell = changed.pop("__cardStyle")
        if (
            not isinstance(shell, dict)
            or set(shell) - catalog.chrome_key_names()
        ):
            invalid("set_config.__cardStyle", "需要使用清单声明的外观键")
    _fields(changed, manifest.config_schema, "set_config")


def _fields(
    values: dict[str, JsonValue], fields: Sequence[ConfigFieldOut], path: str
) -> None:
    by_key = {f.key: f for f in fields}
    for key, value in values.items():
        name = f"{path}.{key}"
        spec = by_key.get(key)
        if spec is None:
            invalid(name, "未知配置键，请查看模块或节点手册")
        else:
            _value(value, spec, name)


def _value(value: JsonValue, spec: ConfigFieldOut, path: str) -> None:
    if spec.type == "enum" and value not in [
        v.value for v in spec.options or []
    ]:
        invalid(path, "值不在枚举选项内")
    if spec.type == "boolean" and not isinstance(value, bool):
        invalid(path, "需要布尔值")
    if spec.type in {"string", "textarea", "color"} and not isinstance(
        value, str
    ):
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
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        invalid(path, "需要数值")
    elif (spec.min is not None and value < spec.min) or (
        spec.max is not None and value > spec.max
    ):
        invalid(path, f"数值范围 {spec.min} 至 {spec.max}")


def _array(value: JsonValue, spec: ConfigFieldOut, path: str) -> None:
    if not isinstance(value, list):
        invalid(path, "需要数组")
        return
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
