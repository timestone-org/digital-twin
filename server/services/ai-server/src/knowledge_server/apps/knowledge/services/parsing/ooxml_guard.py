"""OOXML 归档安全预检与插图媒体类型白名单，供本地解析与预览共用。"""

import io
import zipfile
import zlib

from knowledge_server.apps.knowledge.services.parsing.ports import (
    UnsupportedRawItem,
)

# 安全位图媒体类型白名单，排除可执行主动内容
SAFE_FIGURE_MEDIA_TYPES = frozenset(
    {"image/png", "image/jpeg", "image/webp", "image/gif"}
)
MAX_OOXML_ENTRIES = 4_000  # 归档允许的最大条目数
MAX_OOXML_UNPACKED_BYTES = 256 * 1024 * 1024  # 归档允许的最大解压字节数
_CHUNK_BYTES = 64 * 1024  # 解压校验单次读取块大小
# 允许的归档压缩算法集合
ALLOWED_ZIP_METHODS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})


def is_safe_figure_media_type(media_type: str) -> bool:
    """判断提取插图的媒体类型是否在安全位图白名单内。Args: media_type。"""
    normalized = media_type.split(";", 1)[0].strip().casefold()
    return normalized in SAFE_FIGURE_MEDIA_TYPES


def is_zip_stream_complete(stream: object) -> bool:
    """判断压缩条目读取流是否已完整解压且声明体积与内容一致。

    Args: stream。
    """
    decompressor = getattr(stream, "_decompressor", None)
    return decompressor is None or (
        bool(getattr(decompressor, "eof", True))
        and not bool(getattr(decompressor, "unconsumed_tail", b""))
    )


def _measure_ooxml_entry(
    archive: zipfile.ZipFile, entry: zipfile.ZipInfo, remaining_bytes: int
) -> int:
    """校验单个归档条目的压缩方式并累计解压字节数。

    Args: archive, entry, remaining_bytes。
    """
    if entry.compress_type not in ALLOWED_ZIP_METHODS:
        raise UnsupportedRawItem("Office 文档压缩格式不受支持")
    read_bytes = 0
    with archive.open(entry) as stream:
        while chunk := stream.read(_CHUNK_BYTES):
            read_bytes += len(chunk)
            if read_bytes > remaining_bytes:
                raise UnsupportedRawItem("Office 文档解压体积超限")
        if not is_zip_stream_complete(stream):
            raise UnsupportedRawItem("Office 文档压缩条目体积声明与内容不符")
    return read_bytes


def verify_ooxml_archive(
    content: bytes,
    *,
    max_entries: int = MAX_OOXML_ENTRIES,
    max_unpacked_bytes: int = MAX_OOXML_UNPACKED_BYTES,
) -> None:
    """校验 OOXML 归档的条目数、解压体积与压缩方式有效性。

    Args: content, max_entries, max_unpacked_bytes。
    """
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            entries = archive.infolist()
            if (
                len(entries) > max_entries
                or sum(item.file_size for item in entries) > max_unpacked_bytes
            ):
                raise UnsupportedRawItem("Office 文档解压后体积或条目数超限")
            total_read = 0
            for entry in entries:
                total_read += _measure_ooxml_entry(
                    archive, entry, max_unpacked_bytes - total_read
                )
    except UnsupportedRawItem:
        raise
    except (
        zipfile.BadZipFile,
        zlib.error,
        EOFError,
        RuntimeError,
        NotImplementedError,
    ) as error:
        raise UnsupportedRawItem("Office 文档压缩结构已损坏") from error
