"""提供 MCP 写操作的确认票据签发、校验、取消与单次派发服务。"""

import asyncio
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from http import HTTPStatus
from typing import Any, cast

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.crud import mcp_writes as crud
from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.errors import McpWriteDeadlineExpired
from ai_assistant.apps.chat.models import ChatStep
from ai_assistant.apps.chat.schemas.mcp_writes import (
    McpWriteDecisionIn,
    McpWritePrepareOut,
)
from ai_assistant.apps.chat.services import client_receipts
from ai_assistant.apps.chat.services.advance_persist import Sessions
from ai_assistant.apps.chat.services.client_result import ClientToolResult
from ai_assistant.apps.chat.services.mcp_write_grants import (
    PendingWrite,
    binding,
    canonical,
    check_ticket,
    digest,
    snapshot,
    target_of,
)
from ai_assistant.apps.chat.services.tools.mcp_policy import (
    McpWritePolicy,
    authorize,
    policy_of,
)
from ai_assistant.settings import Settings
from ai_assistant.upstream.auth import AuthClient
from ai_assistant.upstream.mcp import McpCatalog, McpToolInfo
from ai_assistant.upstream.platform import PlatformClient, PlatformUnavailable
from lib.auth import CallerContext
from lib.auth.edge_headers import decode_caller
from lib.errors import Conflict, NotFound, PermissionDenied, Unauthenticated
from lib.utils.timeutils import utcnow

TICKET_TTL_S = 120  # 确认票据有效期（秒）
MCP_NAME_SEGMENTS = 3  # MCP 工具名分段数
MCP_WRITE_DEADLINE_S = 20.0  # 写操作验证与派发总超时（秒）


@dataclass(frozen=True)
class McpWriteDeps:
    """封装 MCP 写操作服务所需的外部依赖。"""

    sessions: Sessions
    settings: Settings
    auth: AuthClient
    catalog: McpCatalog
    platform: PlatformClient


@dataclass(frozen=True)
class VerifiedWrite:
    """封装已通过校验的写操作策略、工具与绑定摘要。"""

    policy: McpWritePolicy
    tool: McpToolInfo
    fingerprint: str


def _grant(step_input: dict[str, Any]) -> dict[str, Any]:
    """从步骤输入中提取确认票据记录。Args: step_input。"""
    value: object = step_input.get("_mcp_write_grant")
    return cast("dict[str, Any]", value) if isinstance(value, dict) else {}


def _call_binding(pending: PendingWrite) -> str:
    """计算待确认调用自身的绑定摘要。Args: pending。"""
    return digest(
        canonical(
            {
                "owner": str(pending.owner_id),
                "session": str(pending.session_id),
                "step": str(pending.step_id),
                "call": pending.call.model_dump(),
            }
        )
    )


async def invalidate_pending(
    session: AsyncSession, session_id: uuid.UUID
) -> None:
    """取消会话中尚未领取的 MCP 写操作步骤。

    Args: session, session_id。
    """
    await session_crud.lock_session(session, session_id)
    for step, _seq in await crud.steps_of(session, session_id):
        if step.name.startswith("mcp.") and step.state == "awaiting_client":
            step.state, step.ended_at = "aborted", utcnow()
            step.input_json = {
                **(step.input_json or {}),
                "_mcp_write_grant": {},
            }
    await session.flush()


class McpWriteService:
    """管理 MCP 写操作的确认准备、决定处理与单次执行。"""

    def __init__(
        self,
        deps: McpWriteDeps,
        *,
        clock: Callable[[], datetime] = utcnow,
        ticket_source: Callable[[], str] = lambda: secrets.token_urlsafe(32),
        deadline_s: float = MCP_WRITE_DEADLINE_S,
    ) -> None:
        """初始化 MCP 写操作服务及依赖配置。

        Args: deps, clock, ticket_source, deadline_s。
        """
        if not 0 < deadline_s <= MCP_WRITE_DEADLINE_S:
            raise ValueError("MCP 写等待预算必须大于零且不超过 20 秒")
        self._deps, self._clock, self._tickets = deps, clock, ticket_source
        self._deadline_s = deadline_s

    def _deadline_at_s(self) -> float:
        """计算本次写操作的截止时间。"""
        return asyncio.get_running_loop().time() + self._deadline_s

    async def _verify_before(
        self, pending: PendingWrite, deadline_at_s: float
    ) -> VerifiedWrite:
        """在截止时间前完成写操作执行前校验。

        Args: pending, deadline_at_s。
        """
        if asyncio.get_running_loop().time() >= deadline_at_s:
            raise McpWriteDeadlineExpired("MCP 写验证超时，未派发操作")
        try:
            async with asyncio.timeout_at(deadline_at_s):
                return await self._verify(pending)
        except TimeoutError as error:
            raise McpWriteDeadlineExpired(
                "MCP 写验证超时，未派发操作；请重新发起调用"
            ) from error

    async def _capture_in(
        self,
        session: AsyncSession,
        session_id: uuid.UUID,
        call_id: str,
        caller: CallerContext,
    ) -> tuple[ChatStep, PendingWrite]:
        """在当前事务内锁定并校验待确认 MCP 调用步骤与快照。

        Args: session, session_id, call_id, caller。
        """
        owner = await crud.lock_owner(session, session_id, caller.user_id)
        if owner.is_archived:
            raise Conflict("会话已归档，不能执行写操作")
        step = await crud.active_call(session, session_id, call_id)
        if (step.input_json or {}).get("_mcp_confirmation_protocol") != 1:
            raise Conflict("旧版 MCP 调用不可执行，请重新发起回合")
        return step, snapshot(step, session_id, caller.user_id)

    async def _capture(
        self, session_id: uuid.UUID, call_id: str, caller: CallerContext
    ) -> PendingWrite:
        """读取并校验指定会话的待确认 MCP 调用快照。

        Args: session_id, call_id, caller。
        """
        async with self._deps.sessions() as session:
            _, pending = await self._capture_in(
                session, session_id, call_id, caller
            )
            return pending

    async def _verify(self, pending: PendingWrite) -> VerifiedWrite:
        """校验待确认写操作的策略、工具可用性与目标权限。Args: pending。"""
        policy = policy_of(self._deps.settings, pending.call.name)
        if policy is None:
            raise PermissionDenied("该 MCP 写操作没有明确授权政策")
        pieces = pending.call.name.split(".")
        if len(pieces) != MCP_NAME_SEGMENTS:
            raise Conflict("MCP 工具名无效")
        headers = await self._fresh_headers(pending, policy)
        await self._deps.catalog.refresh_server(pieces[1])
        tool = self._deps.catalog.find(pieces[1], pieces[2])
        if tool is None:
            raise Conflict("该 MCP 工具已不可用")
        await self._check_target(headers, pending, policy)
        await self._fresh_headers(pending, policy)
        return VerifiedWrite(policy, tool, binding(pending, policy, tool))

    async def _check_target(
        self,
        headers: dict[str, str],
        pending: PendingWrite,
        policy: McpWritePolicy,
    ) -> None:
        """校验调用者对写操作目标资源的访问权限。

        Args: headers, pending, policy。
        """
        try:
            await self._deps.platform.read_mcp_target(
                headers, policy.resource_kind, str(target_of(pending, policy))
            )
        except PlatformUnavailable as error:
            if error.upstream_status == HTTPStatus.FORBIDDEN:
                raise PermissionDenied("没有访问写操作目标的权限") from error
            if error.upstream_status == HTTPStatus.NOT_FOUND:
                raise NotFound("写操作目标不存在") from error
            raise

    async def _fresh_headers(
        self, pending: PendingWrite, policy: McpWritePolicy
    ) -> dict[str, str]:
        """续签调用者身份并校验写操作业务权限。Args: pending, policy。"""
        headers = await self._deps.auth.reissue_headers(str(pending.owner_id))
        decoded = decode_caller(
            httpx.Headers(headers),
            signing_secret=self._deps.settings.edge_signing_secret.get_secret_value(),
            now=self._clock(),
        )
        fresh = decoded.caller
        if fresh is None or fresh.user_id != pending.owner_id:
            raise Unauthenticated("执行身份续签无效")
        if not fresh.has_all(frozenset({ASSISTANT_USE})) or not authorize(
            policy, fresh.permissions
        ):
            raise PermissionDenied("当前身份没有该写操作的业务权限")
        return headers

    async def prepare(
        self, session_id: uuid.UUID, call_id: str, caller: CallerContext
    ) -> McpWritePrepareOut:
        """校验待执行写操作并签发单次确认票据。

        Args: session_id, call_id, caller。
        """
        deadline_at_s = self._deadline_at_s()
        pending = await self._capture(session_id, call_id, caller)
        verified = await self._verify_before(pending, deadline_at_s)
        ticket = self._tickets()
        expires = self._clock() + timedelta(seconds=TICKET_TTL_S)
        async with self._deps.sessions() as session:
            await crud.lock_owner(session, session_id, caller.user_id)
            step = await crud.active_call(session, session_id, call_id)
            self._unchanged(step, pending)
            step.input_json = {
                **(step.input_json or {}),
                "_mcp_write_grant": {
                    "sha256": digest(ticket),
                    "binding": verified.fingerprint,
                    "call_binding": _call_binding(pending),
                    "state": "issued",
                    "expires_at": expires.isoformat(),
                },
            }
        return McpWritePrepareOut(
            call_id=call_id,
            tool_name=pending.call.name,
            arguments=pending.call.arguments,
            target=(
                f"{verified.policy.resource_kind}:"
                f"{target_of(pending, verified.policy)}"
            ),
            impact=verified.policy.impact,
            ticket=ticket,
            expires_at=expires,
        )

    def _unchanged(self, step: ChatStep, pending: PendingWrite) -> None:
        """确认当前步骤与待执行快照一致。Args: step, pending。"""
        if snapshot(step, pending.session_id, pending.owner_id) != pending:
            raise Conflict("待执行调用已改变，请重新查看操作")

    async def _open_decision(
        self,
        session_id: uuid.UUID,
        call_id: str,
        caller: CallerContext,
        decision: McpWriteDecisionIn,
    ) -> tuple[PendingWrite, ClientToolResult | None]:
        """在单次短事务内校验调用与票据，取消决定时同步记录回执。

        Args: session_id, call_id, caller, decision。
        """
        async with self._deps.sessions() as session:
            step, pending = await self._capture_in(
                session, session_id, call_id, caller
            )
            grant = _grant(step.input_json or {})
            if grant.get("call_binding") != _call_binding(pending):
                raise Conflict("确认调用已改变")
            check_ticket(
                grant,
                decision.ticket,
                str(grant.get("binding")),
                self._clock(),
            )
            if not decision.confirm:
                cancelled = ClientToolResult(
                    pending.call.call_id, output={"is_cancelled": True}
                )
                await self._record(session, pending, cancelled, step=step)
                step.state = "aborted"
                return pending, cancelled
            return pending, None

    async def decide(
        self,
        session_id: uuid.UUID,
        call_id: str,
        caller: CallerContext,
        decision: McpWriteDecisionIn,
    ) -> ClientToolResult:
        """根据用户确认或取消决定处理 MCP 写操作。

        Args: session_id, call_id, caller, decision。
        """
        deadline_at_s = self._deadline_at_s()
        pending, cancelled = await self._open_decision(
            session_id, call_id, caller, decision
        )
        if cancelled is not None:
            return cancelled
        try:
            verified = await self._verify_before(pending, deadline_at_s)
        except Exception:
            await self._reject_verification(pending, decision.ticket)
            raise
        await self._claim(pending, decision.ticket, verified)
        execution = asyncio.create_task(
            self._dispatch_and_record(pending, verified, deadline_at_s)
        )
        try:
            return await asyncio.shield(execution)
        except asyncio.CancelledError:
            await self._drain(execution)
            raise

    async def _reject_verification(
        self, pending: PendingWrite, ticket: str
    ) -> None:
        """记录验证失败且未派发的写操作回执。Args: pending, ticket。"""
        async with self._deps.sessions() as session:
            await crud.lock_owner(session, pending.session_id, pending.owner_id)
            try:
                step = await crud.active_call(
                    session, pending.session_id, pending.call.call_id
                )
                self._unchanged(step, pending)
                grant = _grant(step.input_json or {})
                check_ticket(
                    grant, ticket, str(grant.get("binding")), self._clock()
                )
            except Conflict:
                return
            result = ClientToolResult(
                pending.call.call_id,
                output={
                    "is_dispatched": False,
                    "reason": "verification_failed",
                },
                error="执行验证失败，未派发 MCP 写操作；请重新发起调用",
            )
            await self._record(session, pending, result, step=step)

    async def _drain(self, execution: asyncio.Task[ClientToolResult]) -> None:
        """等待已派发任务完成并返回其结果。Args: execution。"""
        while not execution.done():
            try:
                await asyncio.shield(execution)
            except asyncio.CancelledError:
                continue
        execution.result()

    async def _dispatch_and_record(
        self,
        pending: PendingWrite,
        verified: VerifiedWrite,
        deadline_at_s: float,
    ) -> ClientToolResult:
        """派发已验证的写操作并持久化执行回执。

        Args: pending, verified, deadline_at_s。
        """
        result = await self._execute(pending, verified, deadline_at_s)
        await self._finish(pending, result)
        return result

    async def _claim(
        self, pending: PendingWrite, ticket: str, verified: VerifiedWrite
    ) -> None:
        """将待确认写操作标记为已领取执行状态。

        Args: pending, ticket, verified。
        """
        async with self._deps.sessions() as session:
            owner = await crud.lock_owner(
                session, pending.session_id, pending.owner_id
            )
            if owner.is_archived:
                raise Conflict("会话已归档")
            step = await crud.active_call(
                session, pending.session_id, pending.call.call_id
            )
            self._unchanged(step, pending)
            grant = _grant(step.input_json or {})
            check_ticket(grant, ticket, verified.fingerprint, self._clock())
            step.state, step.started_at = "running", self._clock()
            step.input_json = {
                **(step.input_json or {}),
                "_mcp_write_grant": {**grant, "state": "claimed"},
            }

    async def _execute(
        self,
        pending: PendingWrite,
        verified: VerifiedWrite,
        deadline_at_s: float,
    ) -> ClientToolResult:
        """在超时控制下调用目标 MCP 写工具。

        Args: pending, verified, deadline_at_s。
        """
        if asyncio.get_running_loop().time() >= deadline_at_s:
            return ClientToolResult(
                pending.call.call_id,
                output={"is_dispatched": False, "reason": "deadline_expired"},
                error="MCP 写等待超时，未派发操作；请重新发起调用",
            )
        try:
            async with asyncio.timeout_at(deadline_at_s):
                output = await self._deps.catalog.call(
                    verified.tool.server,
                    verified.tool.tool,
                    pending.call.arguments,
                )
        except Exception:
            return ClientToolResult(
                pending.call.call_id,
                error="MCP 执行失败或结果未知；请核对实际状态，不要重复执行",
            )
        body: object = output
        error = (
            "MCP 工具报告执行失败"
            if isinstance(body, dict)
            and cast("dict[str, object]", body).get("isError") is True
            else None
        )
        return ClientToolResult(
            pending.call.call_id, output=output, error=error
        )

    async def _finish(
        self, pending: PendingWrite, result: ClientToolResult
    ) -> None:
        """持久化已完成写操作的执行回执。Args: pending, result。"""
        async with self._deps.sessions() as session:
            await crud.lock_owner(session, pending.session_id, pending.owner_id)
            await self._record(session, pending, result)

    async def _record(
        self,
        session: AsyncSession,
        pending: PendingWrite,
        result: ClientToolResult,
        *,
        step: ChatStep | None = None,
    ) -> None:
        """在当前会话事务中写入步骤状态与回执记录。

        Args: session, pending, result, step。
        """
        target = (
            step
            if step is not None
            else await crud.step_by_id(session, pending.step_id)
        )
        client_receipts.settle([(target, result)])
        target.ended_at = self._clock()
        grant = _grant(target.input_json or {})
        target.input_json = {
            **(target.input_json or {}),
            "_mcp_write_grant": {**grant, "state": "consumed"},
        }
        await crud.append_receipt(
            session,
            pending.session_id,
            {
                "tool_call_id": result.call_id,
                "text": result.as_text(),
            },
        )
        await session.flush()
