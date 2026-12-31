"""建实例时只有撞上编码唯一约束才报「编码已占用」，别的完整性错误原样抛出。"""

import uuid
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.errors import PipelineCodeTaken
from platform_server.apps.modeling.schemas.template import (
    ModelingInstanceCreateIn,
)
from platform_server.apps.modeling.services import instance_service
from platform_server.apps.modeling.services.pipeline_service import Actor


class _DriverError(Exception):
    """用于模拟携带约束名的驱动层异常。"""


def _violation(constraint: str) -> IntegrityError:
    """构造携带指定约束名的完整性错误。

    Args: constraint。
    """
    cause = _DriverError()
    setattr(cause, "constraint_name", constraint)  # noqa: B010
    orig = _DriverError()
    orig.__cause__ = cause
    return IntegrityError("INSERT", {}, orig)


def _session(error: IntegrityError) -> AsyncSession:
    """构造刷新时抛出指定错误的模拟异步会话。

    Args: error。
    """

    async def flush() -> None:
        """模拟会话刷新并抛出预设错误。"""
        raise error

    return cast("AsyncSession", SimpleNamespace(flush=flush))


@pytest.fixture(autouse=True)
def _template(monkeypatch: pytest.MonkeyPatch) -> None:
    """替换模板锁定与建表依赖以隔离实例创建测试。

    Args: monkeypatch。
    """

    async def lock(*args: Any) -> object:
        """返回预设的启用模板对象。

        Args: args。
        """
        del args
        return SimpleNamespace(
            id=uuid.uuid4(), is_enabled=True, graph_json={"nodes": []}
        )

    monkeypatch.setattr(instance_service.templates, "lock", lock)
    monkeypatch.setattr(
        instance_service, "require_template_graph", lambda graph: graph
    )
    monkeypatch.setattr(
        instance_service.pipeline_crud, "add", lambda _session, row: row
    )


async def _create(error: IntegrityError) -> None:
    """使用模拟会话触发实例创建流程。

    Args: error。
    """
    await instance_service.create_instance(
        _session(error),
        ModelingInstanceCreateIn(
            template_id=uuid.uuid4(), code="energy-k9", name="九号机"
        ),
        Actor(user_id="u", name="n"),
    )


async def test_a_code_collision_is_reported_as_taken() -> None:
    """验证编码唯一约束冲突映射为编码已占用错误。"""
    with pytest.raises(PipelineCodeTaken):
        await _create(_violation("uq_modeling_pipelines_code"))


async def test_another_integrity_error_is_not_disguised() -> None:
    """验证非编码冲突的完整性错误原样抛出。"""
    with pytest.raises(IntegrityError):
        await _create(_violation("ck_modeling_pipelines_name"))
