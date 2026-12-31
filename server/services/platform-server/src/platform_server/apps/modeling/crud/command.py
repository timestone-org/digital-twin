"""建模命令的预留、账号范围查询与完成回执。"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from pydantic import JsonValue
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import dialect_name_of, insert_if_absent
from platform_server.apps.modeling.models.command import ModelingCommand


@dataclass(frozen=True)
class CommandIdentity:
    """建模命令的账号与幂等键唯一标识。"""

    account_user_id: uuid.UUID
    scope: str
    key_hash: str


async def reserve(
    session: AsyncSession, candidate: ModelingCommand
) -> tuple[ModelingCommand, bool]:
    """预留建模命令并返回记录及是否新建。Args: session, candidate。"""
    payload = {
        "id": candidate.id,
        "account_user_id": candidate.account_user_id,
        "scope": candidate.scope,
        "requested_operation": candidate.requested_operation,
        "key_hash": candidate.key_hash,
        "request_hash": candidate.request_hash,
        "state": "pending",
        "trace_id": candidate.trace_id,
    }
    identity = CommandIdentity(
        candidate.account_user_id, candidate.scope, candidate.key_hash
    )
    if dialect_name_of(session) == "postgresql":
        result = await session.execute(
            insert(ModelingCommand)
            .values(**payload)
            .on_conflict_do_nothing(
                index_elements=["account_user_id", "scope", "key_hash"]
            )
            .returning(ModelingCommand)
        )
        inserted = result.scalar_one_or_none()
        if inserted is not None:
            return inserted, True
        existing = await find(session, identity)
        if existing is None:
            raise RuntimeError("命令唯一约束未返回对应记录")
        return existing, False
    is_created = await insert_if_absent(
        session,
        ModelingCommand,
        payload,
        index_elements=("account_user_id", "scope", "key_hash"),
    )
    stored = await find(session, identity)
    if stored is None:
        raise RuntimeError("命令唯一约束未返回对应记录")
    return stored, is_created


async def find(
    session: AsyncSession, identity: CommandIdentity
) -> ModelingCommand | None:
    """按命令唯一标识查找命令记录。Args: session, identity。"""
    return await session.scalar(
        select(ModelingCommand).where(
            ModelingCommand.account_user_id == identity.account_user_id,
            ModelingCommand.scope == identity.scope,
            ModelingCommand.key_hash == identity.key_hash,
        )
    )


async def get(
    session: AsyncSession, account_user_id: uuid.UUID, command_id: uuid.UUID
) -> ModelingCommand | None:
    """按账号和命令标识获取命令记录。

    Args: session, account_user_id, command_id。
    """
    return await session.scalar(
        select(ModelingCommand).where(
            ModelingCommand.id == command_id,
            ModelingCommand.account_user_id == account_user_id,
        )
    )


async def release_rolled_back(
    session: AsyncSession, command_id: uuid.UUID
) -> None:
    """释放已回滚的待处理命令。Args: session, command_id。"""
    await session.execute(
        delete(ModelingCommand).where(
            ModelingCommand.id == command_id, ModelingCommand.state == "pending"
        )
    )


@dataclass(frozen=True)
class CommandCompletion:
    """命令完成时的结果回执信息。"""

    command_id: uuid.UUID
    http_status: int
    result: dict[str, JsonValue]
    completed_at: datetime
    is_failure: bool = False


async def complete(session: AsyncSession, result: CommandCompletion) -> None:
    """记录建模命令的最终执行结果。Args: session, result。"""
    await session.execute(
        update(ModelingCommand)
        .where(
            ModelingCommand.id == result.command_id,
            ModelingCommand.state == "pending",
        )
        .values(
            state="failed" if result.is_failure else "succeeded",
            http_status=result.http_status,
            result_json=None if result.is_failure else result.result,
            error_json=result.result if result.is_failure else None,
            completed_at=result.completed_at,
        )
    )
