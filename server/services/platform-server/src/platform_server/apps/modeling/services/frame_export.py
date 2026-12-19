"""把一次运行里某个端口的**全量帧**写成 CSV，以及把它取回来交给下载。

摘要那一份有硬上限（200 行）——它是给人看一眼的，不是数据。想把处理好的数据
拿走是另一件事，且要另一个权限码（docs/MODELING_PLATFORM_DESIGN.md D12）。

⚠ 这些 CSV 里含**台账原始数据**，所以下载要 `dataset:record:export`，
不是 `modeling:view` 就够。
⚠ 默认不写：运行参数上那一档默认关。默认开会让每一次运行都往对象存储写几十
MB，而绝大多数运行只是在调参数。
⚠ 与运行记录同一个保留期：清理那一趟按 `modeling/runs/{run_id}/` 整片删，
CSV 与二进制产物都在那个前缀底下。
"""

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

# CSV 的内容类型
CONTENT_TYPE = "text/csv; charset=utf-8"

# 单端口的导出行数与编码时间预算
MAX_EXPORT_ROWS = 200_000
ENCODE_TIMEOUT_S = 30.0

# 时刻那一列在 CSV 里的表头。⚠ 与任何一个真实列 key 都不会撞：帧的列 key 来自
# 台账列名，而这个名字里有下划线包起来的保留形状
INDEX_HEADER = "__ts__"


@dataclass(frozen=True)
class ExportedFrame:
    """写出去的一份 CSV。"""

    object_key: str
    row_count: int
    size_bytes: int
    is_truncated: bool


_SAFE_KEY_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


def frame_key(run_id: str, node_id: str, port: str) -> str:
    """一次运行里某个节点某个端口的 CSV 键。

    ⚠ 键由服务端拼，请求里的任何字符串都不进来。
    Args: run_id, node_id, port。
    """
    if not _SAFE_KEY_SEGMENT.fullmatch(node_id):
        raise ValueError(f"非法的节点标识：{node_id!r}")
    if not _SAFE_KEY_SEGMENT.fullmatch(port):
        raise ValueError(f"非法的端口标识：{port!r}")
    return f"modeling/runs/{run_id}/frames/{node_id}.{port}.csv"


def to_csv(frame: Frame) -> tuple[bytes, int, bool]:
    """把一张帧写成 CSV 字节，回 (字节, 行数, 是否被截断)。

    ⚠ 带索引的帧要把时刻写成**第一列**：不写的话，导出来的数据没法与台账对上，
    而那正是导出的用处。
    Args: frame。
    """
    buffer = io.StringIO(newline="")
    kept = _write_csv(buffer, frame)
    return (
        buffer.getvalue().encode("utf-8"),
        kept,
        frame.row_count > kept,
    )


def _write_csv(stream: TextIO, frame: Frame) -> int:
    """将保留的行写进文本流并返回行数。Args: stream, frame。"""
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
    """子进程逐行写入 CSV，只回行数与大小。Args: path, frame。"""
    with path.open("w", encoding="utf-8", newline="") as stream:
        kept = _write_csv(stream, frame)
    return kept, path.stat().st_size


def _bounded_frame(frame: Frame) -> Frame:
    """只把能导出的行送进进程池。Args: frame。"""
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
    """编码并上传一个端口的临时文件。Args: store, key, frame, pool。"""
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
    """把一个节点每个输出端口的帧都写出去，回按端口建键的元信息。

    ⚠ 写不进去只记一条日志、**不让这个节点失败**：全量产物是附加品，
    为它把一次跑通的训练判成失败是本末倒置。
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
    """一份可以直接交给浏览器的 CSV。"""

    filename: str
    payload: bytes


_STREAM_CHUNK_BYTES = 64 * 1024


@dataclass(frozen=True)
class DownloadStream:
    """按块流式传输的 CSV，传输结束后自动清理临时目录。"""

    filename: str
    directory: Path
    path: Path

    async def chunks(self) -> AsyncIterator[bytes]:
        """在独立线程按块读取 CSV，不把整份文件读入 API 进程内存。"""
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
    """按临时文件流式打开端口 CSV。Args: session, store, wanted。"""
    active_store, object_key = await _resolve_object_key(session, store, wanted)
    directory = Path(await asyncio.to_thread(mkdtemp, prefix="dt-frame-"))
    # ⚠ 临时文件固定名，绝不把外部 node_id/port 拼进本地文件系统路径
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
    """把某个端口那份 CSV 取回来。

    ⚠ 字节**走服务端转发**，不发预签名 URL：SigV4 把 Host 也签进去，而边缘那条
    `/oss/` location 会把 Host 换成站点自己的域名，签出来的链接到了存储端一律
    验签失败。转发多一跳，但它是这个部署形态下唯一走得通的做法（偏离 D12 的
    「短时预签名 URL」，理由就在这里）。
    Args: session, store, wanted。
    """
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
    """要取哪一份。打成一包是因为形参上限是 5。"""

    run_id: uuid.UUID
    node_id: str
    port: str
