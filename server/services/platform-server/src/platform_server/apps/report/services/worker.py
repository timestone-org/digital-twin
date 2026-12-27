"""提供报告生成与导入任务的异步消费与执行服务。"""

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

from lib.crypto import SecretCipher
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
from platform_server.apps.collect.services import PointSpec
from platform_server.apps.dataset.services import Sessions
from platform_server.apps.report.crud import renders
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import ReportApiConnection
from platform_server.apps.report.schemas.document import DocumentNode
from platform_server.apps.report.schemas.preview import (
    PreviewOut,
    ValidationOut,
)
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
_SERVER_ERROR = 500  # 服务端错误 HTTP 状态码起点


class WordRunner(Protocol):
    """Word 文档生成与导入执行器接口协议。"""

    async def run(self, task: WordTask, timeout_s: float, /) -> WordTaskResult:
        """在超时约束内执行 Word 任务。Args: task, timeout_s。"""
        ...


class WordPool:
    """隔离执行 Word 文档处理任务的执行池。"""

    def __init__(self) -> None:
        """初始化 Word 文档处理执行池。"""
        self._pool = ProcessPoolExecutor(max_workers=1)

    async def run(self, task: WordTask, timeout_s: float) -> WordTaskResult:
        """在给定超时内提交并等待任务执行结果。Args: task, timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                return await asyncio.get_running_loop().run_in_executor(
                    self._pool, run_task, task
                )
        except Exception as error:
            if isinstance(error, (TimeoutError, BrokenProcessPool)):
                self._reset()
            raise
        except BaseException:
            self._reset()
            raise

    def _reset(self) -> None:
        """销毁当前执行池并重新创建实例。"""
        self.close()
        self._pool = ProcessPoolExecutor(max_workers=1)

    def close(self) -> None:
        """终止并关闭当前执行池资源。"""
        processes = cast(
            dict[int, BaseProcess] | None, vars(self._pool).get("_processes")
        )
        for process in list(processes.values() if processes else ()):
            process.kill()
        self._pool.shutdown(wait=False, cancel_futures=True)


@dataclass(frozen=True)
class WorkerOptions:
    """报告任务消费者的运行依赖与配置。"""

    database: Sessions
    stream: StreamLike
    store: ObjectStore
    consumer: str
    timeout_s: float = 300
    connections: tuple[ReportApiConnection, ...] = ()
    collect_ports: CollectPorts = field(default_factory=CollectPorts)
    settings: Settings | None = None
    cipher: SecretCipher | None = None


class ReportWorker:
    """管理报告任务消费、执行与关停流程的消费者。"""

    def __init__(self, options: WorkerOptions, pool: WordRunner) -> None:
        """初始化报告任务消费者。Args: options, pool。"""
        self._options = options
        self._pool = pool
        self._stopping = False
        self._wake = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """请求消费者停止拉取并处理新任务。"""
        self._stopping = True
        self._wake.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前在途任务在宽限期内完成。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "report_drain_timeout",
                "报告未在关停宽限期内完成，保留待确认消息",
            )

    async def run(self) -> None:
        """启动任务消费循环直到收到停止信号。"""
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
        """拉取并处理单批待处理报告任务消息。Args: target。"""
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
        """解析单条任务消息并分发执行。Args: fields。"""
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
        """将任务失败状态与错误信息写回任务记录。Args: render_id, error。"""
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
        """执行单个报告生成或 Word 导入任务。Args: render_id。"""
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
                checked = require_valid(template)
                context = PreviewContext(
                    template=template, period=period, timezone=timezone
                )
                preview_result = await self._preview_snapshot(
                    context, checked=checked
                )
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
        """加载文档正文引用的内嵌图片资源。Args: doc_json。"""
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

    async def _preview_snapshot(
        self,
        context: PreviewContext,
        *,
        checked: ValidationOut | None = None,
    ) -> PreviewOut:
        """准备报告快照所需数据源并执行完整性校验。Args: context, checked。"""
        options = self._options
        connections = options.connections
        collect_specs: dict[str, PointSpec] = {}
        needs_api_conns = (
            bool(context.template.api_sources)
            and options.settings is not None
            and options.cipher is not None
        )
        has_collect = bool(context.template.collect_sources)
        if needs_api_conns or has_collect:
            async with options.database.session() as session:
                if (
                    needs_api_conns
                    and options.settings is not None
                    and options.cipher is not None
                ):
                    db_conns = (
                        await connection_service.resolve_runtime_connections(
                            session, options.settings, options.cipher
                        )
                    )
                    connections = (
                        connection_service.merge_connections(
                            connections, db_conns
                        )
                        if connections
                        else db_conns
                    )
                if has_collect:
                    collect_specs = await load_collect_specs(
                        session, context.template.collect_sources
                    )
        context.api_data = await fetch_api_sources(
            context.template.api_sources,
            connections,
            context.period,
            context.template.granularity,
            context.timezone,
        )
        if has_collect:
            context.collect_data = await fetch_collect_sources(
                context.template.collect_sources,
                collect_specs,
                options.collect_ports,
                context.period,
                context.template.granularity,
                context.timezone,
            )
        async with options.database.session() as session:
            result = await preview(session, context, checked=checked)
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
        """保存任务产物并更新任务完成状态与审计记录。

        Args: render_id, result, result_json, source_key, actor。
        """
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
    """组装任务完成后的结果摘要载荷。

    Args: result, preview_result, api_data。
    """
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
    """按错误类别记录报告生成失败日志。Args: render_id, error。"""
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
    """校验报告数据完整性，存在缺失或错误时抛出异常。Args: result。"""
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
