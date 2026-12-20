"""并发唯一约束冲突收敛为领域冲突错误的契约测试。"""

import uuid
from typing import Any, cast

import pytest
from sqlalchemy.exc import IntegrityError

from platform_server.apps.collect.crud import point_crud, source_crud
from platform_server.apps.collect.errors import PointCodeTaken, SourceCodeTaken
from platform_server.apps.collect.schemas import PointCreateIn, SourceCreateIn
from platform_server.apps.collect.services import point_service, source_service
from platform_server.apps.collect.services.audit import AuditActor
from platform_server.apps.collect.services.command_bus import CommandBus

SOURCE_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000005")  # 示例数据源标识
# 审计操作者样本
AUDIT_ACTOR = AuditActor(id=uuid.UUID(int=1), source_ip=None, trace_id="1" * 32)


class UniqueViolation(Exception):
    """asyncpg 的错：带着约束名。"""

    def __init__(self, constraint: str) -> None:
        """初始化携带约束名的唯一冲突异常。

        Args: constraint。
        """
        super().__init__("duplicate key")
        self.constraint_name = constraint


class CollidingSession:
    """flush 时撞上给定约束的会话。"""

    def __init__(self, constraint: str) -> None:
        """初始化触发指定唯一约束冲突的会话替身。

        Args: constraint。
        """
        self._constraint = constraint

    async def flush(self) -> None:
        """抛出携带指定约束名的完整性错误。"""
        wrapped = Exception("duplicate key")
        wrapped.__cause__ = UniqueViolation(self._constraint)
        raise IntegrityError("INSERT", {}, wrapped)


def colliding(constraint: str) -> Any:
    """构造在 flush 时触发指定约束冲突的会话替身。

    Args: constraint。
    """
    return cast(Any, CollidingSession(constraint))


def point_payload() -> PointCreateIn:
    """构造点位批量创建请求样本。"""
    return PointCreateIn.model_validate(
        {
            "source_id": str(SOURCE_ID),
            "items": [
                {"code": "temp", "name": "温度", "address": "ns=2;s=temp"}
            ],
        }
    )


def source_payload() -> SourceCreateIn:
    """构造数据源创建请求样本。"""
    return SourceCreateIn.model_validate(
        {
            "name": "一号线",
            "code": "line-1",
            "protocol": "opcua",
            "endpoint": "opc.tcp://plc:4840",
        }
    )


def ignore(*_args: object) -> None:
    """忽略所有参数的空操作替身。

    Args: _args。
    """
    return None  # noqa: RET501


def install_point_fakes(monkeypatch: pytest.MonkeyPatch) -> None:
    """安装点位创建并发测试所需的依赖替身。

    Args: monkeypatch。
    """

    async def require_source(*_args: object, **_kwargs: object) -> Any:
        """返回占位的源对象。

        Args: _args, _kwargs。
        """
        return cast(Any, object())

    async def taken_codes(*_args: object) -> set[str]:
        """返回空的已占用编码集合。

        Args: _args。
        """
        return set()

    monkeypatch.setattr(source_service, "require_source", require_source)
    monkeypatch.setattr(point_crud, "taken_codes", taken_codes)
    monkeypatch.setattr(point_crud, "add", ignore)


def install_source_fakes(monkeypatch: pytest.MonkeyPatch) -> None:
    """安装数据源创建并发测试所需的依赖替身。

    Args: monkeypatch。
    """

    async def get_by_code(*_args: object) -> None:
        """模拟未查询到同名数据源。

        Args: _args。
        """
        return None  # noqa: RET501

    monkeypatch.setattr(source_crud, "get_by_code", get_by_code)
    monkeypatch.setattr(source_crud, "add", ignore)


async def test_racing_point_codes_read_as_taken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证点位编码唯一约束冲突转换为 PointCodeTaken。

    Args: monkeypatch。
    """
    install_point_fakes(monkeypatch)
    session = colliding("uq_collect_points_source_id_code")

    with pytest.raises(PointCodeTaken):
        await point_service._insert_points(
            session, SOURCE_ID, point_payload().items
        )


async def test_racing_source_codes_read_as_taken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据源编码唯一约束冲突转换为 SourceCodeTaken。

    Args: monkeypatch。
    """
    install_source_fakes(monkeypatch)
    context = source_service.SourceContext(
        bus=cast(CommandBus, object()),
        states=cast(Any, object()),
        cipher=cast(Any, object()),
        realtime=cast(Any, object()),
    )

    with pytest.raises(SourceCodeTaken):
        await source_service.create_source(
            colliding("uq_collect_sources_code"),
            context,
            payload=source_payload(),
            actor=AUDIT_ACTOR,
        )
