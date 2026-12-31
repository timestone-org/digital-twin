"""提供模型压缩任务的执行与队列消费能力。"""

import asyncio
import tempfile
import uuid
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from lib.db import Database
from lib.logging import get_logger
from lib.objectstore import ObjectStore, ObjectStoreError
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.assets import crud, keys, variants
from platform_server.apps.assets.crud.asset import lock_revision
from platform_server.apps.assets.crud.asset_variant import VariantResult
from platform_server.apps.assets.services.compress_queue import decode
from platform_server.apps.assets.services.compress_runtime import (
    CompressorRuntime,
    resolve_compressor,
)

_logger = get_logger("platform.assets.compress_worker")
_GLB_MAGIC = b"glTF"  # GLB 文件魔数


def _resolve_model_source(raw: Path) -> Path:
    """根据文件头返回具有匹配扩展名的模型源文件路径。

    Args: raw。
    """
    with raw.open("rb") as handle:
        head = handle.read(len(_GLB_MAGIC))
    if head == _GLB_MAGIC:
        return raw
    gltf_path = raw.with_suffix(".gltf")
    raw.rename(gltf_path)
    return gltf_path


COMPRESS_TIMEOUT_S = 30 * 60  # 单档压缩超时秒数
KILL_GRACE_S = 5.0  # 终止等待宽限秒数
CLAIM_IDLE_MS = 2 * 60 * 60 * 1000  # 滞留任务认领空闲毫秒数
COMPRESS_BLOCK_MS = 5_000  # 队列读取阻塞毫秒数


@dataclass(frozen=True)
class CompressOptions:
    """压缩消费者的运行配置。"""

    target: StreamGroup
    script: Path  # 压缩脚本路径
    node: str = "node"  # Node 可执行文件
    runtime: CompressorRuntime | None = None
    block_ms: int = COMPRESS_BLOCK_MS
    batch: int = 1
    claim_idle_ms: int = CLAIM_IDLE_MS


async def _exec_compressor(
    *, runtime: CompressorRuntime, source: Path, output: Path, ratio: float
) -> None:
    """使用已解析运行时执行一次模型压缩子进程。

    Args: runtime, source, output, ratio。
    """
    try:
        process = await asyncio.create_subprocess_exec(
            runtime.node,
            str(runtime.script),
            str(source),
            str(output),
            str(ratio),
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as error:
        raise RuntimeError(
            "无法启动 Node；请检查 PLATFORM_ASSETCOMPRESS_NODE"
            f"（{runtime.node}）及 NSSM 服务账户的执行权限：{error}"
        ) from error
    try:
        async with asyncio.timeout(COMPRESS_TIMEOUT_S):
            _, stderr = await process.communicate()
    except TimeoutError:
        await _reap(process)
        raise RuntimeError("压缩超时，模型可能过大") from None
    except asyncio.CancelledError:
        with suppress(TimeoutError):
            await _reap(process)
        raise
    if process.returncode != 0:
        reason = stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(reason or "压缩失败")


async def run_compressor(
    *, script: Path, node: str, source: Path, output: Path, ratio: float
) -> None:
    """执行一次模型压缩任务并在失败时抛出异常。

    Args: script, node, source, output, ratio。
    """
    runtime = await asyncio.to_thread(
        resolve_compressor, node=node, script=str(script)
    )
    await _exec_compressor(
        runtime=runtime, source=source, output=output, ratio=ratio
    )


async def _reap(process: asyncio.subprocess.Process) -> None:
    """终止并等待回收指定子进程。

    Args: process。
    """
    with suppress(ProcessLookupError):
        process.kill()
    await asyncio.wait_for(process.wait(), KILL_GRACE_S)


@dataclass(frozen=True)
class ContentVersion:
    """压缩任务读取的素材版本快照。"""

    asset_id: uuid.UUID
    revision: uuid.UUID | None


class ModelCompressor:
    """负责生成并持久化模型各压缩档位产物。"""

    def __init__(
        self,
        *,
        database: Database,
        store: ObjectStore,
        options: CompressOptions,
    ) -> None:
        """初始化模型压缩器及其依赖。

        Args: database, store, options。
        """
        self._database = database
        self._store = store
        self._options = options

    async def compress(self, asset_id: uuid.UUID) -> None:
        """压缩指定模型素材尚未完成的档位。

        Args: asset_id。
        """
        version, pending = await self._pending_variants(asset_id)
        if not pending:
            return
        with tempfile.TemporaryDirectory(prefix="dt-compress-") as workdir:
            root = Path(workdir)
            raw = root / "original.glb"
            try:
                await self._store.download_to(
                    keys.revision_key(asset_id, version.revision), raw
                )
            except ObjectStoreError as error:
                await self._fail_all(version, pending, f"取不到原件：{error}")
                return
            source = await asyncio.to_thread(_resolve_model_source, raw)
            for name in pending:
                await self._one(version, name, source, root)

    async def _pending_variants(
        self, asset_id: uuid.UUID
    ) -> tuple[ContentVersion, tuple[str, ...]]:
        """查询指定模型素材的版本快照及待压缩档位列表。

        Args: asset_id。
        """
        async with self._database.session() as session:
            asset = await crud.get(session, asset_id)
            if asset is None or asset.kind != "model":
                return ContentVersion(asset_id, None), ()
            version = ContentVersion(asset_id, asset.content_revision)
            rows = await crud.asset_variant.list_for_asset(session, asset_id)
        done = {row.variant for row in rows if row.status == "ready"}
        return version, tuple(
            name for name in variants.derived() if name not in done
        )

    async def _one(
        self, version: ContentVersion, name: str, source: Path, root: Path
    ) -> None:
        """压缩并记录单个档位结果。

        Args: version, name, source, root。
        """
        spec = variants.spec_of(name)
        if spec is None:  # pragma: no cover - 目录自洽，取不到即代码错
            return
        output = root / f"{name}.glb"
        try:
            if self._options.runtime is not None:
                await _exec_compressor(
                    runtime=self._options.runtime,
                    source=source,
                    output=output,
                    ratio=spec.simplify_ratio,
                )
            else:
                await run_compressor(
                    script=self._options.script,
                    node=self._options.node,
                    source=source,
                    output=output,
                    ratio=spec.simplify_ratio,
                )
            stat = await self._upload(version, name, output)
        except (RuntimeError, ObjectStoreError, OSError) as error:
            _logger.warning(
                "asset_variant_failed",
                "一档压不出来，其余档继续",
                asset_id=str(version.asset_id),
                variant=name,
                error=error,
            )
            await self._write(version, name, None, str(error))
            return
        await self._write(version, name, stat, "")

    async def _upload(
        self, version: ContentVersion, name: str, output: Path
    ) -> VariantResult:
        """上传压缩产物并返回存储端确认的元数据。

        Args: version, name, output。
        """
        key = keys.revision_key(version.asset_id, version.revision, name)
        await self._store.upload_from(
            key, output, content_type="model/gltf-binary"
        )
        stat = await self._store.stat(key)
        if stat is None:  # pragma: no cover - 刚写完就读不到即存储端错
            raise RuntimeError("压缩产物写进去了却读不回来")
        return VariantResult(size_bytes=stat.size_bytes, checksum=stat.etag)

    async def _write(
        self,
        version: ContentVersion,
        name: str,
        stat: VariantResult | None,
        reason: str,
    ) -> None:
        """持久化单个档位的压缩结果。

        Args: version, name, stat, reason。
        """
        async with self._database.session() as session:
            if not await lock_revision(
                session, version.asset_id, version.revision
            ):
                return
            if stat is None:
                await crud.asset_variant.mark_failed(
                    session, version.asset_id, name, reason
                )
            else:
                await crud.asset_variant.mark_ready(
                    session, version.asset_id, name, stat
                )

    async def _fail_all(
        self, version: ContentVersion, names: tuple[str, ...], reason: str
    ) -> None:
        """将指定档位批量标记为失败。

        Args: version, names, reason。
        """
        for name in names:
            await self._write(version, name, None, reason)


class CompressConsumer:
    """负责从队列拉取、执行并确认模型压缩任务。"""

    def __init__(
        self,
        *,
        stream: StreamLike,
        compressor: ModelCompressor,
        options: CompressOptions,
    ) -> None:
        """初始化压缩队列消费者及其依赖。

        Args: stream, compressor, options。
        """
        self._stream = stream
        self._compressor = compressor
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止拉取新压缩任务。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """等待当前在途压缩任务完成直至超时。

        Args: timeout_s。
        """
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "asset_compress_drain_timeout",
                "在途压缩未能在宽限期内跑完，未确认的消息会被重新认领",
            )

    async def run(self) -> None:
        """运行压缩任务消费循环直至收到停止信号。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info("asset_compress_worker_started", "模型压缩消费者已启动")
        while not self._is_stopping:
            try:
                entries = await self._fetch()
            except Exception as error:
                _logger.error(
                    "asset_compress_read_failed", "取压缩任务失败", error=error
                )
                await asyncio.sleep(self._options.block_ms / 1000)
                continue
            for entry in entries:
                await self._handle(entry)

    async def _fetch(self) -> list[StreamEntry]:
        """获取待处理的滞留任务或新到达任务。"""
        options = self._options
        claimed = await self._stream.claim_stale(
            options.target,
            min_idle_ms=options.claim_idle_ms,
            count=options.batch,
        )
        if claimed:
            return claimed
        return await self._stream.read_group(
            options.target, count=options.batch, block_ms=options.block_ms
        )

    async def _handle(self, entry: StreamEntry) -> None:
        """处理并确认单条压缩任务消息。

        Args: entry。
        """
        self._idle.clear()
        try:
            await self._run_job(entry)
            await self._ack(entry)
        finally:
            self._idle.set()

    async def _run_job(self, entry: StreamEntry) -> None:
        """解码并执行单条压缩任务消息。

        Args: entry。
        """
        try:
            message = decode(entry.fields)
            if message is None:
                _logger.warning(
                    "asset_compress_message_unreadable",
                    "读不懂的压缩任务，丢弃",
                    entry_id=entry.entry_id,
                )
            else:
                await self._compressor.compress(message.asset_id)
        except Exception as error:
            _logger.error(
                "asset_compress_failed",
                "压缩任务异常，已确认不再重投",
                entry_id=entry.entry_id,
                error=error,
            )

    async def _ack(self, entry: StreamEntry) -> None:
        """确认单条已处理的队列消息。

        Args: entry。
        """
        try:
            await self._stream.ack(self._options.target, entry.entry_id)
        except Exception as error:
            _logger.warning(
                "asset_compress_ack_failed",
                "压缩任务确认失败，会被重新认领",
                entry_id=entry.entry_id,
                error=error,
            )
