"""地址空间的错误路径：删除失败与命名空间索引不符。

这两条都是**静默出错**的高发处，用假件把真实现不易构造的失败逼出来：
- `delete_nodes` 删不掉时不抛异常，失败写在返回的状态码里；
- 命名空间索引不是 2 时，全部已下发的 NodeId 会指错节点。
"""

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

DEFINITION = NodeDefinition(
    identifier="plant.x", browse_name="X", data_type="int32"
)


class _FakeServer:
    """只实现被测路径用到的两个方法。"""

    def __init__(self, *, statuses: list[Any], namespace_index: int) -> None:
        self._statuses = statuses
        self._namespace_index = namespace_index
        self.deleted: list[Any] = []

    async def delete_nodes(self, nodes: list[Any]) -> tuple[list[Any], Any]:
        self.deleted = list(nodes)
        return nodes, self._statuses

    async def register_namespace(self, _uri: str) -> int:
        return self._namespace_index


def _server(
    *, statuses: list[Any] | None = None, namespace_index: int = 2
) -> Any:
    return _FakeServer(
        statuses=statuses if statuses is not None else [ua.StatusCode()],
        namespace_index=namespace_index,
    )


async def test_delete_succeeds_when_every_status_is_good() -> None:
    node = BuiltNode(definition=DEFINITION, handle=object())
    server = _server()
    await delete_node(server, node)
    assert server.deleted == [node.handle]


async def test_delete_raises_when_the_server_reports_a_bad_status() -> None:
    """⚠ 参考实现在这里吞掉失败并加了「备选方法」，对外仍报成功。"""
    node = BuiltNode(definition=DEFINITION, handle=object())
    bad = ua.StatusCode(ua.StatusCodes.BadNodeIdUnknown)
    with pytest.raises(NodeDeleteFailed, match="未能从地址空间移除"):
        await delete_node(_server(statuses=[bad]), node)


async def test_delete_failure_names_the_offending_node() -> None:
    node = BuiltNode(definition=DEFINITION, handle=object())
    bad = ua.StatusCode(ua.StatusCodes.BadUserAccessDenied)
    with pytest.raises(NodeDeleteFailed, match=DEFINITION.identifier):
        await delete_node(_server(statuses=[bad]), node)


async def test_namespace_index_two_is_accepted() -> None:
    index = await register_custom_namespace(_server(), "urn:x")
    assert index == CUSTOM_NAMESPACE_INDEX


async def test_unexpected_namespace_index_fails_loudly() -> None:
    """索引不是 2 时静默接受，会让全部 NodeId 指错节点。"""
    with pytest.raises(InstanceStartFailed, match="索引应为 2"):
        await register_custom_namespace(_server(namespace_index=3), "urn:x")


@pytest.mark.parametrize("identifier", ["0", "1001", "4294967295"])
def test_numeric_definition_uses_a_numeric_node_id(identifier: str) -> None:
    definition = NodeDefinition(
        identifier=identifier, browse_name="Number", identifier_kind="numeric"
    )
    assert definition.node_id() == f"ns=2;i={identifier}"


@pytest.mark.parametrize("identifier", ["abc", "-1", "4294967296", "١"])
def test_numeric_definition_rejects_invalid_or_ambiguous_identifiers(
    identifier: str,
) -> None:
    definition = NodeDefinition(
        identifier=identifier, browse_name="Number", identifier_kind="numeric"
    )
    with pytest.raises(NodeValueRejected):
        definition.node_id()


def test_unknown_identifier_kind_is_rejected() -> None:
    with pytest.raises(NodeValueRejected):
        format_node_id("1001", "guid")


@pytest.mark.parametrize("identifier", ["01001", "001001"])
def test_legacy_numeric_definition_preserves_its_numeric_identity(
    identifier: str,
) -> None:
    definition = NodeDefinition(
        identifier=identifier, browse_name="Legacy", identifier_kind="numeric"
    )
    assert definition.node_id() == "ns=2;i=1001"
    with pytest.raises(NodeValueRejected):
        format_node_id(identifier, "numeric")


def test_numeric_zero_is_rejected_for_new_nodes_but_readable_for_legacy() -> (
    None
):
    """numeric 0 保留为 Null NodeId：新建拒绝，历史配置仍可格式化展示。"""
    legacy = NodeDefinition(
        identifier="0", browse_name="Zero", identifier_kind="numeric"
    )
    assert legacy.node_id() == "ns=2;i=0"
    with pytest.raises(NodeValueRejected):
        format_node_id("0", "numeric")


async def test_add_node_rejects_null_numeric_zero_before_calling_asyncua() -> (
    None
):
    """构建地址空间时遇到历史 numeric=0 必须拒绝，不让 asyncua 改写 NodeId。"""
    called = False

    class _Parent:
        async def add_variable(self, *_args: object, **_kwargs: object) -> Any:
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
    """asyncua 报 BadBrowseNameDuplicated 时翻译为 409 Conflict，不泄漏 500。"""

    class _Parent:
        async def add_property(self, *_args: object, **_kwargs: object) -> Any:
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
    """若底层改写了请求 NodeId，add_node 必须响亮失败。"""

    class _FakeHandle:
        nodeid = ua.NodeId(99, CUSTOM_NAMESPACE_INDEX)

        async def set_writable(self, _is_writable: bool) -> None:
            return None

    class _Parent:
        async def add_variable(self, *_args: object, **_kwargs: object) -> Any:
            return _FakeHandle()

    definition = NodeDefinition(
        identifier="10",
        browse_name="Ten",
        data_type="int32",
        identifier_kind="numeric",
    )
    with pytest.raises(InstanceStartFailed, match="实际 NodeId"):
        await add_node(_Parent(), definition)
