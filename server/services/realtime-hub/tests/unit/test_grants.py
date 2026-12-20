"""验证匿名授权登记对并发注销的加锁防护与外键异常映射契约。"""

from types import TracebackType
from typing import Any, Self, cast

import pytest
from realtime_hub.apps.channel.crud import PublicGrantCrud, TopicCrud
from realtime_hub.apps.channel.errors import TopicNotDeclared
from realtime_hub.apps.channel.models import TopicDeclaration
from realtime_hub.apps.channel.services import PublicGrantRegistry
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError

from lib.db import Database

TOPIC = "dashboard:d1"  # 测试用主题名
TICKET_HASH = "a" * 64  # 测试用票据指纹


class _StubDatabase:
    """提供空异步上下文会话的数据库替身。"""

    def session(self) -> Self:
        """返回自身作为异步会话上下文。"""
        return self

    async def __aenter__(self) -> Self:
        """进入异步上下文。"""
        return self

    async def __aexit__(
        self,
        _exc_type: type[BaseException] | None,
        _exc: BaseException | None,
        _traceback: TracebackType | None,
    ) -> None:
        """退出异步上下文。Args: _exc_type, _exc, _traceback。"""
        return None  # noqa: RET501


class _RecordingTopics:
    """记录主题查询调用参数的主题读写替身。"""

    def __init__(self, declaration: TopicDeclaration | None) -> None:
        """保存预置主题声明与调用记录。Args: declaration。"""
        self._declaration = declaration
        self.calls: list[tuple[str, bool]] = []

    async def get_by_topic(
        self,
        _session: object,
        topic: str,
        *,
        should_lock_key_share: bool = False,
    ) -> TopicDeclaration | None:
        """记录查询参数并返回预置主题声明。

        Args: _session, topic, should_lock_key_share。
        """
        self.calls.append((topic, should_lock_key_share))
        return self._declaration


class _RaisingGrants:
    """按配置抛错或计数的匿名授权写入替身。"""

    def __init__(self, error: Exception | None = None) -> None:
        """保存可选异常与调用计数。Args: error。"""
        self._error = error
        self.calls = 0

    async def upsert(
        self,
        _session: object,
        *,
        ticket_hash: str,
        topic: str,
        publisher: str,
    ) -> None:
        """累加调用计数并按需抛出预设异常。

        Args: _session, ticket_hash, topic, publisher。
        """
        del ticket_hash, topic, publisher
        self.calls += 1
        if self._error is not None:
            raise self._error


class _RecordingSession:
    """记录执行语句的异步会话替身。"""

    def __init__(self) -> None:
        """初始化已执行语句列表。"""
        self.statements: list[Any] = []

    async def execute(self, statement: object) -> "_RecordingSession":
        """记录待执行语句并返回自身。Args: statement。"""
        self.statements.append(statement)
        return self

    def scalars(self) -> "_RecordingSession":
        """返回自身以支持链式结果读取。"""
        return self

    def one_or_none(self) -> None:
        """固定返回空结果。"""
        return None  # noqa: RET501


class _PgDriverError(Exception):
    """模拟携带约束名与状态码的驱动异常。"""

    def __init__(
        self,
        message: str,
        *,
        constraint_name: str | None = None,
        sqlstate: str | None = None,
    ) -> None:
        """初始化驱动异常属性。Args: message, constraint_name, sqlstate。"""
        super().__init__(message)
        self.constraint_name = constraint_name
        self.sqlstate = sqlstate


def _fk_integrity_error(
    *,
    constraint_name: str | None = None,
    sqlstate: str | None = None,
    message: str = "foreign key violation",
    is_wrapped: bool = True,
) -> IntegrityError:
    """构造用于测试映射的外键完整性异常。

    Args: constraint_name, sqlstate, message, is_wrapped。
    """
    driver_error = _PgDriverError(
        message, constraint_name=constraint_name, sqlstate=sqlstate
    )
    if is_wrapped:
        orig = Exception(message)
        orig.__cause__ = driver_error
        return IntegrityError("INSERT", {}, orig)
    return IntegrityError("INSERT", {}, driver_error)


async def test_topic_crud_get_by_topic_supports_for_key_share() -> None:
    """验证按主题查询支持追加键共享锁子句。"""
    session = _RecordingSession()
    await TopicCrud().get_by_topic(
        cast("Any", session), TOPIC, should_lock_key_share=True
    )
    await TopicCrud().get_by_topic(
        cast("Any", session), TOPIC, should_lock_key_share=False
    )

    locked_sql = str(
        session.statements[0].compile(dialect=postgresql.dialect())
    )
    plain_sql = str(session.statements[1].compile(dialect=postgresql.dialect()))
    assert "FOR KEY SHARE" in locked_sql
    assert "FOR KEY SHARE" not in plain_sql


async def test_declare_grant_locks_parent_topic_with_for_key_share() -> None:
    """验证登记匿名授权前会对父主题申请键共享锁。"""
    declaration = TopicDeclaration(
        topic=TOPIC, required_code="dashboard:view", publisher="platform"
    )
    topics = _RecordingTopics(declaration)
    grants = _RaisingGrants()
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", grants),
        topics=cast("TopicCrud", topics),
    )

    await registry.declare(
        ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
    )

    assert topics.calls == [(TOPIC, True)]
    assert grants.calls == 1


@pytest.mark.parametrize(
    "error",
    [
        _fk_integrity_error(constraint_name="fk_public_grant_topic"),
        _fk_integrity_error(sqlstate="23503", is_wrapped=False),
        _fk_integrity_error(
            message='violates foreign key constraint "fk_public_grant_topic"',
            is_wrapped=False,
        ),
    ],
)
async def test_declare_grant_maps_topic_fk_violation_to_topic_not_declared(
    error: IntegrityError,
) -> None:
    """验证主题外键冲突被映射为主题未登记异常。Args: error。"""
    declaration = TopicDeclaration(
        topic=TOPIC, required_code="dashboard:view", publisher="platform"
    )
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", _RaisingGrants(error)),
        topics=cast("TopicCrud", _RecordingTopics(declaration)),
    )

    with pytest.raises(TopicNotDeclared):
        await registry.declare(
            ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
        )


async def test_declare_grant_re_raises_unrelated_integrity_error() -> None:
    """验证无关的完整性异常会原样重新抛出。"""
    declaration = TopicDeclaration(
        topic=TOPIC, required_code="dashboard:view", publisher="platform"
    )
    other = _fk_integrity_error(
        constraint_name="uq_public_grant_ticket_hash",
        sqlstate="23505",
        message="duplicate key",
    )
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", _RaisingGrants(other)),
        topics=cast("TopicCrud", _RecordingTopics(declaration)),
    )

    with pytest.raises(IntegrityError):
        await registry.declare(
            ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
        )
