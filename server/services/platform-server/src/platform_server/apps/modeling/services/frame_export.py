"""提供运行端口全量帧的 CSV 导出、上传与下载读取能力。"""

import asyncio
import csv
import io
import re
import shutil
import uuid
from collections.abc import AsyncIterator
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from typing import TYPE_CHECKING, TextIO

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.objectstore import ObjectNotFound, ObjectStore, ObjectStoreError
from platform_server.apps.modeling.crud import node_run_crud
from platform_server.apps.modeling.errors import (
    FrameExportMissing,
    NodeRunNotFound,
)
from platform_server.apps.modeling.operators import Frame
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_text,
)

if TYPE_CHECKING:
    from platform_server.apps.modeling.services.run_pool import NodePool

_logger = get_logger("platform.modeling.export")

CONTENT_TYPE = "text/csv; charset=utf-8"  # 导出 CSV 的媒体类型

MAX_EXPORT_ROWS = 200_000  # 单端口导出行数上限
ENCODE_TIMEOUT_S = 30.0  # 单端口 CSV 编码超时秒数

INDEX_HEADER = "__ts__"  # 帧索引在 CSV 中的表头名


@dataclass(frozen=True)
class ExportedFrame:
    """已导出的端口 CSV 元信息。"""

    object_key: str
    row_count: int
    size_bytes: int
    is_truncated: bool


_SAFE_KEY_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")  # 安全键段


def frame_key(run_id: str, node_id: str, port: str) -> str:
    """生成指定运行端口对应的 CSV 对象键。Args: run_id, node_id, port。"""
    if not _SAFE_KEY_SEGMENT.fullmatch(node_id):
        raise ValueError(f"非法的节点标识：{node_id!r}")
    if not _SAFE_KEY_SEGMENT.fullmatch(port):
        raise ValueError(f"非法的端口标识：{port!r}")
    return f"modeling/runs/{run_id}/frames/{node_id}.{port}.csv"


def to_csv(frame: Frame) -> tuple[bytes, int, bool]:
    """将帧序列化为 CSV 字节并返回行数与截断标记。Args: frame。"""
    buffer = io.StringIO(newline="")
    kept = _write_csv(buffer, frame)
    return (
        buffer.getvalue().encode("utf-8"),
        kept,
        frame.row_count > kept,
    )


def _write_csv(stream: TextIO, frame: Frame) -> int:
    """将帧的保留行写入文本流并返回导出行数。Args: stream, frame。"""
    writer = csv.writer(stream)
    has_index = frame.index is not None
    head = [INDEX_HEADER] if has_index else []
    writer.writerow(head + [item.key for item in frame.columns])
    kept = min(frame.row_count, MAX_EXPORT_ROWS)
    for position in range(kept):
        stamp = frame.index[position] if frame.index is not None else None
        writer.writerow(
            ([stamp] if has_index else []) + list(frame.rows[position])
        )
    return kept


def _encode_file(path: Path, frame: Frame) -> tuple[int, int]:
    """将帧写入指定 CSV 文件并返回行数与字节大小。Args: path, frame。"""
    with path.open("w", encoding="utf-8", newline="") as stream:
        kept = _write_csv(stream, frame)
    return kept, path.stat().st_size


def _bounded_frame(frame: Frame) -> Frame:
    """按导出行数上限裁剪帧。Args: frame。"""
    if frame.row_count <= MAX_EXPORT_ROWS:
        return frame
    return replace(
        frame,
        rows=frame.rows[:MAX_EXPORT_ROWS],
        index=None if frame.index is None else frame.index[:MAX_EXPORT_ROWS],
    )


async def write_frame(
    store: ObjectStore, key: str, frame: Frame, *, pool: "NodePool"
) -> ExportedFrame:
    """编码并上传指定端口的全量帧 CSV。Args: store, key, frame, pool。"""
    directory = await asyncio.to_thread(
        TemporaryDirectory, prefix="modeling-frame-"
    )
    path = Path(directory.name) / "frame.csv"
    try:
        kept, size = await pool.run(
            partial(_encode_file, path, _bounded_frame(frame)),
            timeout_s=ENCODE_TIMEOUT_S,
        )
        await store.upload_from(key, path, content_type=CONTENT_TYPE)
    finally:
        try:
            await asyncio.to_thread(directory.cleanup)
        except OSError as error:
            _logger.warning(
                "modeling_frame_temp_cleanup_failed",
                "端口全量结果临时文件清理失败",
                error=error,
            )
    return ExportedFrame(
        object_key=key,
        row_count=kept,
        size_bytes=size,
        is_truncated=frame.row_count > kept,
    )


async def write_all(
    store: ObjectStore | None,
    run_id: str,
    node_id: str,
    frames: dict[str, Frame],
    *,
    pool: "NodePool | None",
) -> dict[str, dict[str, object]]:
    """导出节点各输出端口的帧并返回元信息映射。

    Args: store, run_id, node_id, frames, pool。
    """
    if store is None or pool is None or not frames:
        return {}
    written: dict[str, dict[str, object]] = {}
    for port, frame in sorted(frames.items()):
        try:
            done = await write_frame(
                store, frame_key(run_id, node_id, port), frame, pool=pool
            )
        except (
            BrokenProcessPool,
            ObjectStoreError,
            OSError,
            UnicodeError,
            csv.Error,
        ) as error:
            _logger.warning(
                "modeling_frame_export_failed",
                "端口全量结果导出失败",
                run_id=run_id,
                node_id=node_id,
                port=port,
                error=error,
            )
            continue
        written[port] = {
            "object_key": done.object_key,
            "row_count": done.row_count,
            "size_bytes": done.size_bytes,
            "is_truncated": done.is_truncated,
        }
    return written


@dataclass(frozen=True)
class Download:
    """用于下载的端口 CSV 内容。"""

    filename: str
    payload: bytes


_STREAM_CHUNK_BYTES = 64 * 1024  # 流式下载单块字节数


@dataclass(frozen=True)
class DownloadStream:
    """按块输出并自动清理资源的 CSV 下载流。"""

    filename: str
    directory: Path
    path: Path

    async def chunks(self) -> AsyncIterator[bytes]:
        """按块异步产出 CSV 字节内容。"""
        handle = await asyncio.to_thread(self.path.open, "rb")
        try:
            while True:
                part = await asyncio.to_thread(handle.read, _STREAM_CHUNK_BYTES)
                if not part:
                    break
                yield part
        finally:
            await asyncio.to_thread(handle.close)
            await asyncio.to_thread(shutil.rmtree, self.directory, True)


async def _resolve_object_key(
    session: AsyncSession, store: ObjectStore | None, wanted: "Wanted"
) -> tuple[ObjectStore, str]:
    """校验并返回导出文件对应的对象存储与对象键。

    Args: session, store, wanted。
    """
    row = await node_run_crud.get_node(
        session, run_id=wanted.run_id, node_id=wanted.node_id
    )
    if row is None:
        raise NodeRunNotFound("这个节点在这次运行里没有记录")
    found = as_dict((row.frames_json or {}).get(wanted.port))
    if not found:
        raise FrameExportMissing(
            "这次运行没有留下这个端口的全量结果——"
            "发起运行时要勾上「保留全量结果」"
        )
    if store is None:
        raise FrameExportMissing("本部署没有配对象存储，取不到全量结果")
    object_key = as_text(found.get("object_key"))
    if session.in_transaction():
        await session.commit()
    return store, object_key


async def open_stream(
    session: AsyncSession, store: ObjectStore | None, wanted: "Wanted"
) -> DownloadStream:
    """以流式下载对象打开指定端口 CSV。Args: session, store, wanted。"""
    active_store, object_key = await _resolve_object_key(session, store, wanted)
    directory = Path(await asyncio.to_thread(mkdtemp, prefix="dt-frame-"))
    path = directory / "frame.csv"
    try:
        await active_store.download_to(object_key, path)
    except ObjectNotFound as error:
        await asyncio.to_thread(shutil.rmtree, directory, True)
        raise FrameExportMissing(
            "全量结果已经过了保留期被清掉了，请重跑一遍"
        ) from error
    except BaseException:
        await asyncio.to_thread(shutil.rmtree, directory, True)
        raise
    return DownloadStream(
        filename=f"{wanted.node_id}.{wanted.port}.csv",
        directory=directory,
        path=path,
    )


async def fetch(
    session: AsyncSession, store: ObjectStore | None, wanted: "Wanted"
) -> Download:
    """读取并返回指定端口 CSV 的完整下载内容。Args: session, store, wanted。"""
    active_store, object_key = await _resolve_object_key(session, store, wanted)
    try:
        payload = await active_store.get_bytes(object_key)
    except ObjectNotFound as error:
        raise FrameExportMissing(
            "全量结果已经过了保留期被清掉了，请重跑一遍"
        ) from error
    return Download(
        filename=f"{wanted.node_id}.{wanted.port}.csv", payload=payload
    )


@dataclass(frozen=True)
class Wanted:
    """定位目标导出端口 CSV 的查询参数。"""

    run_id: uuid.UUID
    node_id: str
    port: str
