"""提供跨关系型数据库方言的错误分类与约束名提取能力。"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum

from sqlalchemy.exc import DBAPIError, PendingRollbackError


class DbErrorKind(StrEnum):
    """表示归一化后的数据库错误语义类别。"""

    UNIQUE_VIOLATION = "unique_violation"
    FK_VIOLATION = "fk_violation"
    CHECK_VIOLATION = "check_violation"
    NOT_NULL_VIOLATION = "not_null_violation"
    DATA_EXCEPTION = "data_exception"
    DEADLOCK = "deadlock"
    LOCK_TIMEOUT = "lock_timeout"
    STATEMENT_TIMEOUT = "statement_timeout"
    COMMIT_OUTCOME_UNKNOWN = "commit_outcome_unknown"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class ClassifiedDbError:
    """描述归一化后的数据库异常分类结果。"""

    kind: DbErrorKind
    constraint_name: str | None = None
    sqlstate: str | None = None
    vendor_code: int | None = None
    is_confirmed_rollback: bool = False
    is_outcome_unknown: bool = False


_PG_CONFIRMED_ROLLBACK = frozenset({"40000", "40001", "40002", "40P01"})
_PG_OUTCOME_UNKNOWN = frozenset({"08007", "40003"})

_MYSQL_UNIQUE_ERRNOS = frozenset({1062, 1586})  # 唯一约束冲突错误号
_MYSQL_FK_ERRNOS = frozenset({1451, 1452, 1216, 1217})  # 外键约束错误号
_MYSQL_CHECK_ERRNOS = frozenset({3819})  # 检查约束错误号
_MYSQL_NOT_NULL_ERRNOS = frozenset({1048, 1364})  # 非空约束错误号
_MYSQL_DATA_ERRNOS = frozenset({1264, 1292, 1366, 1406, 3140, 3141})
_MYSQL_DEADLOCK_ERRNOS = frozenset({1213})  # 死锁回滚错误号
_MYSQL_LOCK_TIMEOUT_ERRNOS = frozenset({1205, 3572})  # 锁超时错误号
_MYSQL_STMT_TIMEOUT_ERRNOS = frozenset({1317, 3024})  # 语句超时错误号
_MYSQL_UNKNOWN_OUTCOME_ERRNOS = frozenset({2006, 2013})  # 连接中断错误号

_MYSQL_UNIQUE_KEY = re.compile(r"for key '(?:[^'.]+\.)?([^']+)'")
_MYSQL_FK_CONSTRAINT = re.compile(r"CONSTRAINT `([^`]+)`")
_MYSQL_CHECK_CONSTRAINT = re.compile(r"Check constraint '([^']+)'")


def extract_driver_error(error: BaseException) -> BaseException:
    """提取包装在 SQLAlchemy 异常中的底层驱动异常。

    Args: error。
    """
    if isinstance(error, DBAPIError) and error.orig is not None:
        return error.orig
    return error


def extract_pg_sqlstate(orig: BaseException) -> str | None:
    """提取 PostgreSQL 驱动异常携带的 SQLSTATE 码。

    Args: orig。
    """
    for candidate in (orig, getattr(orig, "__cause__", None)):
        if candidate is None:
            continue
        state = getattr(candidate, "sqlstate", None) or getattr(
            candidate, "pgcode", None
        )
        if isinstance(state, str) and state:
            return state
    return None


def extract_mysql_errno(orig: BaseException) -> int | None:
    """提取 MySQL 驱动异常携带的整型错误号。

    Args: orig。
    """
    for candidate in (orig, getattr(orig, "__cause__", None)):
        if candidate is None:
            continue
        errno = getattr(candidate, "errno", None)
        if isinstance(errno, int):
            return errno
        args = getattr(candidate, "args", ())
        if isinstance(args, tuple) and args and isinstance(args[0], int):
            return args[0]
    return None


def extract_constraint_name(orig: BaseException) -> str | None:
    """从驱动异常属性或标准错误文本中提取约束名称。

    Args: orig。
    """
    for candidate in (orig, getattr(orig, "__cause__", None)):
        if candidate is None:
            continue
        name = getattr(candidate, "constraint_name", None)
        if isinstance(name, str) and name:
            return name
    message = str(orig)
    for pattern in (
        _MYSQL_UNIQUE_KEY,
        _MYSQL_FK_CONSTRAINT,
        _MYSQL_CHECK_CONSTRAINT,
    ):
        matched = pattern.search(message)
        if matched is not None:
            return matched.group(1)
    return None


def _classify_pg_extracted(
    orig: BaseException, state: str | None, is_invalidated: bool
) -> ClassifiedDbError:
    """基于已提取的 PostgreSQL 异常状态完成归一化分类。

    Args: orig, state, is_invalidated。
    """
    constraint = extract_constraint_name(orig)
    if is_invalidated or state in _PG_OUTCOME_UNKNOWN:
        return ClassifiedDbError(
            kind=DbErrorKind.COMMIT_OUTCOME_UNKNOWN,
            constraint_name=constraint,
            sqlstate=state,
            is_outcome_unknown=True,
        )
    if state is None:
        return ClassifiedDbError(
            kind=DbErrorKind.UNKNOWN, constraint_name=constraint
        )
    return _classify_pg_sqlstate(state, constraint)


def classify_postgres_error(error: BaseException) -> ClassifiedDbError:
    """按 PostgreSQL SQLSTATE 规则对异常进行语义分类。

    Args: error。
    """
    if isinstance(error, PendingRollbackError):
        return ClassifiedDbError(
            kind=DbErrorKind.UNKNOWN, is_confirmed_rollback=True
        )
    is_invalidated = (
        isinstance(error, DBAPIError) and error.connection_invalidated
    )
    orig = extract_driver_error(error)
    return _classify_pg_extracted(
        orig, extract_pg_sqlstate(orig), is_invalidated
    )


def _classify_pg_sqlstate(
    state: str, constraint: str | None
) -> ClassifiedDbError:
    """将非空 PostgreSQL SQLSTATE 映射为归一化分类结果。

    Args: state, constraint。
    """
    mapping: dict[str, tuple[DbErrorKind, bool]] = {
        "23505": (DbErrorKind.UNIQUE_VIOLATION, True),
        "23503": (DbErrorKind.FK_VIOLATION, True),
        "23514": (DbErrorKind.CHECK_VIOLATION, True),
        "23502": (DbErrorKind.NOT_NULL_VIOLATION, True),
        "55P03": (DbErrorKind.LOCK_TIMEOUT, False),
        "57014": (DbErrorKind.STATEMENT_TIMEOUT, False),
    }
    if state in mapping:
        kind, confirmed = mapping[state]
        return ClassifiedDbError(
            kind=kind,
            constraint_name=constraint,
            sqlstate=state,
            is_confirmed_rollback=confirmed,
        )
    if state in _PG_CONFIRMED_ROLLBACK:
        kind = (
            DbErrorKind.DEADLOCK
            if state in {"40P01", "40001"}
            else DbErrorKind.UNKNOWN
        )
        return ClassifiedDbError(
            kind=kind,
            constraint_name=constraint,
            sqlstate=state,
            is_confirmed_rollback=True,
        )
    if state.startswith("23"):
        return ClassifiedDbError(
            kind=DbErrorKind.UNKNOWN,
            constraint_name=constraint,
            sqlstate=state,
            is_confirmed_rollback=True,
        )
    if state.startswith("22"):
        return ClassifiedDbError(
            kind=DbErrorKind.DATA_EXCEPTION,
            constraint_name=constraint,
            sqlstate=state,
            is_confirmed_rollback=True,
        )
    return ClassifiedDbError(
        kind=DbErrorKind.UNKNOWN, constraint_name=constraint, sqlstate=state
    )


def _classify_mysql_extracted(
    orig: BaseException, errno: int | None, is_invalidated: bool
) -> ClassifiedDbError:
    """基于已提取的 MySQL 异常错误号完成归一化分类。

    Args: orig, errno, is_invalidated。
    """
    constraint = extract_constraint_name(orig)
    if is_invalidated or errno in _MYSQL_UNKNOWN_OUTCOME_ERRNOS:
        return ClassifiedDbError(
            kind=DbErrorKind.COMMIT_OUTCOME_UNKNOWN,
            constraint_name=constraint,
            vendor_code=errno,
            is_outcome_unknown=True,
        )
    if errno is None:
        return ClassifiedDbError(
            kind=DbErrorKind.UNKNOWN, constraint_name=constraint
        )
    return _classify_mysql_errno(errno, constraint)


def classify_mysql_error(error: BaseException) -> ClassifiedDbError:
    """按 MySQL 错误号规则对异常进行语义分类。

    Args: error。
    """
    if isinstance(error, PendingRollbackError):
        return ClassifiedDbError(
            kind=DbErrorKind.UNKNOWN, is_confirmed_rollback=True
        )
    is_invalidated = (
        isinstance(error, DBAPIError) and error.connection_invalidated
    )
    orig = extract_driver_error(error)
    return _classify_mysql_extracted(
        orig, extract_mysql_errno(orig), is_invalidated
    )


def _classify_mysql_errno(
    errno: int, constraint: str | None
) -> ClassifiedDbError:
    """将 MySQL 整型错误号映射为归一化分类结果。

    Args: errno, constraint。
    """
    buckets: tuple[tuple[frozenset[int], DbErrorKind, bool], ...] = (
        (_MYSQL_UNIQUE_ERRNOS, DbErrorKind.UNIQUE_VIOLATION, True),
        (_MYSQL_FK_ERRNOS, DbErrorKind.FK_VIOLATION, True),
        (_MYSQL_CHECK_ERRNOS, DbErrorKind.CHECK_VIOLATION, True),
        (_MYSQL_NOT_NULL_ERRNOS, DbErrorKind.NOT_NULL_VIOLATION, True),
        (_MYSQL_DATA_ERRNOS, DbErrorKind.DATA_EXCEPTION, True),
        (_MYSQL_DEADLOCK_ERRNOS, DbErrorKind.DEADLOCK, True),
        (_MYSQL_LOCK_TIMEOUT_ERRNOS, DbErrorKind.LOCK_TIMEOUT, False),
        (_MYSQL_STMT_TIMEOUT_ERRNOS, DbErrorKind.STATEMENT_TIMEOUT, False),
    )
    for codes, kind, confirmed in buckets:
        if errno in codes:
            return ClassifiedDbError(
                kind=kind,
                constraint_name=constraint,
                vendor_code=errno,
                is_confirmed_rollback=confirmed,
            )
    return ClassifiedDbError(
        kind=DbErrorKind.UNKNOWN,
        constraint_name=constraint,
        vendor_code=errno,
    )


def classify_db_error(
    error: BaseException, *, dialect_name: str | None = None
) -> ClassifiedDbError:
    """按指定或自动探测的方言将数据库异常归一化分类。

    Args: error, dialect_name。
    """
    if dialect_name == "mysql":
        return classify_mysql_error(error)
    if dialect_name == "postgresql":
        return classify_postgres_error(error)
    if isinstance(error, PendingRollbackError):
        return ClassifiedDbError(
            kind=DbErrorKind.UNKNOWN, is_confirmed_rollback=True
        )
    is_invalidated = (
        isinstance(error, DBAPIError) and error.connection_invalidated
    )
    orig = extract_driver_error(error)
    state = extract_pg_sqlstate(orig)
    if state is not None:
        return _classify_pg_extracted(orig, state, is_invalidated)
    errno = extract_mysql_errno(orig)
    if errno is not None:
        return _classify_mysql_extracted(orig, errno, is_invalidated)
    return ClassifiedDbError(
        kind=(
            DbErrorKind.COMMIT_OUTCOME_UNKNOWN
            if is_invalidated
            else DbErrorKind.UNKNOWN
        ),
        constraint_name=extract_constraint_name(orig),
        is_outcome_unknown=is_invalidated,
    )
