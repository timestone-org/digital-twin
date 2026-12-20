"""提供实例地址空间的节点定义校验、构建、读写与删除能力。"""

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any, cast

from asyncua import Server, ua

from lib.errors import Conflict
from opcua_server.apps.instance.errors import (
    InstanceStartFailed,
    NodeDeleteFailed,
    NodeIdentifierTaken,
    NodeNotFound,
    NodeValueRejected,
)
from opcua_server.apps.instance.runtime.datatypes import (
    coerce,
    default_value,
    require_finite_json,
    variant_type,
)

CUSTOM_NAMESPACE_INDEX = 2  # 自定义命名空间索引
NUMERIC_IDENTIFIER_MAX = 2**32 - 1  # 数值标识上限

NODE_CLASS_OBJECT = "object"  # 对象节点类别
NODE_CLASS_VARIABLE = "variable"  # 变量节点类别
NODE_CLASS_PROPERTY = "property"  # 属性节点类别
# 带值节点类别集合
VALUED_CLASSES = frozenset({NODE_CLASS_VARIABLE, NODE_CLASS_PROPERTY})
# 运行时支持构建的节点类别
BUILDABLE_CLASSES = frozenset({NODE_CLASS_OBJECT}) | VALUED_CLASSES
FALLBACK_DATA_TYPE = "string"  # 默认值类型


@dataclass(frozen=True)
class NodeDefinition:
    """定义地址空间节点的结构、标识与值约束。"""

    identifier: str
    browse_name: str
    data_type: str | None = None
    initial_value: object | None = None
    is_writable: bool = True
    node_class: str = NODE_CLASS_VARIABLE
    parent_identifier: str | None = None
    identifier_kind: str = "string"

    def node_id(self) -> str:
        """返回自定义命名空间下的完整节点标识。"""
        return format_node_id(
            self.identifier, self.identifier_kind, is_canonical=False
        )

    def qualified_name(self) -> str:
        """返回带自定义命名空间索引的浏览名。"""
        return f"{CUSTOM_NAMESPACE_INDEX}:{self.browse_name}"

    @property
    def effective_data_type(self) -> str | None:
        """返回带值节点生效的数据类型，无值节点返回空。"""
        return _data_type_of(self) if self.has_value() else None

    def pending_fields(self, active: "NodeDefinition") -> set[str]:
        """比较与运行中节点的差异，返回需重启生效的字段名。Args: active。"""
        differences = {
            "browse_name": self.browse_name != active.browse_name,
            "data_type": self.effective_data_type != active.effective_data_type,
            "initial_value": (
                self.initial_value != active.initial_value
                or type(self.initial_value) is not type(active.initial_value)
            ),
        }
        return {name for name, differs in differences.items() if differs}

    def matches(self, active: "NodeDefinition | None") -> bool:
        """判断节点定义及初值类型是否与运行中节点一致。Args: active。"""
        if active is None:
            return False
        return (
            self.identifier == active.identifier
            and self.identifier_kind == active.identifier_kind
            and self.browse_name == active.browse_name
            and self.node_class == active.node_class
            and self.parent_identifier == active.parent_identifier
            and self.effective_data_type == active.effective_data_type
            and self.initial_value == active.initial_value
            and type(self.initial_value) is type(active.initial_value)
            and (not self.has_value() or self.is_writable == active.is_writable)
        )

    def has_value(self) -> bool:
        """判断该节点类别是否携带数值。"""
        return self.node_class in VALUED_CLASSES


@dataclass(frozen=True)
class BuiltNode:
    """保存已构建节点的定义与运行时句柄。"""

    definition: NodeDefinition
    handle: Any


def format_node_id(
    identifier: str, identifier_kind: str, *, is_canonical: bool = True
) -> str:
    """校验节点标识并生成完整节点标识。

    Args: identifier, identifier_kind, is_canonical。
    """
    if identifier_kind == "string":
        return f"ns={CUSTOM_NAMESPACE_INDEX};s={identifier}"
    if identifier_kind != "numeric":
        raise NodeValueRejected("不支持的节点标识种类")
    if not identifier.isascii() or not identifier.isdecimal():
        raise NodeValueRejected("numeric 标识必须是 UInt32 十进制整数")
    try:
        number = int(identifier)
    except ValueError as error:
        raise NodeValueRejected(
            "numeric 标识必须是 UInt32 十进制整数"
        ) from error
    if not 0 <= number <= NUMERIC_IDENTIFIER_MAX:
        raise NodeValueRejected("numeric 标识必须在 UInt32 范围内")
    if is_canonical and (number < 1 or str(number) != identifier):
        raise NodeValueRejected(
            "numeric 标识必须在 1 到 4294967295 范围内且不带前导零"
        )
    return f"ns={CUSTOM_NAMESPACE_INDEX};i={number}"


def validate_initial_value(
    value: object | None, data_type: str | None, node_class: str
) -> None:
    """校验节点初值与声明的数据类型是否兼容。

    Args: value, data_type, node_class。
    """
    require_finite_json(value)
    if node_class not in VALUED_CLASSES:
        return
    effective_type = data_type or FALLBACK_DATA_TYPE
    variant_type(effective_type)
    if value is not None:
        coerce(value, effective_type)


async def register_custom_namespace(server: Server, uri: str) -> int:
    """注册实例自定义命名空间并校验其索引。Args: server, uri。"""
    index = cast(int, await cast(Any, server).register_namespace(uri))
    if index != CUSTOM_NAMESPACE_INDEX:
        raise InstanceStartFailed(
            f"自定义命名空间的索引应为 {CUSTOM_NAMESPACE_INDEX}，实得 {index}"
        )
    return index


def order_by_depth(
    definitions: list[NodeDefinition],
) -> list[NodeDefinition]:
    """按父节点优先顺序排列节点定义，缺父节点或成环时报错。

    Args: definitions。
    """
    known = {definition.identifier for definition in definitions}
    for definition in definitions:
        parent = definition.parent_identifier
        if parent is not None and parent not in known:
            raise NodeNotFound(
                f"节点 {definition.identifier} 的父节点 {parent} 不存在"
            )
    ordered: list[NodeDefinition] = []
    placed: set[str] = set()
    remaining = list(definitions)
    while remaining:
        ready = [
            definition
            for definition in remaining
            if definition.parent_identifier is None
            or definition.parent_identifier in placed
        ]
        if not ready:
            stuck = sorted(item.identifier for item in remaining)
            raise InstanceStartFailed(f"节点的父子关系成环：{stuck}")
        ordered.extend(ready)
        placed.update(definition.identifier for definition in ready)
        ready_ids = {definition.identifier for definition in ready}
        remaining = [
            definition
            for definition in remaining
            if definition.identifier not in ready_ids
        ]
    return ordered


async def build_nodes(
    server: Server, definitions: list[NodeDefinition]
) -> dict[str, BuiltNode]:
    """根据节点定义构建地址空间节点树。Args: server, definitions。"""
    seen: set[str] = set()
    for definition in definitions:
        node_id = definition.node_id()
        if node_id in seen:
            raise NodeIdentifierTaken(
                f"标识 {definition.identifier} 在本实例内重复"
            )
        seen.add(node_id)
    built: dict[str, BuiltNode] = {}
    root = server.get_objects_node()
    for definition in order_by_depth(definitions):
        parent = _parent_handle(root, built, definition)
        built[definition.identifier] = await add_node(parent, definition)
    return built


def _parent_handle(
    root: Any, built: dict[str, BuiltNode], definition: NodeDefinition
) -> Any:
    """获取父节点句柄，未指定父节点时返回根节点。

    Args: root, built, definition。
    """
    parent = definition.parent_identifier
    if parent is None:
        return root
    found = built.get(parent)
    if found is None:
        raise NodeNotFound(
            f"节点 {definition.identifier} 的父节点 {parent} 不存在"
        )
    return found.handle


async def add_node(parent: Any, definition: NodeDefinition) -> BuiltNode:
    """在指定父节点下创建新节点并返回构建结果。Args: parent, definition。"""
    if definition.node_class not in BUILDABLE_CLASSES:
        raise InstanceStartFailed(
            f"不支持的节点类别 {definition.node_class}"
            f"（可建：{sorted(BUILDABLE_CLASSES)}）"
        )
    node_id = definition.node_id()
    parsed_node_id = cast(Any, ua.NodeId).from_string(node_id)
    if cast(bool, parsed_node_id.has_null_identifier()):
        raise NodeValueRejected(
            "numeric 标识 0 在 OPC UA 中保留为 Null NodeId，无法构建地址空间"
        )
    try:
        built = (
            BuiltNode(
                definition=definition,
                handle=await parent.add_object(
                    node_id, definition.qualified_name()
                ),
            )
            if definition.node_class == NODE_CLASS_OBJECT
            else await _add_valued(parent, definition, node_id)
        )
    except ua.uaerrors.BadBrowseNameDuplicated as error:
        raise Conflict(
            f"节点 {definition.identifier} 的浏览名 {definition.browse_name} "
            "在同一父节点下与属性节点冲突"
        ) from error
    actual_node_id = cast(str, built.handle.nodeid.to_string())
    if actual_node_id != node_id:
        raise InstanceStartFailed(
            f"节点 {definition.identifier} 的实际 NodeId {actual_node_id} "
            f"与预期 {node_id} 不一致"
        )
    return built


async def _add_valued(
    parent: Any, definition: NodeDefinition, node_id: str
) -> BuiltNode:
    """创建带值节点并设置其读写权限。Args: parent, definition, node_id。"""
    factory = (
        parent.add_property
        if definition.node_class == NODE_CLASS_PROPERTY
        else parent.add_variable
    )
    handle = await factory(
        node_id,
        definition.qualified_name(),
        _initial_of(definition),
        varianttype=variant_type(_data_type_of(definition)),
    )
    if definition.is_writable:
        await handle.set_writable(True)
    return BuiltNode(definition=definition, handle=handle)


def _data_type_of(definition: NodeDefinition) -> str:
    """获取带值节点生效的数据类型。Args: definition。"""
    return definition.data_type or FALLBACK_DATA_TYPE


async def rewrite_writable(node: BuiltNode, *, is_writable: bool) -> BuiltNode:
    """更新已构建节点的可写状态并返回更新后的条目。

    Args: node, is_writable。
    """
    await node.handle.set_writable(is_writable)
    return BuiltNode(
        definition=replace(node.definition, is_writable=is_writable),
        handle=node.handle,
    )


def subtree_of(nodes: Mapping[str, BuiltNode], identifier: str) -> list[str]:
    """返回指定节点及其全部后代标识，按子先父后排列。

    Args: nodes, identifier。
    """
    children: dict[str, list[str]] = {}
    for key, node in nodes.items():
        parent = node.definition.parent_identifier
        if parent is not None:
            children.setdefault(parent, []).append(key)
    ordered: list[str] = []

    def walk(current: str) -> None:
        """按后序收集指定节点及其子节点标识。Args: current。"""
        for child in sorted(children.get(current, ())):
            walk(child)
        ordered.append(current)

    walk(identifier)
    return ordered


async def delete_node(server: Server, node: BuiltNode) -> None:
    """从运行中的地址空间移除指定节点。Args: server, node。"""
    outcome = await cast(Any, server).delete_nodes([node.handle])
    statuses = cast(tuple[Any, Any], outcome)[1]
    bad = [
        status
        for status in cast(list[Any], statuses)
        if not cast(bool, status.is_good())
    ]
    if bad:
        raise NodeDeleteFailed(
            f"节点 {node.definition.identifier} 未能从地址空间移除："
            f"{cast(str, bad[0].name)}"
        )


def _initial_of(definition: NodeDefinition) -> object:
    """返回节点创建时使用的有效初值。Args: definition。"""
    data_type = _data_type_of(definition)
    if definition.initial_value is None:
        return default_value(data_type)
    return coerce(definition.initial_value, data_type)


async def write_node_value(node: BuiltNode, value: object) -> object:
    """校验并写入节点值，返回生效值。Args: node, value。"""
    data_type = _data_type_of(node.definition)
    coerced = coerce(value, data_type)
    await node.handle.write_value(ua.Variant(coerced, variant_type(data_type)))
    return coerced


async def read_node_value(node: BuiltNode) -> object:
    """读取节点当前值，仅在节点不存在时上抛错误。Args: node。"""
    read_data_value = getattr(node.handle, "read_data_value", None)
    if callable(read_data_value):
        data_value = await cast(Any, read_data_value)(raise_on_bad_status=False)
        status = getattr(data_value, "StatusCode", None)
        if status is not None and status.value in (
            ua.StatusCodes.BadNodeIdUnknown,
            ua.StatusCodes.BadNodeIdInvalid,
        ):
            raise ua.UaStatusCodeError(status.value)
        variant = getattr(data_value, "Value", None)
        return None if variant is None else cast(object, variant.Value)
    return cast(object, await node.handle.read_value())
