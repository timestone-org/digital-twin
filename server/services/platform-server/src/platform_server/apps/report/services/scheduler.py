"""提供报告定时调度与中断任务收敛服务。"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Protocol
from zoneinfo import ZoneInfo

from sqlalchemy.exc import IntegrityError

from lib.errors import AppError
from lib.logging import current_traceparent, get_logger
from platform_server.apps.report.crud import renders, schedules
from platform_server.apps.report.models import ReportRender
from platform_server.apps.report.schemas.common import Granularity
from platform_server.apps.report.schemas.jobs import ScheduleOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.dispatch import ReportDispatcher
from platform_server.apps.report.services.period import (
    format_period,
    parse_period,
    shift,
)
from platform_server.apps.report.services.render_service import (
    MAX_PENDING_RENDERS,
    enqueue,
)
from platform_server.apps.report.services.template_service import (
    record_audit,
    require_template,
    require_valid,
)
from platform_server.apps.report.services.worker import WorkerOptions
from platform_server.apps.runtime_params.services import param_service

_logger = get_logger("platform.report.scheduler")
_PAGE_SIZE = 100  # 单批扫描记录上限


class SchedulerLease(Protocol):
    """报告调度器的单活协调接口协议。"""

    async def acquire(self) -> bool:
        """尝试获取调度权。"""
        ...

    async def renew(self) -> bool:
        """续期当前持有的调度权。"""
        ...

    async def release(self) -> None:
        """释放当前持有的调度权。"""
        ...


def due_period(
    now: datetime, granularity: Granularity, delay_hours: int, timezone: str
) -> str:
    """计算当前时刻最近已结束的完整报告期。

    Args: now, granularity, delay_hours, timezone。
    """
    local = (now - timedelta(hours=delay_hours)).astimezone(ZoneInfo(timezone))
    start = parse_period(format_period(local, granularity), granularity)
    return format_period(shift(start, granularity, -1), granularity)


def next_due_period(
    rule: ScheduleOut, now: datetime, timezone: str
) -> str | None:
    """计算定时规则下一个待触发的报告期。Args: rule, now, timezone。"""
    latest = due_period(now, rule.granularity, rule.delay_hours, timezone)
    if rule.last_run_period is None:
        return latest
    last = parse_period(rule.last_run_period, rule.granularity)
    following = format_period(
        shift(last, rule.granularity, 1), rule.granularity
    )
    return following if following <= latest else None


class ReportScheduler:
    """按周期扫描启用规则并触发报告生成任务的调度器。"""

    def __init__(
        self,
        options: WorkerOptions,
        timezone: str,
        is_enabled: bool,
        *,
        lease: SchedulerLease | None = None,
    ) -> None:
        """初始化报告调度器配置。Args: options, timezone, is_enabled, lease。"""
        self._options = options
        self._timezone = timezone
        self._enabled = is_enabled
        self._lease = lease
        self._is_leader = lease is None
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._dispatcher = ReportDispatcher(options.database, options.stream)

    def stop(self) -> None:
        """请求调度器停止接收新的调度周期。"""
        self._stop.set()
        self._dispatcher.stop()

    async def release(self) -> None:
        """关停时释放持有的调度权。"""
        if self._lease is not None and self._is_leader:
            self._is_leader = False
            await self._lease.release()

    async def drain(self, timeout_s: float) -> None:
        """等待当前调度周期在宽限期内结束。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "report_scheduler_drain_timeout", "报告调度未在宽限期内完成"
            )

    async def _ensure_leader(self) -> bool:
        """确认当前实例是否持有调度权。"""
        if self._lease is None:
            return True
        if self._is_leader:
            self._is_leader = await self._lease.renew()
        else:
            self._is_leader = await self._lease.acquire()
        return self._is_leader

    async def run(self) -> None:
        """持续执行定时调度主循环直到收到停止信号。"""
        while not self._stop.is_set():
            self._idle.clear()
            try:
                if await self._ensure_leader():
                    await self.tick(datetime.now(UTC))
            except Exception as error:
                self._is_leader = self._lease is None
                _logger.error(
                    "report_scheduler_failed", "报告调度失败", error=error
                )
            finally:
                self._idle.set()
            try:
                async with asyncio.timeout(60):
                    await self._stop.wait()
            except TimeoutError:
                continue

    async def tick(self, now: datetime) -> None:
        """执行单次调度检查，收敛异常任务并触发到期规则。Args: now。"""
        async with self._options.database.session() as session:
            await renders.fail_stale(
                session,
                now - timedelta(seconds=self._options.timeout_s + 120),
                now,
                _PAGE_SIZE,
            )
        await self._dispatcher.tick()
        async with self._options.database.session() as session:
            enabled = await param_service.report_enabled(session, self._enabled)
        if not enabled:
            return
        after: uuid.UUID | None = None
        while not self._stop.is_set():
            async with self._options.database.session() as session:
                page = await schedules.enabled_page(session, after, _PAGE_SIZE)
                rules = [ScheduleOut.model_validate(row) for row in page]
            for rule in rules:
                if self._stop.is_set():
                    return
                try:
                    await self._schedule(rule, now)
                except Exception as error:
                    _logger.error(
                        "report_schedule_failed",
                        "一条报告规则调度失败",
                        schedule_id=str(rule.id),
                        error=error,
                    )
            if len(rules) < _PAGE_SIZE:
                break
            after = rules[-1].id

    async def _schedule(self, rule: ScheduleOut, now: datetime) -> None:
        """为单条到期定时规则创建报告生成任务。Args: rule, now。"""
        period = next_due_period(rule, now, self._timezone)
        if period is None:
            return
        async with self._options.database.session() as session:
            if await renders.active_count(session) >= MAX_PENDING_RENDERS:
                return
            template = await require_template(session, rule.template_id)
            if not template.is_enabled:
                return
            body = TemplateBody.model_validate(template.body_json)
            body.granularity = rule.granularity
            try:
                require_valid(body)
            except AppError as error:
                _logger.warning(
                    "report_schedule_template_invalid",
                    "定时规则引用的模板校验未通过，跳过本次调度",
                    schedule_id=str(rule.id),
                    reason=error.message,
                )
                return
            row = ReportRender(
                template_id=rule.template_id,
                schedule_id=rule.id,
                period=period,
                granularity=rule.granularity,
                timezone=self._timezone,
                kind="render",
                snapshot_json=body.model_dump(),
                traceparent=current_traceparent(),
                created_by="scheduler",
            )
            try:
                async with session.begin_nested():
                    await renders.add(session, row)
            except IntegrityError:
                stored = await schedules.get(session, rule.id)
                if stored is not None:
                    stored.last_run_period = period
                return
            stored = await schedules.get(session, rule.id)
            if stored is not None:
                stored.last_run_period = period
            record_audit(
                session,
                "scheduler",
                "render_scheduled",
                row.id,
                (None, {"period": period}),
            )
            enqueue(session, row, self._options.stream)
