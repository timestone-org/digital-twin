"""单次激活的用户身份与任务、会话和显式令牌绑定。"""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, Final
from uuid import UUID, uuid4

import pytest
from asyncua import ua
from asyncua.common.utils import Buffer, ServiceError
from asyncua.crypto.permission_rules import UserRole
from asyncua.ua.ua_binary import struct_to_binary

from opcua_server.apps.instance.runtime import identity_server
from opcua_server.apps.instance.runtime.identity import InstanceUserManager
from opcua_server.apps.instance.runtime.sessions import (
    SessionRegistry,
    TrackingInternalServer,
)

if TYPE_CHECKING:
    from opcua_server.apps.instance.runtime.sessions import TrackedSession

ACCOUNT: Final[str] = "machine-reader"  # 测试账号用户名
PASSPHRASE: Final[str] = "local test credential"  # 测试账号口令


class Registered:
    """提供固定测试账号与证书校验的目录替身。"""

    def __init__(self, instance_id: UUID) -> None:
        """保存绑定实例标识。Args: instance_id。"""
        self.instance_id = instance_id

    async def accepts_password(
        self, instance_id: UUID, username: str, password: str
    ) -> bool:
        """校验账号密码是否匹配。

        Args: instance_id, username, password。
        """
        return (
            instance_id == self.instance_id
            and username == ACCOUNT
            and password == PASSPHRASE
        )

    async def trusted_subject(
        self, instance_id: UUID, certificate: bytes
    ) -> str | None:
        """校验用户证书并返回受信任主题。Args: instance_id, certificate。"""
        return (
            "CN=Machine"
            if instance_id == self.instance_id and certificate == b"user-token"
            else None
        )


def fixture_session() -> (
    tuple[InstanceUserManager, TrackingInternalServer, TrackedSession]
):
    """创建已装配用户管理器与测试会话的组合。"""
    instance_id = uuid4()
    manager = InstanceUserManager(instance_id, Registered(instance_id))
    server = TrackingInternalServer(SessionRegistry(), manager)
    return manager, server, server.create_session("local-test", external=True)


def account_token(
    password: bytes = PASSPHRASE.encode(),
) -> ua.UserNameIdentityToken:
    """构造测试用账号身份令牌。Args: password。"""
    return ua.UserNameIdentityToken(UserName=ACCOUNT, Password=password)


async def test_account_grant_is_single_use_on_its_session_and_task() -> None:
    """验证账号授权仅在其会话与任务内单次有效。"""
    manager, server, session = fixture_session()
    other = server.create_session("other-local-test", external=True)
    identity = await manager.prepare(session, account_token())

    async def inspect_child_task() -> None:
        """断言子任务无法读取父任务的会话授权。"""
        assert manager.identity_for(session) is None
        assert manager.get_user(server, ACCOUNT, PASSPHRASE) is None

    with manager.grant(session, identity):
        assert manager.identity_for(session) is identity
        assert manager.identity_for(other) is None
        assert manager.get_user(object(), ACCOUNT, PASSPHRASE) is None
        child = asyncio.create_task(inspect_child_task())
        await child
        user = manager.get_user(server, ACCOUNT, PASSPHRASE)
        assert user is not None
        assert (user.name, user.role) == (None, UserRole.User)
        assert manager.get_user(server, ACCOUNT, PASSPHRASE) is None
    assert manager.identity_for(session) is None


@pytest.mark.parametrize(
    ("username", "password"),
    [("different", PASSPHRASE), (ACCOUNT, "other secret"), (ACCOUNT, None)],
)
async def test_account_grant_is_bound_to_the_verified_input(
    username: str, password: str | None
) -> None:
    """验证账号授权绑定到已核验的凭据输入。Args: username, password。"""
    manager, server, session = fixture_session()
    identity = await manager.prepare(session, account_token())
    with manager.grant(session, identity):
        assert manager.get_user(server, username, password) is None


async def test_explicit_anonymous_on_signed_channel_keeps_its_identity() -> (
    None
):
    """验证签名通道上的显式匿名身份保持独立且受策略限制。"""
    manager, server, session = fixture_session()
    identity = await manager.prepare(session, ua.ExtensionObject())
    with manager.grant(session, identity):
        user = manager.get_user(server, certificate=b"channel-certificate")
        assert user is not None
        assert (user.name, user.role) == (None, UserRole.User)
    with manager.grant(session, identity):
        assert (
            manager.get_user(server, username=ACCOUNT, password=PASSPHRASE)
            is None
        )
    server.supported_tokens = (ua.UserNameIdentityToken,)
    with pytest.raises(ServiceError) as rejected:
        await manager.prepare(session, ua.AnonymousIdentityToken())
    assert rejected.value.code == ua.StatusCodes.BadIdentityTokenRejected


async def test_certificate_grant_is_bound_to_the_user_certificate() -> None:
    """验证证书授权仅匹配已核验的用户证书字节。"""
    manager, server, session = fixture_session()
    token = ua.X509IdentityToken(CertificateData=b"user-token")
    identity = await manager.prepare(session, token)
    with manager.grant(session, identity):
        assert (
            manager.get_user(server, certificate=b"channel-certificate") is None
        )
    with manager.grant(session, identity):
        user = manager.get_user(server, certificate=b"user-token")
        assert user is not None
        assert (user.name, user.role) == (None, UserRole.User)


@pytest.mark.parametrize(
    "token",
    [
        account_token(b""),
        account_token(b"different"),
        ua.X509IdentityToken(CertificateData=b"missing"),
        ua.X509IdentityToken(),
        ua.IssuedIdentityToken(),
    ],
)
async def test_unverified_identity_creates_no_grant(token: object) -> None:
    """验证未通过校验的身份令牌不会创建授权。Args: token。"""
    manager, server, session = fixture_session()
    with pytest.raises(ServiceError):
        await manager.prepare(session, token)
    assert manager.get_user(server) is None


async def test_invalid_token_encoding_returns_an_identity_error() -> None:
    """验证编码非法的令牌返回身份无效错误。"""
    manager, _, session = fixture_session()
    with pytest.raises(ServiceError) as rejected:
        await manager.prepare(session, account_token(b"\xff"))
    assert rejected.value.code == ua.StatusCodes.BadIdentityTokenInvalid


async def test_missing_directory_fails_closed_for_named_identities() -> None:
    """验证缺失身份目录时具名身份默认拒绝访问。"""
    manager = InstanceUserManager()
    server = TrackingInternalServer(SessionRegistry(), manager)
    session = server.create_session("local-test", external=True)
    for token in (
        account_token(),
        ua.X509IdentityToken(CertificateData=b"user-token"),
    ):
        with pytest.raises(ServiceError) as rejected:
            await manager.prepare(session, token)
        assert rejected.value.code == ua.StatusCodes.BadUserAccessDenied


async def test_direct_activation_requires_its_own_verified_grant() -> None:
    """验证未获授权直接激活会话会被拒绝。"""
    manager, _, session = fixture_session()
    assert manager.identity_for(session) is None
    with pytest.raises(ServiceError) as rejected:
        session.activate_session(ua.ActivateSessionParameters(), None)
    assert rejected.value.code == ua.StatusCodes.BadUserAccessDenied


@pytest.mark.parametrize(
    ("failure", "status"),
    [
        (
            RuntimeError("directory unavailable"),
            ua.StatusCodes.BadResourceUnavailable,
        ),
        (TimeoutError(), ua.StatusCodes.BadTimeout),
        (
            ServiceError(ua.StatusCodes.BadUserAccessDenied),
            ua.StatusCodes.BadUserAccessDenied,
        ),
    ],
)
async def test_directory_failure_does_not_grant_a_session(
    failure: Exception, status: int
) -> None:
    """验证目录校验异常不会授予会话并映射预期状态码。Args: failure, status。"""

    class Unavailable(Registered):
        """始终抛出预设异常的身份目录替身。"""

        async def accepts_password(
            self, instance_id: UUID, username: str, password: str
        ) -> bool:
            """核对入参后抛出预设故障。

            Args: instance_id, username, password。
            """
            assert instance_id == self.instance_id
            assert username == ACCOUNT
            assert password == PASSPHRASE
            raise failure

    instance_id = uuid4()
    manager = InstanceUserManager(instance_id, Unavailable(instance_id))
    server = TrackingInternalServer(SessionRegistry(), manager)
    session = server.create_session("local-test", external=True)
    params = ua.ActivateSessionParameters(UserIdentityToken=account_token())
    body = Buffer(struct_to_binary(params))
    with pytest.raises(ServiceError) as rejected:
        await identity_server._prepare(manager, session, body)
    assert rejected.value.code == status
    assert manager.identity_for(session) is None


async def test_unreadable_message_cannot_grant_an_identity() -> None:
    """验证不可解析的激活消息无法授予会话身份。"""
    manager, _, session = fixture_session()
    with pytest.raises(ServiceError) as rejected:
        await identity_server._prepare(manager, session, Buffer(b""))
    assert rejected.value.code == ua.StatusCodes.BadIdentityTokenInvalid
    assert manager.identity_for(session) is None


@pytest.mark.parametrize("should_close", [False, True])
async def test_existing_session_keeps_the_upstream_state_error(
    should_close: bool,
) -> None:
    """验证已激活或已关闭会话保留上游状态错误码。Args: should_close。"""
    manager, _, session = fixture_session()
    if should_close:
        await session.close_session()
    else:
        token = account_token()
        verified = await manager.prepare(session, token)
        with manager.grant(session, verified):
            session.activate_session(
                ua.ActivateSessionParameters(UserIdentityToken=token), None
            )
    try:
        with pytest.raises(ServiceError) as rejected:
            session.activate_session(ua.ActivateSessionParameters(), None)
        assert rejected.value.code == ua.StatusCodes.BadSessionIdInvalid
    finally:
        await session.close_session()


async def test_session_display_name_stays_out_of_sdk_logs(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证会话激活日志不泄露账号名与口令。Args: caplog。"""
    manager, server, session = fixture_session()
    token = account_token()
    identity = await manager.prepare(session, token)
    sdk = logging.getLogger("asyncua.server.internal_session")
    sdk.addHandler(caplog.handler)
    try:
        with (
            caplog.at_level(logging.INFO, logger=sdk.name),
            manager.grant(session, identity),
        ):
            session.activate_session(
                ua.ActivateSessionParameters(UserIdentityToken=token), None
            )
        messages = [
            record.getMessage()
            for record in caplog.records
            if record.name == sdk.name
            and record.getMessage().startswith("Activated internal session")
        ]
        assert messages
        assert all(ACCOUNT not in message for message in messages)
        assert all(PASSPHRASE not in message for message in messages)
        assert [r.username for r in server.registry.records()] == [ACCOUNT]
    finally:
        sdk.removeHandler(caplog.handler)
        await session.close_session()


async def test_upstream_user_proof_failure_does_not_register_a_session() -> (
    None
):
    """验证上游用户签名验证失败时不会登记会话。"""

    class RejectingProof(TrackingInternalServer):
        """模拟拒绝 X509 用户证明校验的内部服务替身。"""

        def verify_x509_token(self, *_args: object) -> bytes:
            """始终抛出用户签名无效错误。Args: _args。"""
            raise ServiceError(ua.StatusCodes.BadUserSignatureInvalid)

    instance_id = uuid4()
    manager = InstanceUserManager(instance_id, Registered(instance_id))
    registry = SessionRegistry()
    server = RejectingProof(registry, manager)
    session = server.create_session("local-test", external=True)
    token = ua.X509IdentityToken(CertificateData=b"user-token")
    identity = await manager.prepare(session, token)
    with (
        manager.grant(session, identity),
        pytest.raises(ServiceError) as rejected,
    ):
        session.activate_session(
            ua.ActivateSessionParameters(UserIdentityToken=token), None
        )
    assert rejected.value.code == ua.StatusCodes.BadUserSignatureInvalid
    assert registry.records() == []
    assert manager.get_user(server) is None
