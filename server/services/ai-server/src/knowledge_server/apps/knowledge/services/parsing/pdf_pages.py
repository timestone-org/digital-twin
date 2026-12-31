"""基于纯标准库读取 PDF 页数，为外部解析分段提供轻量化页数依据。"""

import re
import zlib

_PDF_HEADER_WINDOW = 1024  # 检查 PDF 文件头的前缀字节上限
_MAX_PAGES = 100_000  # 接受的 PDF 页数合理上限
_MAX_DICT_SCAN_BYTES = 262_144  # 单个页树字典扫描字节上限
_MAX_OBJSTM_STREAMS = 64  # 最多解压的压缩对象流数量
_MAX_OBJSTM_BYTES = 2 * 1024 * 1024  # 单个压缩对象流解压字节上限
_MAX_TOTAL_OBJSTM_BYTES = 8 * 1024 * 1024  # 全部压缩对象流解压总字节上限

_PAGES_TYPE_RE = re.compile(rb"/Type\s*/Pages(?![A-Za-z])")  # 页树节点类型匹配
_COUNT_RE = re.compile(rb"/Count\s+(\d+)")  # 页树计数字段匹配
_LEAF_PAGE_RE = re.compile(rb"/Type\s*/Page(?![A-Za-z])")  # 叶子页对象匹配
# 压缩对象流块匹配
_OBJSTM_STREAM_RE = re.compile(
    rb"<<[^<>]{0,2048}/ObjStm[^<>]{0,2048}>>\s*stream\r?\n(.*?)\r?\n?endstream",
    re.DOTALL,
)


def _find_dict_start(data: bytes, marker: int) -> int | None:
    """从标记位置向前查找包围它的字典起始偏移。Args: data, marker。"""
    floor = max(0, marker - _MAX_DICT_SCAN_BYTES)
    cursor = marker - 1
    depth = 0
    while cursor >= floor:
        pair = data[cursor : cursor + 2]
        if pair == b">>":
            depth += 1
            cursor -= 2
            continue
        if pair == b"<<":
            if depth == 0:
                return cursor
            depth -= 1
            cursor -= 2
            continue
        cursor -= 1
    return None


def _find_dict_end(data: bytes, marker: int) -> int | None:
    """从标记位置向后查找包围它的字典结束偏移。Args: data, marker。"""
    limit = min(len(data), marker + _MAX_DICT_SCAN_BYTES)
    cursor = marker
    depth = 0
    while cursor + 1 < limit:
        pair = data[cursor : cursor + 2]
        if pair == b"<<":
            depth += 1
            cursor += 2
            continue
        if pair == b">>":
            if depth == 0:
                return cursor + 2
            depth -= 1
            cursor += 2
            continue
        cursor += 1
    return None


def _enclosing_dict(data: bytes, marker: int) -> bytes | None:
    """截取包围指定标记的完整 PDF 字典字节片。Args: data, marker。"""
    start = _find_dict_start(data, marker)
    if start is None:
        return None
    end = _find_dict_end(data, marker)
    if end is None:
        return None
    return data[start:end]


def _pages_counts(data: bytes) -> list[int]:
    """提取字节段中全部页树字典声明的有效页数。Args: data。"""
    found: list[int] = []
    for match in _PAGES_TYPE_RE.finditer(data):
        segment = _enclosing_dict(data, match.start())
        if segment is None:
            continue
        count_match = _COUNT_RE.search(segment)
        if count_match is None:
            continue
        count = int(count_match.group(1))
        if 0 < count <= _MAX_PAGES:
            found.append(count)
    return found


def _decompressed_objstms(content: bytes) -> list[bytes]:
    """在安全字节上限内解压 PDF 压缩对象流。Args: content。"""
    chunks: list[bytes] = []
    total_bytes = 0
    inspected = 0
    for match in _OBJSTM_STREAM_RE.finditer(content):
        if inspected >= _MAX_OBJSTM_STREAMS:
            break
        inspected += 1
        header = content[match.start() : match.start(1)]
        if b"/FlateDecode" not in header:
            continue
        try:
            decoded = zlib.decompressobj().decompress(
                match.group(1), _MAX_OBJSTM_BYTES + 1
            )
        except zlib.error:
            continue
        if len(decoded) > _MAX_OBJSTM_BYTES:
            continue
        if total_bytes + len(decoded) > _MAX_TOTAL_OBJSTM_BYTES:
            break
        chunks.append(decoded)
        total_bytes += len(decoded)
    return chunks


def pdf_page_count(content: bytes) -> int | None:
    """估算 PDF 原件的总页数，非 PDF 或无法确认时返回 None。Args: content。"""
    if b"%PDF-" not in content[:_PDF_HEADER_WINDOW]:
        return None
    chunks = [content, *_decompressed_objstms(content)]
    counts = [count for chunk in chunks for count in _pages_counts(chunk)]
    if counts:
        return max(counts)
    leaf_total = sum(len(_LEAF_PAGE_RE.findall(chunk)) for chunk in chunks)
    if 0 < leaf_total <= _MAX_PAGES:
        return leaf_total
    return None
