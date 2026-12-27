"""验证匿名授权登记的外键异常映射、指纹解析及单语句原子删除契约。"""

from types import TracebackType
from typing import Any, Self, cast

import pytest
from realtime_hub.apps.channel.crud import (
    PublicGrantCrud,
    SubscriptionCrud,
    TopicCrud,
)
from realtime_hub.apps.channel.errors import TopicNotDeclared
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


class _RaisingGrants:
    """按配置抛错或记录查询的匿名授权写入替身。"""

    def __init__(
        self,
        error: Exception | None = None,
        *,
        resolved_topic: str | None = None,
    ) -> None:
        """保存可选异常、解析结果与调用记录。Args: error, resolved_topic。"""
        self._error = error
        self._resolved_topic = resolved_topic
        self.calls = 0
        self.resolved_hashes: list[str] = []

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

    async def topic_of(self, _session: object, ticket_hash: str) -> str | None:
        """记录查询的票据指纹并返回预设主题。Args: _session, ticket_hash。"""
        self.resolved_hashes.append(ticket_hash)
        return self._resolved_topic


class _RecordingSession:
    """记录执行语句并返回预设影响行数的异步会话替身。"""

    def __init__(self, *, rowcount: int = 0) -> None:
        """初始化已执行语句列表与模拟受影响行数。Args: rowcount。"""
        self.statements: list[Any] = []
        self.rowcount = rowcount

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
    """模拟携带约束名与状态码的 PostgreSQL 驱动异常。"""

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


class _MysqlDriverError(Exception):
    """模拟携带整型错误号的 MySQL 驱动异常。"""

    def __init__(self, errno: int, message: str) -> None:
        """初始化 MySQL 驱动异常属性。Args: errno, message。"""
        super().__init__(errno, message)
        self.errno = errno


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


def _mysql_fk_integrity_error() -> IntegrityError:
    """构造 MySQL 外键冲突完整性异常。"""
    driver_error = _MysqlDriverError(
        1452,
        "Cannot add or update a child row: a foreign key constraint fails "
        "(`dt`.`public_grant`, CONSTRAINT `fk_public_grant_topic` "
        "FOREIGN KEY (`topic`) REFERENCES `topic_declaration` (`topic`))",
    )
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


async def test_declare_grant_upserts_directly_without_topic_precheck() -> None:
    """验证登记匿名授权直接执行单次 upsert 并由外键保证父主题存在。"""
    grants = _RaisingGrants()
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", grants),
    )

    await registry.declare(
        ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
    )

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
        _mysql_fk_integrity_error(),
    ],
)
async def test_declare_grant_maps_topic_fk_violation_to_topic_not_declared(
    error: IntegrityError,
) -> None:
    """验证主题外键冲突被映射为主题未登记异常。Args: error。"""
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", _RaisingGrants(error)),
    )

    with pytest.raises(TopicNotDeclared):
        await registry.declare(
            ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
        )


async def test_declare_grant_re_raises_unrelated_integrity_error() -> None:
    """验证无关的完整性异常会原样重新抛出。"""
    other = _fk_integrity_error(
        constraint_name="uq_public_grant_ticket_hash",
        sqlstate="23505",
        message="duplicate key",
    )
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", _RaisingGrants(other)),
    )

    with pytest.raises(IntegrityError):
        await registry.declare(
            ticket_hash=TICKET_HASH, topic=TOPIC, publisher="platform"
        )


async def test_resolve_hash_queries_crud_with_precomputed_fingerprint() -> None:
    """验证按指纹解析授权直接透传已计算指纹至仓储层。"""
    grants = _RaisingGrants(resolved_topic=TOPIC)
    registry = PublicGrantRegistry(
        database=cast("Database", _StubDatabase()),
        grants=cast("PublicGrantCrud", grants),
    )

    assert await registry.resolve_hash(TICKET_HASH) == TOPIC
    assert grants.resolved_hashes == [TICKET_HASH]


async def test_delete_by_hash_uses_single_atomic_delete() -> None:
    """验证按票据指纹删除仅执行单条原子删除并反映真实删除结果。"""
    hit = _RecordingSession(rowcount=1)
    assert (
        await PublicGrantCrud().delete_by_hash(cast("Any", hit), TICKET_HASH)
        is True
    )
    compiled = str(hit.statements[0].compile(dialect=postgresql.dialect()))
    assert len(hit.statements) == 1
    assert "DELETE FROM" in compiled

    miss = _RecordingSession(rowcount=0)
    assert (
        await PublicGrantCrud().delete_by_hash(cast("Any", miss), TICKET_HASH)
        is False
    )
    assert len(miss.statements) == 1


async def test_drop_replica_uses_single_atomic_delete() -> None:
    """验证清理副本订阅仅执行单条原子删除并返回准确行数。"""
    hit = _RecordingSession(rowcount=3)
    assert (
        await SubscriptionCrud().drop_replica(cast("Any", hit), "replica-a")
        == 3
    )
    compiled = str(hit.statements[0].compile(dialect=postgresql.dialect()))
    assert len(hit.statements) == 1
    assert "DELETE FROM" in compiled

    empty = _RecordingSession(rowcount=0)
    assert (
        await SubscriptionCrud().drop_replica(cast("Any", empty), "replica-a")
        == 0
    )
    assert len(empty.statements) == 1
