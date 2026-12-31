"""提供建模写命令的幂等预留、执行回执与审计记录。"""

import uuid
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager, nullcontext
from dataclasses import dataclass
from datetime import datetime
from functools import partial

from pydantic import BaseModel, JsonValue, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession
from uuid_utils.compat import uuid7

from lib.errors import AppError, DependencyUnavailable, FieldError
from lib.logging import get_logger
from lib.logging.context import current_log_context
from lib.web.response import FieldErrorOut
from platform_server.apps.modeling.command_errors import (
    CommandPayloadConflict,
    CommandPending,
    LegacyCommandConflict,
)
from platform_server.apps.modeling.crud import command
from platform_server.apps.modeling.models.command import ModelingCommand
from platform_server.apps.modeling.schemas.command import CommandFailureOut
from platform_server.apps.modeling.services.command_policy import (
    Operation,
    hash_key,
    parse_scope,
)
from platform_server.apps.modeling.services.operator_audit import (
    AuditEvent,
    OperatorIdentity,
    record_operator,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.apps.modeling.services.task_replay import (
    TaskReceipt,
    payload_with_task,
    requires_task,
)
from platform_server.deps import WriteGate

_JSON_OBJECT = TypeAdapter(dict[str, JsonValue])  # JSON 对象校验器
SERVER_ERROR_STATUS = 500  # 服务端错误状态码下限
_logger = get_logger("platform.modeling.command")

type CommandTransaction = Callable[
    [Callable[[], Awaitable[None]] | None], AbstractAsyncContextManager[None]
]


@dataclass(frozen=True)
class DurableModelingGate(WriteGate):
    """负责建模写命令幂等控制与结果持久化的写入闸门。"""

    session: AsyncSession
    sessions: Sessions
    request_hash: str
    on_command: Callable[[str], None]
    clock: Callable[[], datetime]
    operator: OperatorIdentity

    @property
    def actor(self) -> Actor:
        """返回与当前持久命令身份一致的操作人信息。"""
        return Actor(
            user_id=str(self.caller.user_id),
            name=self.caller.username,
            source_ip=self.operator.source_ip,
        )

    async def run_once[ResultT: BaseModel](
        self,
        *,
        endpoint: str,
        model: type[ResultT],
        action: Callable[[], Awaitable[ResultT]],
        prepare: Callable[[], Awaitable[None]] | None = None,
        transaction: CommandTransaction | None = None,
    ) -> ResultT:
        """执行或恢复命令。

        Args: endpoint, model, action, prepare, transaction。
        """
        operation = parse_scope(endpoint)
        key = self.idempotency_key
        if key is None:
            async with transaction(None) if transaction else nullcontext():
                if prepare is not None:
                    await prepare()
                result = await action()
                self._audit(operation, result, None)
                return result
        row, is_owner = await self._reserve(key, operation, model)
        self.on_command(str(row.id))
        if not is_owner:
            return await _replay(self.session, row, self.request_hash, model)
        rollback = partial(self._release_rolled_back, row.id)
        try:
            async with transaction(rollback) if transaction else nullcontext():
                if prepare is not None:
                    await prepare()
                return await self._execute(operation, row.id, action)
        except AppError as error:
            if error.http_status < SERVER_ERROR_STATUS:
                await self._record_rejection(row, error, operation)
            raise

    async def _execute[ResultT: BaseModel](
        self,
        operation: Operation,
        command_id: uuid.UUID,
        action: Callable[[], Awaitable[ResultT]],
    ) -> ResultT:
        """执行命令动作并写入完成回执与审计记录。

        Args: operation, command_id, action。
        """
        async with self.session.begin_nested():
            result = await action()
            self._audit(operation, result, command_id)
            await command.complete(
                self.session,
                command.CommandCompletion(
                    command_id,
                    operation.http_status,
                    _JSON_OBJECT.validate_python(
                        result.model_dump(mode="json", by_alias=True)
                    ),
                    self.clock(),
                ),
            )
        return result

    async def _release_rolled_back(self, command_id: uuid.UUID) -> None:
        """释放已回滚命令的占位记录。Args: command_id。"""
        try:
            async with self.sessions.session() as opened:
                await command.release_rolled_back(opened, command_id)
        except Exception as error:
            _logger.warning(
                "modeling_command_release_failed",
                "未能释放已回滚命令的占位",
                command_id=str(command_id),
                error=error,
            )

    def _audit(
        self,
        operation: Operation,
        result: BaseModel,
        command_id: uuid.UUID | None,
    ) -> None:
        """记录命令操作人审计事件。Args: operation, result, command_id。"""
        result_id: object = getattr(result, "id", None)
        resource_id = (
            result_id
            if isinstance(result_id, uuid.UUID)
            else operation.resource_id
        )
        record_operator(
            self.session,
            self.operator,
            AuditEvent(
                operation.name, resource_id, command_id, operation.http_status
            ),
        )

    async def _reserve[ResultT: BaseModel](
        self, key: str, operation: Operation, model: type[ResultT]
    ) -> tuple[ModelingCommand, bool]:
        """查询已有回执或预留新命令占位。Args: key, operation, model。"""
        candidate = ModelingCommand(
            id=uuid7(),
            account_user_id=self.caller.user_id,
            scope=operation.scope,
            requested_operation=(
                operation.name if operation.name == "run_pipeline" else None
            ),
            key_hash=hash_key(key),
            request_hash=self.request_hash,
            state="pending",
            trace_id=current_log_context().trace_id or "",
        )
        async with self.sessions.session() as opened:
            existing = await command.find(
                opened,
                command.CommandIdentity(
                    candidate.account_user_id,
                    candidate.scope,
                    candidate.key_hash,
                ),
            )
        if existing is not None:
            return existing, False
        await self._check_legacy(key, candidate.scope, model)
        async with self.sessions.session() as opened:
            return await command.reserve(opened, candidate)

    async def _check_legacy[ResultT: BaseModel](
        self, key: str, endpoint: str, model: type[ResultT]
    ) -> None:
        """核查幂等键是否存在旧版成功结果。Args: key, endpoint, model。"""
        legacy_model: type[BaseModel] = (
            TaskReceipt if requires_task(model) else model
        )
        try:
            legacy = await self.idempotency.lookup_result(
                endpoint=endpoint,
                key=key,
                caller=self.caller.user_id,
                model=legacy_model,
            )
        except Exception as error:
            raise DependencyUnavailable(
                "暂时无法核查旧版命令结果，请稍后查询，勿重复操作"
            ) from error
        if legacy is not None:
            raise LegacyCommandConflict(
                "此幂等键已有旧版成功结果，请按已有资源核查；不会重新执行"
            )

    async def _record_rejection(
        self, row: ModelingCommand, error: AppError, operation: Operation
    ) -> None:
        """记录已回滚命令的失败结果与审计事件。

        Args: row, error, operation。
        """
        payload = CommandFailureOut(
            code=error.code,
            message=error.message,
            details=[
                FieldErrorOut(
                    field=item.field, code=item.code, message=item.message
                )
                for item in error.details
            ],
        )
        async with self.sessions.session() as opened:
            await command.complete(
                opened,
                command.CommandCompletion(
                    row.id,
                    error.http_status,
                    _JSON_OBJECT.validate_python(
                        payload.model_dump(mode="json")
                    ),
                    self.clock(),
                    is_failure=True,
                ),
            )
            record_operator(
                opened,
                self.operator,
                AuditEvent(
                    operation.name,
                    operation.resource_id,
                    row.id,
                    error.http_status,
                ),
            )


async def _replay[ResultT: BaseModel](
    session: AsyncSession,
    row: ModelingCommand,
    request_hash: str,
    model: type[ResultT],
) -> ResultT:
    """回放已有命令的成功结果、失败错误或进行中状态。

    Args: session, row, request_hash, model。
    """
    if row.request_hash != request_hash:
        raise CommandPayloadConflict(
            "此幂等键已用于另一组请求参数，请核查原命令"
        )
    if row.state == "succeeded":
        payload = await payload_with_task(
            session, model, _JSON_OBJECT.validate_python(row.result_json)
        )
        return model.model_validate(payload)
    if row.state == "failed":
        failure = CommandFailureOut.model_validate(row.error_json)
        error = AppError(
            failure.message,
            details=tuple(
                FieldError(item.field, item.code, item.message)
                for item in failure.details
            ),
        )
        error.code = failure.code
        error.http_status = row.http_status or 400
        raise error
    raise CommandPending(str(row.id))
