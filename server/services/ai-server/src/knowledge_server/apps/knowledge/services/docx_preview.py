"""提供将 DOCX 文档派生为 PDF 预览件的能力。"""

import asyncio
import os
import shutil
import signal
import tempfile
import uuid
import xml.etree.ElementTree as ET
import zipfile
import zlib
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Protocol

from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.sources import (
    preview_key,
    suffix_of,
)
from knowledge_server.settings import MAX_RAW_BYTES
from lib.logging import get_logger
from lib.objectstore import ObjectStore, ObjectStoreError

_logger = get_logger("knowledge.docx_preview")

PDF_MEDIA_TYPE = "application/pdf"  # PDF 媒体类型
PDF_HEADER = b"%PDF-"  # PDF 文件头标识
MAX_UNPACKED_BYTES = MAX_RAW_BYTES * 8  # DOCX 解包字节上限
MAX_RELATIONSHIP_BYTES = 4 * 1024 * 1024  # 关系表字节上限
KILL_GRACE_S = 5.0  # 子进程终止等待宽限（秒）
_COPY_CHUNK_BYTES = 64 * 1024  # 流式复制分块字节数
# 允许的压缩方式
_ALLOWED_ZIP_METHODS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})

_BLOCKED_RELATIONSHIP_SUFFIXES = (  # 禁止的关系类型后缀
    "/aFChunk",
    "/attachedTemplate",
    "/externalLink",
    "/oleObject",
    "/package",
)
_INHERITED_ENV = (  # 允许继承的环境变量名
    "DYLD_LIBRARY_PATH",
    "LD_LIBRARY_PATH",
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
)


class PreviewRenderFailed(RuntimeError):
    """表示 DOCX 派生 PDF 预览生成失败。"""


@dataclass(frozen=True)
class PreviewArtifact:
    """表示生成的可存储 PDF 预览产物。"""

    content: bytes


class DocumentPreviewer(Protocol):
    """定义 DOCX 预览派生器的探活与渲染契约。"""

    async def probe(self) -> None:
        """校验预览派生运行环境可用。"""
        ...

    async def render(self, raw: RawItem) -> PreviewArtifact | None:
        """将文档原件渲染为 PDF 预览产物。

        Args: raw。
        """
        ...


@dataclass(frozen=True)
class LibreOfficeDocxPreviewer:
    """基于 LibreOffice 的 DOCX 转 PDF 预览派生器。"""

    executable: str
    timeout_s: float
    max_output_bytes: int = MAX_RAW_BYTES

    async def probe(self) -> None:
        """校验转换可执行文件是否可用。"""
        await asyncio.to_thread(_resolved_command, self.executable)

    async def render(self, raw: RawItem) -> PreviewArtifact | None:
        """将 DOCX 原件转换为 PDF 预览产物。

        Args: raw。
        """
        if suffix_of(raw.filename) != ".docx":
            return None
        with tempfile.TemporaryDirectory(prefix="dt-docx-preview-") as made:
            root = Path(made)
            source = root / "document.docx"
            output = root / "document.pdf"
            await asyncio.to_thread(_write_sanitized_docx, raw.content, source)
            await _run_libreoffice(
                self.executable, source, root, self.timeout_s
            )
            try:
                size = await asyncio.to_thread(lambda: output.stat().st_size)
                if size > self.max_output_bytes:
                    raise PreviewRenderFailed("DOCX 派生 PDF 超过大小上限")
                pdf = await asyncio.to_thread(output.read_bytes)
            except OSError as error:
                raise PreviewRenderFailed("LibreOffice 没有产出 PDF") from error
        return PreviewArtifact(content=_checked_pdf(pdf, self.max_output_bytes))


def build_previewer(
    is_enabled: bool, executable: str, timeout_s: float
) -> DocumentPreviewer | None:
    """根据开关与配置构建预览派生器实例。

    Args: is_enabled, executable, timeout_s。
    """
    if not is_enabled:
        return None
    return LibreOfficeDocxPreviewer(
        executable=executable.strip(), timeout_s=timeout_s
    )


async def generate_preview(
    previewer: DocumentPreviewer | None,
    store: ObjectStore | None,
    where: tuple[uuid.UUID, uuid.UUID],
    raw: RawItem,
) -> bool:
    """尝试生成并存储文档的 PDF 预览产物。

    Args: previewer, store, where, raw。
    """
    if previewer is None or store is None:
        return False
    base_id, document_id = where
    try:
        artifact = await previewer.render(raw)
        if artifact is None:
            return False
        await store.put_bytes(
            preview_key(base_id, document_id),
            artifact.content,
            content_type=PDF_MEDIA_TYPE,
        )
    except (
        PreviewRenderFailed,
        ObjectStoreError,
        OSError,
        zlib.error,
    ) as error:
        _logger.warning(
            "docx_preview_failed",
            "DOCX 预览派生失败，正文摄取继续",
            document_id=str(document_id),
            error=error,
        )
        return False
    return True


def _resolved_command(executable: str) -> str:
    """解析并校验可执行文件路径。

    Args: executable。
    """
    found = shutil.which(executable)
    if found is None:
        raise PreviewRenderFailed(
            "DOCX 派生预览已启用，但找不到 LibreOffice 可执行文件"
        )
    return found


def _write_sanitized_docx(content: bytes, target: Path) -> None:
    """校验并清洗 DOCX 后写入目标路径。

    Args: content, target。
    """
    try:
        with zipfile.ZipFile(BytesIO(content)) as source:
            entries = source.infolist()
            if sum(one.file_size for one in entries) > MAX_UNPACKED_BYTES:
                raise PreviewRenderFailed("DOCX 解包后过大，未生成预览")
            _reject_macros(entries)
            total_written = 0
            with zipfile.ZipFile(
                target,
                "w",
                compression=zipfile.ZIP_DEFLATED,
                compresslevel=6,
            ) as cleaned:
                for entry in entries:
                    total_written += _copy_entry(
                        source,
                        cleaned,
                        entry,
                        remaining_bytes=MAX_UNPACKED_BYTES - total_written,
                    )
    except (
        zipfile.BadZipFile,
        RuntimeError,
        zlib.error,
        EOFError,
        NotImplementedError,
    ) as error:
        if isinstance(error, PreviewRenderFailed):
            raise
        raise PreviewRenderFailed("这份 DOCX 的压缩结构无效") from error


def _assert_stream_complete(stream: object) -> None:
    """校验压缩流已完整读取且声明大小相符。

    Args: stream。
    """
    decompressor = getattr(stream, "_decompressor", None)
    if decompressor is not None and (
        not getattr(decompressor, "eof", True)
        or bool(getattr(decompressor, "unconsumed_tail", b""))
    ):
        raise PreviewRenderFailed("DOCX 压缩条目体积声明与内容不符")


def _read_bounded_rels(
    source: zipfile.ZipFile, entry: zipfile.ZipInfo, max_bytes: int
) -> bytes:
    """在字节上限内读取关系表条目内容。

    Args: source, entry, max_bytes。
    """
    chunks = bytearray()
    with source.open(entry) as opened:
        while chunk := opened.read(_COPY_CHUNK_BYTES):
            chunks.extend(chunk)
            if len(chunks) > max_bytes:
                raise PreviewRenderFailed("DOCX 关系表过大")
        _assert_stream_complete(opened)
    return bytes(chunks)


def _copy_entry(
    source: zipfile.ZipFile,
    target: zipfile.ZipFile,
    entry: zipfile.ZipInfo,
    *,
    remaining_bytes: int,
) -> int:
    """按安全限制复制单个压缩条目并返回写入字节数。

    Args: source, target, entry, remaining_bytes。
    """
    if entry.is_dir():
        return 0
    if entry.compress_type not in _ALLOWED_ZIP_METHODS:
        raise PreviewRenderFailed("DOCX 使用了不支持的压缩方式")
    if entry.file_size > remaining_bytes:
        raise PreviewRenderFailed("DOCX 解包后过大，未生成预览")
    copied = zipfile.ZipInfo(entry.filename, date_time=entry.date_time)
    copied.compress_type = entry.compress_type
    copied.create_system = 0
    copied.external_attr = 0x20
    if entry.filename.casefold().endswith(".rels"):
        rels_limit = min(MAX_RELATIONSHIP_BYTES, remaining_bytes)
        if entry.file_size > rels_limit:
            raise PreviewRenderFailed("DOCX 关系表过大")
        raw_rels = _read_bounded_rels(source, entry, rels_limit)
        target.writestr(copied, _safe_relationships(raw_rels))
        return len(raw_rels)
    copied_bytes = 0
    with (
        source.open(entry) as opened,
        target.open(copied, "w", force_zip64=True) as written,
    ):
        while chunk := opened.read(_COPY_CHUNK_BYTES):
            copied_bytes += len(chunk)
            if copied_bytes > remaining_bytes:
                raise PreviewRenderFailed("DOCX 解包后过大，未生成预览")
            written.write(chunk)
        _assert_stream_complete(opened)
    return copied_bytes


def _reject_macros(entries: list[zipfile.ZipInfo]) -> None:
    """拒绝包含宏内容的文档压缩条目。

    Args: entries。
    """
    if any(
        one.filename.casefold().endswith("vbaproject.bin") for one in entries
    ):
        raise PreviewRenderFailed("带宏的 Word 文件不生成页面预览")


def _safe_relationships(content: bytes) -> bytes:
    """校验并移除关系表中的外链与不安全嵌入项。

    Args: content。
    """
    if len(content) > MAX_RELATIONSHIP_BYTES:
        raise PreviewRenderFailed("DOCX 关系表过大")
    declaration_scan = _decoded_xml(content).upper()
    if "<!DOCTYPE" in declaration_scan or "<!ENTITY" in declaration_scan:
        raise PreviewRenderFailed("DOCX 关系表包含不安全的 XML 声明")
    try:
        root = ET.fromstring(  # noqa: S314  # 已拒绝 DTD/ENTITY 且长度有界
            content
        )
    except ET.ParseError as error:
        raise PreviewRenderFailed("DOCX 关系表无效") from error
    removed = False
    for relation in list(root):
        kind = relation.attrib.get("Type", "")
        is_external = (
            relation.attrib.get("TargetMode", "").casefold() == "external"
        )
        if is_external or kind.endswith(_BLOCKED_RELATIONSHIP_SUFFIXES):
            root.remove(relation)
            removed = True
    if not removed:
        return content
    serialized = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    return serialized.replace(b"xmlns:ns0=", b"xmlns=").replace(b"ns0:", b"")


def _decoded_xml(content: bytes) -> str:
    """根据字节特征解码关系表 XML 文本。

    Args: content。
    """
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    elif content.startswith(b"<\x00"):
        encoding = "utf-16-le"
    elif content.startswith(b"\x00<"):
        encoding = "utf-16-be"
    else:
        encoding = "utf-8-sig"
    try:
        return content.decode(encoding)
    except UnicodeDecodeError as error:
        raise PreviewRenderFailed("DOCX 关系表编码无效") from error


def _office_environment(root: Path) -> dict[str, str]:
    """构造转换子进程所需的最小环境变量集合。

    Args: root。
    """
    inherited = {key.casefold(): value for key, value in os.environ.items()}
    made = {
        key: inherited[key.casefold()]
        for key in _INHERITED_ENV
        if key.casefold() in inherited
    }
    made.update(
        {
            "HOME": str(root),
            "LANG": inherited.get("lang", "C.UTF-8"),
            "LC_ALL": inherited.get("lc_all", "C.UTF-8"),
            "SAL_USE_VCLPLUGIN": "svp",
            "TEMP": str(root),
            "TMP": str(root),
            "TMPDIR": str(root),
            "USERPROFILE": str(root),
        }
    )
    return made


async def _run_libreoffice(
    executable: str, source: Path, output_dir: Path, timeout_s: float
) -> None:
    """执行文档到 PDF 的转换并在超时或取消时终止子进程。

    Args: executable, source, output_dir, timeout_s。
    """
    command = await asyncio.to_thread(_resolved_command, executable)
    profile = (output_dir / "profile").as_uri()
    process = await asyncio.create_subprocess_exec(
        command,
        "--headless",
        "--safe-mode",
        "--nologo",
        "--nodefault",
        "--nofirststartwizard",
        "--nolockcheck",
        f"-env:UserInstallation={profile}",
        "--convert-to",
        "pdf:writer_pdf_Export",
        "--outdir",
        str(output_dir),
        str(source),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.DEVNULL,
        env=_office_environment(output_dir),
        start_new_session=True,
    )
    try:
        async with asyncio.timeout(timeout_s):
            await process.communicate()
    except TimeoutError:
        await _kill(process)
        raise PreviewRenderFailed("DOCX 预览转换超时") from None
    except asyncio.CancelledError:
        await _kill(process)
        raise
    if process.returncode != 0:
        raise PreviewRenderFailed("LibreOffice 无法转换这份 DOCX")


async def _kill(process: asyncio.subprocess.Process) -> None:
    """终止转换子进程组并回收进程句柄。

    Args: process。
    """
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        if process.returncode is None:
            process.kill()
    try:
        await asyncio.wait_for(process.wait(), KILL_GRACE_S)
    except TimeoutError:
        return


def _checked_pdf(content: bytes, limit: int) -> bytes:
    """校验输出字节为有效 PDF 且未超过大小上限。

    Args: content, limit。
    """
    if not content.startswith(PDF_HEADER):
        raise PreviewRenderFailed("LibreOffice 产出的不是 PDF")
    if len(content) > limit:
        raise PreviewRenderFailed("DOCX 派生 PDF 超过大小上限")
    return content
