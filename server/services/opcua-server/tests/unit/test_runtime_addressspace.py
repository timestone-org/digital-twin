"""验证地址空间节点增删、命名空间校验与 NodeId 格式化的契约及错误路径。"""

from typing import Any

import pytest
from asyncua import ua

from lib.errors import Conflict
from opcua_server.apps.instance.errors import (
    InstanceStartFailed,
    NodeDeleteFailed,
    NodeValueRejected,
)
from opcua_server.apps.instance.runtime.addressspace import (
    CUSTOM_NAMESPACE_INDEX,
    BuiltNode,
    NodeDefinition,
    add_node,
    delete_node,
    format_node_id,
    register_custom_namespace,
)

DEFINITION = NodeDefinition(  # 测试节点定义
    identifier="plant.x", browse_name="X", data_type="int32"
)


class _FakeServer:
    """模拟节点删除与命名空间注册的服务测试替身。"""

    def __init__(self, *, statuses: list[Any], namespace_index: int) -> None:
        """初始化预设删除状态码与命名空间索引。

        Args: statuses, namespace_index。
        """
        self._statuses = statuses
        self._namespace_index = namespace_index
        self.deleted: list[Any] = []

    async def delete_nodes(self, nodes: list[Any]) -> tuple[list[Any], Any]:
        """记录待删除节点并返回预设状态码。Args: nodes。"""
        self.deleted = list(nodes)
        return nodes, self._statuses

    async def register_namespace(self, _uri: str) -> int:
        """返回预设命名空间索引。Args: _uri。"""
        return self._namespace_index


def _server(
    *, statuses: list[Any] | None = None, namespace_index: int = 2
) -> Any:
    """构造地址空间模拟服务实例。Args: statuses, namespace_index。"""
    return _FakeServer(
        statuses=statuses if statuses is not None else [ua.StatusCode()],
        namespace_index=namespace_index,
    )


async def test_delete_succeeds_when_every_status_is_good() -> None:
    """验证全部状态码正常时删除节点成功执行。"""
    node = BuiltNode(definition=DEFINITION, handle=object())
    server = _server()
    await delete_node(server, node)
    assert server.deleted == [node.handle]


async def test_delete_raises_when_the_server_reports_a_bad_status() -> None:
    """验证服务端返回错误状态码时删除节点抛出异常。"""
    node = BuiltNode(definition=DEFINITION, handle=object())
    bad = ua.StatusCode(ua.StatusCodes.BadNodeIdUnknown)
    with pytest.raises(NodeDeleteFailed, match="未能从地址空间移除"):
        await delete_node(_server(statuses=[bad]), node)


async def test_delete_failure_names_the_offending_node() -> None:
    """验证删除失败异常信息包含目标节点标识。"""
    node = BuiltNode(definition=DEFINITION, handle=object())
    bad = ua.StatusCode(ua.StatusCodes.BadUserAccessDenied)
    with pytest.raises(NodeDeleteFailed, match=DEFINITION.identifier):
        await delete_node(_server(statuses=[bad]), node)


async def test_namespace_index_two_is_accepted() -> None:
    """验证注册自定义命名空间返回约定索引 2 时通过校验。"""
    index = await register_custom_namespace(_server(), "urn:x")
    assert index == CUSTOM_NAMESPACE_INDEX


async def test_unexpected_namespace_index_fails_loudly() -> None:
    """验证命名空间索引非 2 时抛出启动失败异常。"""
    with pytest.raises(InstanceStartFailed, match="索引应为 2"):
        await register_custom_namespace(_server(namespace_index=3), "urn:x")


@pytest.mark.parametrize("identifier", ["0", "1001", "4294967295"])
def test_numeric_definition_uses_a_numeric_node_id(identifier: str) -> None:
    """验证合法数字标识生成数字类型 NodeId。Args: identifier。"""
    definition = NodeDefinition(
        identifier=identifier, browse_name="Number", identifier_kind="numeric"
    )
    assert definition.node_id() == f"ns=2;i={identifier}"


@pytest.mark.parametrize("identifier", ["abc", "-1", "4294967296", "١"])
def test_numeric_definition_rejects_invalid_or_ambiguous_identifiers(
    identifier: str,
) -> None:
    """验证非法或有歧义的数字标识被拒绝。Args: identifier。"""
    definition = NodeDefinition(
        identifier=identifier, browse_name="Number", identifier_kind="numeric"
    )
    with pytest.raises(NodeValueRejected):
        definition.node_id()


def test_unknown_identifier_kind_is_rejected() -> None:
    """验证未知标识类型被拒绝。"""
    with pytest.raises(NodeValueRejected):
        format_node_id("1001", "guid")


@pytest.mark.parametrize("identifier", ["01001", "001001"])
def test_legacy_numeric_definition_preserves_its_numeric_identity(
    identifier: str,
) -> None:
    """验证历史前导零数字标识保留可读身份但禁止新建格式化。Args: identifier。"""
    definition = NodeDefinition(
        identifier=identifier, browse_name="Legacy", identifier_kind="numeric"
    )
    assert definition.node_id() == "ns=2;i=1001"
    with pytest.raises(NodeValueRejected):
        format_node_id(identifier, "numeric")


def test_numeric_zero_is_rejected_for_new_nodes_but_readable_for_legacy() -> (
    None
):
    """验证 numeric 0 历史定义可读但新建格式化被拒绝。"""
    legacy = NodeDefinition(
        identifier="0", browse_name="Zero", identifier_kind="numeric"
    )
    assert legacy.node_id() == "ns=2;i=0"
    with pytest.raises(NodeValueRejected):
        format_node_id("0", "numeric")


async def test_add_node_rejects_null_numeric_zero_before_calling_asyncua() -> (
    None
):
    """验证添加 numeric 0 节点在调用底层前被拒绝。"""
    called = False

    class _Parent:
        """记录是否调用添加变量方法的父节点替身。"""

        async def add_variable(self, *_args: object, **_kwargs: object) -> Any:
            """标记已调用并返回占位对象。Args: _args, _kwargs。"""
            nonlocal called
            called = True
            return object()

    definition = NodeDefinition(
        identifier="0",
        browse_name="Zero",
        data_type="int32",
        identifier_kind="numeric",
    )
    with pytest.raises(NodeValueRejected, match="Null NodeId"):
        await add_node(_Parent(), definition)
    assert not called


async def test_add_node_translates_duplicate_property_browse_name() -> None:
    """验证重复属性 BrowseName 异常映射为冲突错误。"""

    class _Parent:
        """模拟属性重名异常的父节点替身。"""

        async def add_property(self, *_args: object, **_kwargs: object) -> Any:
            """抛出重复 BrowseName 错误。Args: _args, _kwargs。"""
            raise ua.uaerrors.BadBrowseNameDuplicated()

    definition = NodeDefinition(
        identifier="prop-dup",
        browse_name="Unit",
        data_type="string",
        node_class="property",
    )
    with pytest.raises(Conflict, match="属性节点冲突"):
        await add_node(_Parent(), definition)


async def test_add_node_fails_if_runtime_rewrites_node_id() -> None:
    """验证底层返回的 NodeId 与请求不一致时添加失败。"""

    class _FakeHandle:
        """返回不匹配 NodeId 的节点句柄替身。"""

        nodeid = ua.NodeId(99, CUSTOM_NAMESPACE_INDEX)

        async def set_writable(self, _is_writable: bool) -> None:
            """忽略可写标志设置。Args: _is_writable。"""
            return None  # noqa: RET501

    class _Parent:
        """返回假句柄的父节点替身。"""

        async def add_variable(self, *_args: object, **_kwargs: object) -> Any:
            """返回预设节点句柄。Args: _args, _kwargs。"""
            return _FakeHandle()

    definition = NodeDefinition(
        identifier="10",
        browse_name="Ten",
        data_type="int32",
        identifier_kind="numeric",
    )
    with pytest.raises(InstanceStartFailed, match="实际 NodeId"):
        await add_node(_Parent(), definition)
