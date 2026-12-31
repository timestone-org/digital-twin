"""固定版本 asyncua 的会话跟踪、身份激活及地址空间扩展契约。"""

import inspect
from importlib.metadata import version

from asyncua import Server, ua
from asyncua.common import manage_nodes
from asyncua.common.node import Node
from asyncua.common.utils import Buffer
from asyncua.server.address_space import AttributeService
from asyncua.server.internal_server import InternalServer
from asyncua.server.internal_session import InternalSession
from asyncua.server.uaprocessor import UaProcessor

from opcua_server.apps.instance.runtime.sessions import (
    SessionRegistry,
    TrackedSession,
    TrackingInternalServer,
)

PINNED_VERSION = "1.1.8"  # 契约锁定的 asyncua 版本号


def test_pinned_version_is_the_one_installed() -> None:
    """验证当前安装的 asyncua 版本与契约锁定版本一致。"""
    assert version("asyncua") == PINNED_VERSION


def test_server_accepts_an_injected_internal_server() -> None:
    """验证 Server 初始化支持注入自定义内部服务实例。"""
    parameters = inspect.signature(Server.__init__).parameters
    assert "iserver" in parameters


def test_create_session_keeps_its_three_parameters() -> None:
    """验证 InternalServer.create_session 保留预期参数列表。"""
    parameters = inspect.signature(InternalServer.create_session).parameters
    assert list(parameters) == ["self", "name", "user", "external"]


def test_create_session_is_not_a_coroutine() -> None:
    """验证 InternalServer.create_session 保持同步方法契约。"""
    assert not inspect.iscoroutinefunction(InternalServer.create_session)


def test_activate_session_keeps_its_two_parameters() -> None:
    """验证 InternalSession.activate_session 保留预期参数列表。"""
    parameters = inspect.signature(InternalSession.activate_session).parameters
    assert list(parameters) == ["self", "params", "peer_certificate"]


def test_activate_session_is_synchronous() -> None:
    """验证 InternalSession.activate_session 保持同步方法契约。"""
    assert not inspect.iscoroutinefunction(InternalSession.activate_session)


def test_close_session_is_a_coroutine_with_delete_subs() -> None:
    """验证 InternalSession.close_session 为带 delete_subs 参数的协程。"""
    parameters = inspect.signature(InternalSession.close_session).parameters
    assert list(parameters) == ["self", "delete_subs"]
    assert inspect.iscoroutinefunction(InternalSession.close_session)


def test_connection_count_is_a_class_attribute_and_stays_unused() -> None:
    """验证连接计数字段仍为 InternalSession 的类属性。"""
    assert "_current_connections" in vars(InternalSession)


def test_uaprocessor_takes_the_peer_name_from_the_transport() -> None:
    """验证 UaProcessor 从传输层读取对端地址。"""
    source = inspect.getsource(UaProcessor.__init__)
    assert 'get_extra_info("peername")' in source


def test_uaprocessor_passes_its_name_into_create_session() -> None:
    """验证 UaProcessor 调用 create_session 时传入对端名称。"""
    source = inspect.getsource(UaProcessor)
    assert "self.iserver.create_session(self.name" in source


def test_our_server_subclass_produces_tracked_sessions() -> None:
    """验证自定义内部服务子类创建的会话带有注册表关联。"""
    registry = SessionRegistry()
    server = TrackingInternalServer(registry)
    session = server.create_session(("10.0.0.2", 51234))
    assert isinstance(session, TrackedSession)
    assert session.registry is registry


def test_our_session_is_still_an_internal_session() -> None:
    """验证跟踪会话子类保持对 InternalSession 的继承关系。"""
    registry = SessionRegistry()
    session = TrackingInternalServer(registry).create_session("peer")
    assert isinstance(session, InternalSession)


def test_close_session_keeps_the_upstream_parameter_name() -> None:
    """验证 close_session 保留上游 delete_subs 参数名。"""
    signature = inspect.signature(InternalSession.close_session)
    assert list(signature.parameters) == ["self", "delete_subs"]


def test_create_session_is_called_with_the_external_keyword() -> None:
    """验证 UaProcessor 使用 external 关键字参数调用 create_session。"""
    source = inspect.getsource(UaProcessor)
    assert "create_session(self.name, external=True)" in source


def test_delete_nodes_reports_failure_in_its_return_value() -> None:
    """验证 delete_nodes 通过返回结果状态码报告删除失败。"""
    signature = inspect.signature(Server.delete_nodes)
    assert list(signature.parameters) == ["self", "nodes", "recursive"]
    source = inspect.getsource(manage_nodes.delete_nodes)
    assert "return list(nodes), await session.delete_nodes(params)" in source


def test_status_code_exposes_is_good() -> None:
    """验证状态码对象提供 is_good 判定方法。"""
    assert ua.StatusCode().is_good()
    assert not ua.StatusCode(ua.StatusCodes.BadNodeIdUnknown).is_good()


def test_set_writable_toggles_current_write_on_both_access_attributes() -> None:
    """验证 Node.set_writable 同步切换两个访问属性的可写位。"""
    source = inspect.getsource(Node.set_writable)
    for attribute in ("AccessLevel", "UserAccessLevel"):
        bit = f"ua.AttributeIds.{attribute}, ua.AccessLevel.CurrentWrite"
        assert f"set_attr_bit({bit})" in source
        assert f"unset_attr_bit({bit})" in source


def test_write_extension_preserves_signature_and_permissions() -> None:
    """验证属性写入入口保持协程签名与管理员角色校验契约。"""
    signature = inspect.signature(InternalSession.write)
    assert list(signature.parameters) == ["self", "params"]
    assert inspect.iscoroutinefunction(InternalSession.write)
    source = inspect.getsource(AttributeService.write)
    permission = source.index("if user.role != UserRole.Admin:")
    mutation = source.index("self._aspace.write_attribute_value")
    assert permission < mutation
    assert "ua.AttributeIds.AccessLevel" in source
    assert "ua.AttributeIds.UserAccessLevel" in source


def test_activation_dispatch_preserves_the_decoded_request_hook() -> None:
    """验证 UaProcessor 消息分发方法保持异步签名与参数列表。"""
    dispatch = UaProcessor._process_message
    assert inspect.iscoroutinefunction(dispatch)
    assert list(inspect.signature(dispatch).parameters) == [
        "self",
        "typeid",
        "requesthdr",
        "seqhdr",
        "body",
    ]


def test_activation_reads_a_copy_of_the_request_for_identity_lookup() -> None:
    """验证 Buffer.copy 生成独立读取游标的副本。"""
    from_copy = Buffer(b"session")
    duplicate = from_copy.copy()
    assert duplicate.read(2) == b"se"
    assert from_copy.read(2) == b"se"
