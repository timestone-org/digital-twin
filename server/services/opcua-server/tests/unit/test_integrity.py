"""验证数据库唯一约束异常到领域冲突异常的映射契约。"""

from typing import Any

import pytest
from sqlalchemy.exc import IntegrityError

from opcua_server.apps.instance.errors import PortUnavailable
from opcua_server.apps.instance.services.integrity import (
    flush_or_conflict,
    violated_constraint,
)


class _DriverError(Exception):
    """模拟携带约束名的数据库驱动异常。"""

    def __init__(self, constraint_name: str) -> None:
        """初始化异常并记录违反的约束名。Args: constraint_name。"""
        super().__init__(constraint_name)
        self.constraint_name = constraint_name


def _integrity(constraint_name: str) -> IntegrityError:
    """构造带指定驱动约束名的完整性异常。Args: constraint_name。"""
    orig = Exception("duplicate key")
    orig.__cause__ = _DriverError(constraint_name)
    return IntegrityError("INSERT", {}, orig)


class _FailingSession:
    """在 flush 时抛出预设异常的会话替身。"""

    def __init__(self, error: Exception) -> None:
        """保存待抛出的异常对象。Args: error。"""
        self.error = error

    async def flush(self) -> None:
        """触发预设异常。"""
        raise self.error


def _session(error: Exception) -> Any:
    """构造抛出指定异常的会话替身。Args: error。"""
    return _FailingSession(error)


def test_the_violated_constraint_is_read_from_the_driver_cause() -> None:
    """验证可从驱动异常原因中提取违反的约束名。"""
    assert violated_constraint(_integrity("uq_x")) == "uq_x"


async def test_a_registered_constraint_becomes_its_domain_conflict() -> None:
    """验证已登记约束会映射为对应领域冲突异常。"""
    session = _session(_integrity("uq_opcua_instances_port"))
    with pytest.raises(PortUnavailable):
        await flush_or_conflict(
            session,
            {"uq_opcua_instances_port": lambda: PortUnavailable("端口被占")},
        )


async def test_an_unregistered_constraint_is_raised_as_is() -> None:
    """验证未登记约束的完整性异常会原样抛出。"""
    session = _session(_integrity("ck_something_else"))
    with pytest.raises(IntegrityError):
        await flush_or_conflict(
            session,
            {"uq_opcua_instances_port": lambda: PortUnavailable("端口被占")},
        )
