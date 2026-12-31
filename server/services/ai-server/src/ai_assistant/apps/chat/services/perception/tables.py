"""将用户上传的表格或纯文本参考文件解析为供模型阅读的文本内容。"""

import csv
import io
import xml.etree.ElementTree as ET
import zipfile
import zlib
from collections.abc import Iterable
from dataclasses import dataclass, field

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from ai_assistant.apps.chat.services.perception.ports import UnsupportedInput

MAX_ROWS = 200  # 保留的数据行上限
MAX_COLUMNS = 30  # 保留的列上限
MAX_CELL = 120  # 单个单元格文本长度上限
MAX_COUNTED_ROWS = 20_000  # 统计总行数的上限
MAX_UNPACKED_BYTES = 50 * 1024 * 1024  # 表格解压后总字节上限
MAX_TEXT_CHARS = 24_000  # 纯文本与渲染结果字符上限

_XLSX_SUFFIXES = (".xlsx", ".xlsm")  # 工作簿文件后缀
TABLE_SUFFIXES = (*_XLSX_SUFFIXES, ".csv")  # 表格类文件后缀
TEXT_SUFFIXES = (  # 纯文本类文件后缀
    ".txt",
    ".md",
    ".markdown",
    ".json",
    ".log",
    ".yaml",
    ".yml",
    ".xml",
    ".ini",
    ".toml",
)


class UnsupportedTable(UnsupportedInput):
    """表示上传文件格式不支持、内容损坏或超出读取限制。"""


@dataclass(frozen=True)
class ParsedTable:
    """表示解析后的表格或纯文本内容及其截断统计信息。"""

    columns: list[str] = field(default_factory=list[str])
    rows: list[list[str]] = field(default_factory=list[list[str]])
    is_truncated: bool = False
    total_rows: int = 0  # 截断前的原始行数或统计下限
    is_total_capped: bool = False  # 原始行数是否达到统计上限
    body: str = ""  # 纯文本文件内容


def parse_table_file(filename: str, content: bytes) -> ParsedTable:
    """按工作簿或 CSV 后缀解析表格内容。

    Args: filename, content。
    """
    lowered = filename.lower()
    if lowered.endswith(_XLSX_SUFFIXES):
        return _read_xlsx(content)
    if lowered.endswith(".csv"):
        return _shape(_read_csv(content))
    raise UnsupportedTable(
        "只认得表格（.xlsx / .xlsm / .csv）或纯文本（.txt / .md / .json 等）"
    )


def parse_text_file(content: bytes) -> ParsedTable:
    """解码并规整纯文本文件内容。

    Args: content。
    """
    return _shape_text(_decode(content))


def parse_table(filename: str, content: bytes) -> ParsedTable:
    """按文件后缀解析上传的表格或纯文本内容。

    Args: filename, content。
    """
    lowered = filename.lower()
    if lowered.endswith(TABLE_SUFFIXES):
        return parse_table_file(filename, content)
    if lowered.endswith(TEXT_SUFFIXES):
        return parse_text_file(content)
    raise UnsupportedTable(
        "只认得表格（.xlsx / .xlsm / .csv）或纯文本（.txt / .md / .json 等）"
    )


def _read_csv(content: bytes) -> Iterable[list[str]]:
    """读取 CSV 字节内容为行迭代器。

    Args: content。
    """
    text = _decode(content)
    return csv.reader(io.StringIO(text))


def _decode(content: bytes) -> str:
    """将字节内容解码为文本，不支持的编码时抛出异常。

    Args: content。
    """
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise UnsupportedTable("这个文件的编码认不出来")


_XLSX_CHUNK_BYTES = 64 * 1024  # 读取压缩条目的分块大小
# 允许的工作簿压缩方式
_ALLOWED_XLSX_COMPRESS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})


_XLSX_CORRUPT_ERRORS = (  # 视为表格损坏的异常集合
    zipfile.BadZipFile,
    zlib.error,
    EOFError,
    RuntimeError,
    KeyError,
    ValueError,
    OSError,
    ET.ParseError,
    InvalidFileException,
)


def _read_xlsx(content: bytes) -> ParsedTable:
    """读取工作簿首个工作表并按上限截断。

    Args: content。
    """
    _check_unpacked(content)
    try:
        book = load_workbook(
            io.BytesIO(content), read_only=True, data_only=True
        )
    except _XLSX_CORRUPT_ERRORS as error:
        raise UnsupportedTable("这份表格文件已损坏，无法读取") from error
    try:
        sheet = book.worksheets[0] if book.worksheets else None
        if sheet is None:
            return ParsedTable()
        return _shape(
            [_cell(value) for value in row]
            for row in sheet.iter_rows(values_only=True)
        )
    except _XLSX_CORRUPT_ERRORS as error:
        raise UnsupportedTable("这份表格文件已损坏，无法读取") from error
    finally:
        book.close()


def _measure_xlsx_entry(
    archive: zipfile.ZipFile,
    info: zipfile.ZipInfo,
    *,
    remaining_bytes: int,
    limit_mb: int,
) -> int:
    """校验并返回单个工作簿条目的实际解压字节数。

    Args: archive, info, remaining_bytes, limit_mb。
    """
    if info.compress_type not in _ALLOWED_XLSX_COMPRESS:
        raise UnsupportedTable("这份表格使用了不支持的压缩方式")
    read_bytes = 0
    with archive.open(info) as stream:
        while chunk := stream.read(_XLSX_CHUNK_BYTES):
            read_bytes += len(chunk)
            if read_bytes > remaining_bytes:
                raise UnsupportedTable(
                    f"这份表格解压后超过 {limit_mb} MB，请拆小再传"
                )
        decompressor = getattr(stream, "_decompressor", None)
        if decompressor is not None and (
            not getattr(decompressor, "eof", True)
            or bool(getattr(decompressor, "unconsumed_tail", b""))
        ):
            raise UnsupportedTable("这份表格压缩条目体积与内容不符")
    return read_bytes


def _check_unpacked(content: bytes) -> None:
    """在打开工作簿前校验解压总体积是否超出限制。

    Args: content。
    """
    limit = MAX_UNPACKED_BYTES // (1024 * 1024)
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            entries = archive.infolist()
            if sum(info.file_size for info in entries) > MAX_UNPACKED_BYTES:
                raise UnsupportedTable(
                    f"这份表格解压后超过 {limit} MB，请拆小再传"
                )
            total_read = 0
            for info in entries:
                total_read += _measure_xlsx_entry(
                    archive,
                    info,
                    remaining_bytes=MAX_UNPACKED_BYTES - total_read,
                    limit_mb=limit,
                )
    except zipfile.BadZipFile:
        return
    except (zlib.error, EOFError, RuntimeError, NotImplementedError) as error:
        raise UnsupportedTable("这份表格文件已损坏，无法读取") from error


def _cell(value: object) -> str:
    """将单元格值转为去空白且按上限截断的字符串。

    Args: value。
    """
    if value is None:
        return ""
    return str(value).strip()[:MAX_CELL]


def _shape(grid: Iterable[list[str]]) -> ParsedTable:
    """将二维行序列规整为带截断标记的表头与数据行结构。

    Args: grid。
    """
    header: list[str] | None = None
    kept: list[list[str]] = []
    total = 0
    for row in grid:
        if not any(cell.strip() for cell in row):
            continue
        if header is None:
            header = [cell.strip()[:MAX_CELL] for cell in row[:MAX_COLUMNS]]
            continue
        if total >= MAX_COUNTED_ROWS:
            return _table(header, kept, total, is_capped=True)
        total += 1
        if len(kept) < MAX_ROWS:
            kept.append([cell.strip()[:MAX_CELL] for cell in row[:MAX_COLUMNS]])
    if header is None:
        return ParsedTable()
    return _table(header, kept, total, is_capped=False)


def _table(
    header: list[str], kept: list[list[str]], total: int, *, is_capped: bool
) -> ParsedTable:
    """构建带行数与截断标记的表格解析结果。

    Args: header, kept, total, is_capped。
    """
    return ParsedTable(
        columns=header,
        rows=kept,
        is_truncated=total > MAX_ROWS,
        total_rows=total,
        is_total_capped=is_capped,
    )


def _shape_text(text: str) -> ParsedTable:
    """将纯文本规整为按字符上限截断的解析结果。

    Args: text。
    """
    stripped = text.strip()
    if stripped == "":
        return ParsedTable()
    return ParsedTable(
        body=stripped[:MAX_TEXT_CHARS],
        is_truncated=len(stripped) > MAX_TEXT_CHARS,
        total_rows=len(stripped.splitlines()),
    )


def to_text(table: ParsedTable) -> str:
    """将解析结果渲染为供模型阅读的文本及截断说明。

    Args: table。
    """
    if table.body != "":
        if table.is_truncated:
            note = f"（只截了开头一段，全文共 {table.total_rows} 行）"
            return f"{table.body}\n{note}"
        return table.body
    if not table.columns:
        return "（这个文件里没有读到任何内容）"
    lines = [" | ".join(table.columns)]
    lines.extend(" | ".join(row) for row in table.rows)
    if table.is_total_capped:
        lines.append(
            f"（只列了前 {MAX_ROWS} 行，整张表超过 {table.total_rows} 行）"
        )
    elif table.is_truncated:
        lines.append(
            f"（只列了前 {MAX_ROWS} 行，整张表共 {table.total_rows} 行）"
        )
    rendered = "\n".join(lines)
    if len(rendered) > MAX_TEXT_CHARS:
        return (
            f"{rendered[:MAX_TEXT_CHARS]}\n"
            f"（表格内容过长，仅展示前 {MAX_TEXT_CHARS} 字）"
        )
    return rendered


def summary_of(table: ParsedTable) -> str:
    """生成用于界面展示的文件规模与截断状态摘要。

    Args: table。
    """
    if table.body != "":
        shape = f"{table.total_rows} 行"
    elif table.columns:
        over = "超过 " if table.is_total_capped else ""
        shape = f"{len(table.columns)} 列 × {over}{table.total_rows} 行"
    else:
        return "空文件"
    return f"{shape}，已截断" if table.is_truncated else shape
