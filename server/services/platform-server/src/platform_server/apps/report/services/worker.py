"""报告队列消费者，短事务取数与子进程生成相互分离。"""

import asyncio
import time
import uuid
from collections.abc import Mapping
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass, field
from datetime import UTC, datetime
from multiprocessing.process import BaseProcess
from typing import Protocol, cast

from lib.errors import AppError, DependencyUnavailable
from lib.errors.base import FieldError
from lib.logging import (
    bind_log_context,
    get_logger,
    parse_traceparent,
    reset_log_context,
)
from lib.objectstore import ObjectStore
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.collect.services import CredentialCipher
from platform_server.apps.dataset.services import Sessions
from platform_server.apps.report.crud import renders
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import ReportApiConnection
from platform_server.apps.report.schemas.document import DocumentNode
from platform_server.apps.report.schemas.preview import PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services import (
    asset_service,
    connection_service,
)
from platform_server.apps.report.services.aggregation import wire_value
from platform_server.apps.report.services.api_source import fetch_api_sources
from platform_server.apps.report.services.collect_source import (
    CollectPorts,
    fetch_collect_sources,
    load_collect_specs,
)
from platform_server.apps.report.services.document import walk_nodes
from platform_server.apps.report.services.metrics import PreviewContext
from platform_server.apps.report.services.preview import (
    UNAVAILABLE_TEXT,
    preview,
)
from platform_server.apps.report.services.render_service import (
    CONTENT_TYPE,
    GROUP,
    STREAM,
)
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.template_service import (
    record_audit,
    require_valid,
)
from platform_server.apps.report.services.word_task import (
    WordTask,
    WordTaskResult,
    run_task,
)
from platform_server.settings import Settings

_logger = get_logger("platform.report.worker")
# HTTP 5xx 的起点；低于它的业务错误不按故障记
_SERVER_ERROR = 500


class WordRunner(Protocol):
    """Word 子进程执行端口。"""

    async def run(
        self, task: WordTask, timeout_s: float, /
    ) -> WordTaskResult: ...


class WordPool:
    """Word 专用进程池，超时销毁实际执行进程。"""

    def __init__(self) -> None:
        self._pool = ProcessPoolExecutor(max_workers=1)

    async def run(self, task: WordTask, timeout_s: float) -> WordTaskResult:
        try:
            async with asyncio.timeout(timeout_s):
                return await asyncio.get_running_loop().run_in_executor(
                    self._pool, run_task, task
                )
        except Exception as error:
            # 子进程抛回的业务异常（导入被拒等）不动进程池，免得下一单冷启动
            if isinstance(error, (TimeoutError, BrokenProcessPool)):
                self._reset()
            raise
        except BaseException:
            self._reset()
            raise

    def _reset(self) -> None:
        self.close()
        self._pool = ProcessPoolExecutor(max_workers=1)

    def close(self) -> None:
        # Python 3.12 没有公开的 kill_workers；仅在此处收敛 CPython 边界。
        processes = cast(
            dict[int, BaseProcess] | None, vars(self._pool).get("_processes")
        )
        for process in list(processes.values() if processes else ()):
            process.kill()
        self._pool.shutdown(wait=False, cancel_futures=True)


@dataclass(frozen=True)
class WorkerOptions:
    """消费者依赖。"""

    database: Sessions
    stream: StreamLike
    store: ObjectStore
    consumer: str
    timeout_s: float = 300
    connections: tuple[ReportApiConnection, ...] = ()
    collect_ports: CollectPorts = field(default_factory=CollectPorts)
    settings: Settings | None = None
    cipher: CredentialCipher | None = None


class ReportWorker:
    """报告任务的可关停消费循环。"""

    def __init__(self, options: WorkerOptions, pool: WordRunner) -> None:
        self._options = options
        self._pool = pool
        self._stopping = False
        self._wake = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        self._stopping = True
        self._wake.set()

    async def drain(self, timeout_s: float) -> None:
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "report_drain_timeout",
                "报告未在关停宽限期内完成，保留待确认消息",
            )

    async def run(self) -> None:
        target = StreamGroup(
            stream=STREAM, group=GROUP, consumer=self._options.consumer
        )
        is_group_ready = False
        while not self._stopping:
            try:
                if not is_group_ready:
                    await self._options.stream.ensure_group(target)
                    is_group_ready = True
                await self._tick(target)
            except DependencyUnavailable as error:
                is_group_ready = False
                _logger.error(
                    "report_consumer_failed", "报告消费失败", error=error
                )
                try:
                    async with asyncio.timeout(1):
                        await self._wake.wait()
                except TimeoutError:
                    continue

    async def _tick(self, target: StreamGroup) -> None:
        stream = self._options.stream
        entries = await stream.claim_stale(
            target,
            min_idle_ms=int((self._options.timeout_s + 60) * 1000),
            count=1,
        )
        if not entries:
            entries = await stream.read_group(target, count=1, block_ms=1000)
        for entry in entries:
            if self._stopping:
                return
            token = bind_log_context(
                trace_id=parse_traceparent(entry.fields.get("traceparent"))
            )
            self._idle.clear()
            try:
                await self._handle(entry.fields)
                await stream.ack(target, entry.entry_id)
            finally:
                reset_log_context(token)
                self._idle.set()

    async def _handle(self, fields: Mapping[str, str]) -> None:
        try:
            if fields.get("envelope_version") != "1" or not fields.get(
                "traceparent"
            ):
                raise ValueError("无效信封")
            render_id = uuid.UUID(fields.get("render_id", ""))
        except ValueError:
            _logger.error("report_message_invalid", "报告消息无法解析")
            return
        started = time.monotonic()
        try:
            if await self.execute(render_id):
                _logger.info(
                    "report_generation_finished",
                    "报告生成完成",
                    render_id=str(render_id),
                    duration_ms=int((time.monotonic() - started) * 1000),
                )
        except Exception as error:
            _log_failure(render_id, error)
            await self._record_failure(render_id, error)

    async def _record_failure(
        self, render_id: uuid.UUID, error: Exception
    ) -> None:
        """把失败写回任务行，写不进去只记日志。

        ⚠ 不能让异常漏出去：消费者退出会拖垮整个 worker 角色；没写上的行
        由派发补投或 `fail_stale` 收尾。
        Args: render_id, error。
        """
        try:
            async with self._options.database.session() as session:
                await renders.finish(
                    session,
                    render_id,
                    {
                        "status": "failed",
                        "result_json": None,
                        "error": (
                            error.message
                            if isinstance(error, AppError)
                            else "生成失败，请检查报告配置或联系管理员"
                        ),
                        "warnings_json": (
                            [detail.message for detail in error.details]
                            if isinstance(error, AppError)
                            else []
                        ),
                        "finished_at": datetime.now(UTC),
                    },
                )
        except Exception as record_error:
            _logger.error(
                "report_failure_record_failed",
                "报告失败状态写入失败",
                render_id=str(render_id),
                error_type=type(record_error).__name__,
            )

    async def execute(self, render_id: uuid.UUID) -> bool:
        """原子认领、取数、出事务、生成、入库。Args: render_id。"""
        options = self._options
        async with options.database.session() as session:
            row = await renders.claim(session, render_id, datetime.now(UTC))
            if row is None:
                return False
            kind, source_key, actor = row.kind, row.object_key, row.created_by
            snapshot, period, timezone = (
                row.snapshot_json,
                row.period,
                row.timezone,
            )
        started_exec = time.monotonic()
        async with asyncio.timeout(options.timeout_s):
            api_data: dict[str, SourceData] = {}
            if kind == "import":
                if source_key is None:
                    raise ValueError("导入任务缺少文件")
                task = WordTask(
                    source=await options.store.get_bytes(source_key)
                )
                preview_result = None
            else:
                template = TemplateBody.model_validate(snapshot)
                require_valid(template)
                context = PreviewContext(
                    template=template, period=period, timezone=timezone
                )
                preview_result = await self._preview_snapshot(context)
                api_data = context.api_data
                images = await self._load_embedded_images(template.doc_json)
                task = WordTask(
                    template=template, preview=preview_result, images=images
                )
            remaining = max(
                1.0, options.timeout_s - (time.monotonic() - started_exec)
            )
            result = await self._pool.run(task, remaining)
            return await self._save_result(
                render_id,
                result,
                result_payload(result, preview_result, api_data),
                source_key,
                actor,
            )

    async def _load_embedded_images(
        self, doc_json: DocumentNode
    ) -> dict[str, bytes]:
        keys: set[str] = set()
        for _, node in walk_nodes(doc_json):
            if node.type not in ("image", "inlineImage"):
                continue
            src = node.attrs.get("src")
            if isinstance(src, str):
                key = asset_service.extract_asset_key(src)
                if key is not None:
                    keys.add(key)
        loaded: dict[str, bytes] = {}
        for key in sorted(keys):
            try:
                loaded[key] = (
                    await asset_service.load_image(self._options.store, key)
                ).payload
            except AppError:
                continue
        return loaded

    async def _preview_snapshot(self, context: PreviewContext) -> PreviewOut:
        options = self._options
        connections = options.connections
        collect_specs = {}
        async with options.database.session() as session:
            if options.settings is not None and options.cipher is not None:
                db_conns = await connection_service.resolve_runtime_connections(
                    session, options.settings, options.cipher
                )
                connections = connection_service.merge_connections(
                    connections, db_conns
                )
            if context.template.collect_sources:
                collect_specs = await load_collect_specs(
                    session, context.template.collect_sources
                )
        if context.template.api_sources:
            context.api_data = await fetch_api_sources(
                context.template.api_sources,
                connections,
                context.period,
                context.template.granularity,
                context.timezone,
            )
        if context.template.collect_sources:
            context.collect_data = await fetch_collect_sources(
                context.template.collect_sources,
                collect_specs,
                options.collect_ports,
                context.period,
                context.template.granularity,
                context.timezone,
            )
        async with options.database.session() as session:
            result = await preview(session, context)
        _require_complete(result)
        return result

    async def _save_result(
        self,
        render_id: uuid.UUID,
        result: WordTaskResult,
        result_json: dict[str, object] | None,
        source_key: str | None,
        actor: str,
    ) -> bool:
        options = self._options
        object_key = (
            f"reports/renders/{render_id}.docx"
            if result.payload
            else source_key
        )
        if result.payload is not None and object_key is not None:
            await options.store.put_bytes(
                object_key, result.payload, content_type=CONTENT_TYPE
            )
        async with options.database.session() as session:
            completed = await renders.finish(
                session,
                render_id,
                {
                    "status": "succeeded",
                    "object_key": object_key,
                    "result_json": result_json,
                    "warnings_json": list(result.warnings),
                    "finished_at": datetime.now(UTC),
                },
            )
            if completed:
                record_audit(
                    session,
                    actor,
                    "render_generated",
                    render_id,
                    (
                        None,
                        {
                            "status": "succeeded",
                            "warning_count": len(result.warnings),
                        },
                    ),
                )
            return completed


def result_payload(
    result: WordTaskResult,
    preview_result: PreviewOut | None,
    api_data: Mapping[str, SourceData] | None = None,
) -> dict[str, object] | None:
    if result.imported is not None:
        return result.imported.model_dump(mode="json")
    if preview_result is None:
        return None
    payload = preview_result.model_dump(mode="json")
    if api_data:
        payload["api_data"] = {
            code: {
                "columns": [
                    {
                        "key": column.key,
                        "name": column.name,
                        "data_type": column.data_type,
                    }
                    for column in found.columns
                ],
                "rows": [
                    {
                        "ts": row.ts.isoformat(),
                        "values": {
                            key: wire_value(value)
                            for key, value in row.values.items()
                        },
                    }
                    for row in found.rows
                ],
                "is_truncated": found.is_truncated,
            }
            for code, found in api_data.items()
        }
    return payload


def _log_failure(render_id: uuid.UUID, error: Exception) -> None:
    """记一次出稿失败。数据或配置没过检查是业务结果，按 WARNING 记。

    Args: render_id, error。
    """
    if isinstance(error, AppError) and error.http_status < _SERVER_ERROR:
        _logger.warning(
            "report_generation_rejected",
            "报告数据或配置未通过检查，未生成",
            render_id=str(render_id),
            error_type=type(error).__name__,
        )
        return
    _logger.error(
        "report_generation_failed",
        "报告生成失败",
        render_id=str(render_id),
        error_type=type(error).__name__,
    )


def _require_complete(result: PreviewOut) -> None:
    """出稿前的数据检查；不过时把逐条原因带在错误明细里，写进生成记录的提示。

    Args: result。
    """
    if any(metric.error for metric in result.metrics) or any(
        node.text == UNAVAILABLE_TEXT for node in result.nodes.values()
    ):
        raise ReportInvalid(
            "报告数据检查未通过，请先试算并修复缺失或错误的数据",
            details=tuple(
                FieldError(
                    field="preview", code="data_unavailable", message=warning
                )
                for warning in result.warnings
            ),
        )
