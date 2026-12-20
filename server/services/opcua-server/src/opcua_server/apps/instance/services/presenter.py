"""提供实例与节点的对外视图模型转换及运行时节点定义构建能力。"""

from opcua_server.apps.instance.endpoint import endpoint_url
from opcua_server.apps.instance.errors import NodeValueRejected
from opcua_server.apps.instance.models import Instance, Node
from opcua_server.apps.instance.runtime.addressspace import (
    NodeDefinition,
    format_node_id,
)
from opcua_server.apps.instance.runtime.instance import RunningInstance
from opcua_server.apps.instance.schemas import (
    CertificateOut,
    InstanceOut,
    NodeOut,
)

ACCESS_LEVEL_WRITE = 0x2  # 访问级别的可写标志位

_VALUE_KEY = "value"  # 节点初值存储键名


def wrap_value(value: object | None) -> dict[str, object] | None:
    """将节点初值包装为结构化存储对象。Args: value。"""
    return None if value is None else {_VALUE_KEY: value}


def unwrap_value(stored: dict[str, object] | None) -> object | None:
    """从结构化存储对象中提取节点初值。Args: stored。"""
    return None if stored is None else stored.get(_VALUE_KEY)


def endpoint_url_of(
    row: Instance, host: str, running: RunningInstance | None = None
) -> str:
    """构建实例对外暴露的端点地址。Args: row, host, running。"""
    if running is not None:
        spec = running.spec
        return endpoint_url(host, spec.port, f"/{spec.endpoint_path}")
    return endpoint_url(host, row.port, row.endpoint_path)


def pending_fields_of(
    row: Instance, running: RunningInstance | None
) -> list[str]:
    """计算实例已保存配置与运行态配置之间的差异字段。

    Args: row, running。
    """
    if running is None:
        return []
    spec = running.spec
    differences = {
        "name": row.name != spec.name,
        "namespace_uri": row.namespace_uri != spec.namespace_uri,
        "endpoint_path": row.endpoint_path != f"/{spec.endpoint_path}",
        "port": row.port != spec.port,
        "is_anonymous_allowed": (
            row.is_anonymous_allowed != spec.security.allow_anonymous
        ),
        "security_policies": set(row.security_policies)
        != set(spec.security.policy_names()),
    }
    return sorted(name for name, differs in differences.items() if differs)


def node_id_of(node: Node) -> str:
    """格式化节点的完整 OPC UA NodeId 字符串。Args: node。"""
    try:
        return format_node_id(
            node.identifier, node.identifier_kind, is_canonical=False
        )
    except NodeValueRejected:
        kind = "i" if node.identifier_kind == "numeric" else "s"
        return f"ns=2;{kind}={node.identifier}"


def to_node_out(node: Node) -> NodeOut:
    """将节点记录转换为对外输出模型。Args: node。"""
    return NodeOut(
        id=node.id,
        instance_id=node.instance_id,
        parent_id=node.parent_id,
        browse_name=node.browse_name,
        node_class=node.node_class,
        identifier=node.identifier,
        identifier_kind=node.identifier_kind,
        node_id=node_id_of(node),
        data_type=node.data_type,
        value_rank=node.value_rank,
        array_dimensions=node.array_dimensions,
        access_level=node.access_level,
        initial_value=unwrap_value(node.initial_value),
        description=node.description,
        created_at=node.created_at,
        updated_at=node.updated_at,
    )


def to_instance_out(
    row: Instance,
    *,
    running: RunningInstance | None,
    is_running: bool,
    node_count: int,
    host: str,
) -> InstanceOut:
    """结合运行状态将实例记录转换为对外输出模型。

    Args: row, running, is_running, node_count, host。
    """
    pending_fields = pending_fields_of(row, running)
    return InstanceOut(
        id=row.id,
        name=row.name,
        description=row.description,
        endpoint_path=row.endpoint_path,
        port=row.port,
        namespace_uri=row.namespace_uri,
        security_policies=list(row.security_policies),
        is_anonymous_allowed=row.is_anonymous_allowed,
        is_autostart=row.is_autostart,
        desired_state=row.desired_state,
        is_running=is_running,
        has_pending_restart=running is not None
        and (row.has_pending_restart or bool(pending_fields)),
        pending_fields=pending_fields,
        endpoint_url=endpoint_url_of(row, host, running),
        node_count=node_count,
        session_count=len(running.sessions()) if running is not None else 0,
        certificate=CertificateOut(
            fingerprint=row.certificate_fingerprint,
            subject=row.certificate_subject,
            expires_at=row.certificate_expires_at,
        ),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def definitions_of(nodes: list[Node]) -> tuple[NodeDefinition, ...]:
    """将节点记录列表转换为运行态节点定义元组。Args: nodes。"""
    identifier_of = {node.id: node.identifier for node in nodes}

    def parent_of(node: Node) -> str | None:
        """获取节点的父节点标识。Args: node。"""
        parent_id = node.parent_id
        return None if parent_id is None else identifier_of.get(parent_id)

    return tuple(definition_of(node, parent_of(node)) for node in nodes)


def definition_of(node: Node, parent_identifier: str | None) -> NodeDefinition:
    """将单条节点记录转换为运行态节点定义。

    Args: node, parent_identifier。
    """
    return NodeDefinition(
        identifier=node.identifier,
        browse_name=node.browse_name,
        data_type=node.data_type,
        initial_value=unwrap_value(node.initial_value),
        is_writable=bool(node.access_level & ACCESS_LEVEL_WRITE),
        node_class=node.node_class,
        parent_identifier=parent_identifier,
        identifier_kind=node.identifier_kind,
    )
