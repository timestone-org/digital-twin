"""校验大屏绑定槽位、数组索引连续性、来源种类与来源载荷。"""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from typing import cast

from lib.errors import FieldError
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    at_field,
)
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
    ModuleSlots,
    ParsedFieldKey,
    parse_field_key,
)
from platform_server.apps.dashboard.source_kinds import (
    COMPUTE_OPS,
    SOURCE_KINDS,
)
from timeseries import InvalidNodeKey, split_node_key

_RATIO_INPUT_COUNT = 2  # 比值运算所需输入槽数量
_REQUIRED_PAYLOAD = {  # 各来源种类必需的载荷字段与缺失提示
    "opcua": ("node_key", "实时绑定必须指向一个点位"),
    "static": ("static_value_json", "常量绑定必须给出值"),
    "computed": ("compute_json", "派生绑定必须给出运算规格"),
    "archive": ("detail_json", "历史绑定必须给出取数说明"),
    "dataset": ("detail_json", "台账绑定必须给出取数说明"),
}


def check_field_keys(
    bindings: Sequence[BindingDraft],
    *,
    module_types: dict[uuid.UUID, str],
    catalog: ModuleCatalog,
) -> list[FieldError]:
    """校验绑定槽归属、重复槽与列表式数组槽索引连续性。

    Args: bindings, module_types, catalog。
    """
    parsed_bindings = [
        (binding, parse_field_key(binding.field_key)) for binding in bindings
    ]
    return [
        *_check_slots(
            parsed_bindings, module_types=module_types, catalog=catalog
        ),
        *_check_duplicates(bindings),
        *_check_array_runs(
            parsed_bindings, module_types=module_types, catalog=catalog
        ),
    ]


def check_sources(
    bindings: Sequence[BindingDraft], *, known_node_keys: frozenset[str]
) -> list[FieldError]:
    """校验绑定来源种类、必需载荷与引用点位存在性。

    Args: bindings, known_node_keys。
    """
    found: list[FieldError] = []
    for binding in bindings:
        found.extend(_check_kind(binding))
        found.extend(_check_point(binding, known_node_keys=known_node_keys))
    return found


COMPUTE_WARNING_CODES = frozenset(  # 派生输入校验告警错误码
    {
        "compute_input_not_string",
        "compute_input_slot_unknown",
        "compute_arity_invalid",
    }
)


def check_compute_details(
    bindings: Sequence[BindingDraft],
    *,
    module_types: dict[uuid.UUID, str],
    catalog: ModuleCatalog,
) -> list[FieldError]:
    """校验新增或变更派生绑定的输入槽与参数数量。

    Args: bindings, module_types, catalog。
    """
    return [
        issue
        for binding in bindings
        if binding.should_check_compute_details
        and binding.source_kind == "computed"
        if (module_type := module_types.get(binding.node_id)) is not None
        for issue in _compute_details(binding, catalog.slots(module_type))
    ]


def _compute_details(
    binding: BindingDraft, slots: ModuleSlots
) -> list[FieldError]:
    """校验单条派生绑定的输入槽列表与参数数量。

    Args: binding, slots。
    """
    spec = binding.compute_json or {}
    raw = spec.get("inputs")
    operator = spec.get("op")
    if not isinstance(operator, str) or operator not in COMPUTE_OPS:
        return []
    if not isinstance(raw, list):
        return []
    inputs = cast("list[object]", raw)
    issues = [
        issue
        for index, item in enumerate(inputs)
        if (issue := _compute_input(binding, slots, index, item)) is not None
    ]
    message = _arity_issue(operator, len(inputs))
    if message is not None:
        issues.append(
            FieldError(
                field=at_field(binding.field_path, "compute_json.inputs"),
                code="compute_arity_invalid",
                message=message,
            )
        )
    return issues


def _arity_issue(operator: str, count: int) -> str | None:
    """检查派生运算符对应的输入槽数量是否合法。

    Args: operator, count。
    """
    if operator == "ratio":
        return (
            None
            if count == _RATIO_INPUT_COUNT
            else "比值运算需要恰好两个输入槽"
        )
    return None if count > 0 else "运算至少需要一个输入槽"


def _compute_input(
    binding: BindingDraft, slots: ModuleSlots, index: int, item: object
) -> FieldError | None:
    """校验单条派生绑定的单个输入槽引用。

    Args: binding, slots, index, item。
    """
    path = at_field(binding.field_path, f"compute_json.inputs[{index}]")
    if not isinstance(item, str):
        return FieldError(
            field=path,
            code="compute_input_not_string",
            message="输入槽必须为字符串",
        )
    if item == binding.field_key or not _slot_exists(item, slots):
        return FieldError(
            field=path,
            code="compute_input_slot_unknown",
            message=f"不是本模块可引用的其它槽：{item}",
        )
    return None


def referenced_node_keys(bindings: Sequence[BindingDraft]) -> frozenset[str]:
    """收集绑定集合引用的全部点位身份。

    Args: bindings。
    """
    return frozenset(
        key for binding in bindings if (key := _point_key(binding)) is not None
    )


def _point_key(binding: BindingDraft) -> str | None:
    """提取绑定所指向的点位身份，不指向点位时返回 None。

    Args: binding。
    """
    if binding.source_kind == "opcua":
        return binding.node_key
    if binding.source_kind == "archive":
        detail = binding.detail_json or {}
        raw = detail.get("node_key")
        return raw if isinstance(raw, str) else None
    return None


def _check_slots(
    parsed_bindings: Sequence[tuple[BindingDraft, ParsedFieldKey | None]],
    *,
    module_types: dict[uuid.UUID, str],
    catalog: ModuleCatalog,
) -> list[FieldError]:
    """校验各绑定槽是否属于对应模块声明的槽位。

    Args: parsed_bindings, module_types, catalog。
    """
    found: list[FieldError] = []
    for binding, parsed in parsed_bindings:
        module_type = module_types.get(binding.node_id)
        if module_type is None:
            continue
        slots = catalog.slots(module_type)
        if not _parsed_slot_exists(parsed, slots):
            found.append(
                FieldError(
                    field=at_field(binding.field_path, "field_key"),
                    code="field_key_unknown",
                    message=(
                        f"模块 {module_type} 没有绑定槽 {binding.field_key}"
                    ),
                )
            )
    return found


def _parsed_slot_exists(
    parsed: ParsedFieldKey | None, slots: ModuleSlots
) -> bool:
    """判断已解析的绑定槽键是否在模块声明的标量或数组槽中。

    Args: parsed, slots。
    """
    if parsed is None:
        return False
    if parsed.array_index is None:
        return parsed.slot in slots.scalar_keys
    sub_keys = slots.array_fields.get(parsed.slot)
    return sub_keys is not None and parsed.sub_key in sub_keys


def _slot_exists(field_key: str, slots: ModuleSlots) -> bool:
    """判断绑定槽键是否在模块声明的标量或数组槽中。

    Args: field_key, slots。
    """
    return _parsed_slot_exists(parse_field_key(field_key), slots)


def _check_duplicates(bindings: Sequence[BindingDraft]) -> list[FieldError]:
    """检查同一节点内是否存在重复的绑定槽。

    Args: bindings。
    """
    seen: set[tuple[uuid.UUID, str]] = set()
    found: list[FieldError] = []
    for binding in bindings:
        identity = (binding.node_id, binding.field_key)
        if identity in seen:
            found.append(
                FieldError(
                    field=at_field(binding.field_path, "field_key"),
                    code="field_key_taken",
                    message=f"这个绑定槽已经绑过了：{binding.field_key}",
                )
            )
            continue
        seen.add(identity)
    return found


def _is_entity_pinned(
    node_id: uuid.UUID,
    slot: str,
    *,
    module_types: dict[uuid.UUID, str],
    catalog: ModuleCatalog,
) -> bool:
    """判断指定节点的数组槽是否按实体固定行。

    Args: node_id, slot, module_types, catalog。
    """
    module_type = module_types.get(node_id)
    if module_type is None:
        return False
    return slot in catalog.slots(module_type).entity_pinned


def _check_array_runs(
    parsed_bindings: Sequence[tuple[BindingDraft, ParsedFieldKey | None]],
    *,
    module_types: dict[uuid.UUID, str],
    catalog: ModuleCatalog,
) -> list[FieldError]:
    """校验列表式数组槽的索引是否从零开始且连续。

    Args: parsed_bindings, module_types, catalog。
    """
    used: defaultdict[tuple[uuid.UUID, str], set[int]] = defaultdict(set)
    anchors: dict[tuple[uuid.UUID, str], BindingDraft] = {}
    for binding, parsed in parsed_bindings:
        if parsed is None or parsed.array_index is None:
            continue
        if _is_entity_pinned(
            binding.node_id,
            parsed.slot,
            module_types=module_types,
            catalog=catalog,
        ):
            continue
        slot = (binding.node_id, parsed.slot)
        used[slot].add(parsed.array_index)
        anchors[slot] = binding
    return [
        FieldError(
            field=at_field(anchors[slot].field_path, "field_key"),
            code="array_index_gap",
            message=f"数组槽的索引必须连续且从 0 起：{slot[1]}",
        )
        for slot, indexes in used.items()
        if indexes != set(range(len(indexes)))
    ]


def _check_kind(binding: BindingDraft) -> list[FieldError]:
    """校验绑定来源种类、必需载荷及派生规格结构。

    Args: binding。
    """
    if binding.source_kind not in SOURCE_KINDS:
        return [
            FieldError(
                field=at_field(binding.field_path, "source_kind"),
                code="source_kind_unknown",
                message=f"绑定来源未注册：{binding.source_kind}",
            )
        ]
    name, message = _REQUIRED_PAYLOAD[binding.source_kind]
    if not _payload_given(binding, name):
        return [
            FieldError(
                field=at_field(binding.field_path, name),
                code="source_payload_missing",
                message=message,
            )
        ]
    return _check_compute(binding)


def _payload_given(binding: BindingDraft, name: str) -> bool:
    """判断绑定是否提供了指定的来源载荷字段。

    Args: binding, name。
    """
    given = {
        "node_key": binding.node_key is not None,
        "static_value_json": binding.has_static_value,
        "compute_json": binding.compute_json is not None,
        "detail_json": binding.detail_json is not None,
    }
    return given[name]


def _check_compute(binding: BindingDraft) -> list[FieldError]:
    """校验派生绑定的运算规格结构是否完整。

    Args: binding。
    """
    if binding.source_kind != "computed":
        return []
    spec = binding.compute_json or {}
    operator = spec.get("op")
    inputs = spec.get("inputs")
    is_well_formed = (
        isinstance(operator, str)
        and operator in COMPUTE_OPS
        and isinstance(inputs, list)
    )
    if is_well_formed:
        return []
    return [
        FieldError(
            field=at_field(binding.field_path, "compute_json"),
            code="compute_spec_invalid",
            message="派生规格要有已注册的 op 与 inputs 数组",
        )
    ]


def _check_point(
    binding: BindingDraft, *, known_node_keys: frozenset[str]
) -> list[FieldError]:
    """校验绑定引用的点位身份格式及其存在性。

    Args: binding, known_node_keys。
    """
    key = _point_key(binding)
    if key is None:
        return []
    name = "node_key" if binding.source_kind == "opcua" else "detail_json"
    try:
        split_node_key(key)
    except InvalidNodeKey:
        return [
            FieldError(
                field=at_field(binding.field_path, name),
                code="node_key_malformed",
                message="点位身份要写成 {source_id}:{point_code}",
            )
        ]
    if key in known_node_keys:
        return []
    return [
        FieldError(
            field=at_field(binding.field_path, name),
            code="point_not_found",
            message=f"点位不存在：{key}",
        )
    ]
