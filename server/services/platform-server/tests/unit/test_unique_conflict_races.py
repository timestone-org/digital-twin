"""「先查再插」被并发穿过时，撞唯一约束要收敛成约定的 409。

查的那一步挡不住两个同时到的请求：后到的那个死在 flush 上，不翻译就是 500。
"""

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

SOURCE_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000005")
AUDIT_ACTOR = AuditActor(id=uuid.UUID(int=1), source_ip=None, trace_id="1" * 32)


class UniqueViolation(Exception):
    """asyncpg 的错：带着约束名。"""

    def __init__(self, constraint: str) -> None:
        super().__init__("duplicate key")
        self.constraint_name = constraint


class CollidingSession:
    """flush 时撞上给定约束的会话。"""

    def __init__(self, constraint: str) -> None:
        self._constraint = constraint

    async def flush(self) -> None:
        # SQLAlchemy 的驱动适配层把 asyncpg 的错包一层，原件在 `__cause__` 上
        wrapped = Exception("duplicate key")
        wrapped.__cause__ = UniqueViolation(self._constraint)
        raise IntegrityError("INSERT", {}, wrapped)


def colliding(constraint: str) -> Any:
    return cast(Any, CollidingSession(constraint))


def point_payload() -> PointCreateIn:
    return PointCreateIn.model_validate(
        {
            "source_id": str(SOURCE_ID),
            "items": [
                {"code": "temp", "name": "温度", "address": "ns=2;s=temp"}
            ],
        }
    )


def source_payload() -> SourceCreateIn:
    return SourceCreateIn.model_validate(
        {
            "name": "一号线",
            "code": "line-1",
            "protocol": "opcua",
            "endpoint": "opc.tcp://plc:4840",
        }
    )


def ignore(*_args: object) -> None:
    return None


def install_point_fakes(monkeypatch: pytest.MonkeyPatch) -> None:
    async def require_source(*_args: object, **_kwargs: object) -> Any:
        return cast(Any, object())

    async def taken_codes(*_args: object) -> set[str]:
        return set()

    monkeypatch.setattr(source_service, "require_source", require_source)
    monkeypatch.setattr(point_crud, "taken_codes", taken_codes)
    monkeypatch.setattr(point_crud, "add", ignore)


def install_source_fakes(monkeypatch: pytest.MonkeyPatch) -> None:
    async def get_by_code(*_args: object) -> None:
        return None

    monkeypatch.setattr(source_crud, "get_by_code", get_by_code)
    monkeypatch.setattr(source_crud, "add", ignore)


async def test_racing_point_codes_read_as_taken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    install_point_fakes(monkeypatch)
    session = colliding("uq_collect_points_source_id_code")

    with pytest.raises(PointCodeTaken):
        await point_service._insert_points(
            session, SOURCE_ID, point_payload().items
        )


async def test_racing_source_codes_read_as_taken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
