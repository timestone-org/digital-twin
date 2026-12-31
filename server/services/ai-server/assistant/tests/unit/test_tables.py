"""验证参考文件表格解析、纯文本读取与异常输入的处理契约。"""

import io

import pytest
from openpyxl import Workbook

from ai_assistant.apps.chat.services.perception.tables import (
    MAX_ROWS,
    MAX_TEXT_CHARS,
    UnsupportedTable,
    parse_table,
    to_text,
)


def _xlsx(rows: list[list[object]]) -> bytes:
    """根据给定行数据生成测试用工作簿字节内容。

    Args: rows。
    """
    book = Workbook()
    sheet = book.active
    assert sheet is not None
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def test_a_csv_is_read_into_a_header_and_rows() -> None:
    """验证逗号分隔文件可解析为表头与数据行。"""
    got = parse_table(
        "点表.csv", b"code,name\nK1_TT,\xe6\xb8\xa9\xe5\xba\xa6\n"
    )
    assert got.columns == ["code", "name"]
    assert got.rows == [["K1_TT", "温度"]]


def test_a_byte_order_mark_never_reaches_the_first_header() -> None:
    """验证首列表头不会保留字节顺序标记。"""
    got = parse_table("点表.csv", "﻿code,name\na,b\n".encode())
    assert got.columns[0] == "code"


def test_a_local_encoding_falls_back_instead_of_failing() -> None:
    """验证常见本地编码文件可正常解码。"""
    got = parse_table("点表.csv", "编码,名称\na,出口温度\n".encode("gb18030"))
    assert got.columns == ["编码", "名称"]


def test_a_comma_inside_quotes_stays_in_one_cell() -> None:
    """验证引号内的逗号不会被误拆分为多列。"""
    got = parse_table("点表.csv", b'code,address\na,"ns=2;s=A,B"\n')
    assert got.rows == [["a", "ns=2;s=A,B"]]


def test_an_xlsx_is_read_the_same_way() -> None:
    """验证电子表格文件可解析为一致的表头与数据行。"""
    got = parse_table("点表.xlsx", _xlsx([["code", "name"], ["K1_TT", "温度"]]))
    assert got.columns == ["code", "name"]
    assert got.rows == [["K1_TT", "温度"]]


def test_numbers_come_through_as_text() -> None:
    """验证表格中的数值单元格会转换为文本。"""
    got = parse_table("点表.xlsx", _xlsx([["code", "n"], ["a", 12]]))
    assert got.rows == [["a", "12"]]


def test_blank_rows_are_dropped() -> None:
    """验证表格中的空行会被丢弃。"""
    got = parse_table("点表.csv", b"code\na\n\n\n")
    assert got.rows == [["a"]]


def test_a_file_with_nothing_in_it_reads_as_empty() -> None:
    """验证空表格文件会返回空表结构及空内容提示。"""
    got = parse_table("空.csv", b"\n\n")
    assert got.columns == []
    assert to_text(got) == "（这个文件里没有读到任何内容）"


def test_a_long_table_is_truncated_and_says_so() -> None:
    """验证超长表格会被截断并记录总行数与截断标记。"""
    body = "\n".join(f"p{index}" for index in range(MAX_ROWS + 50))
    got = parse_table("点表.csv", f"code\n{body}\n".encode())
    assert len(got.rows) == MAX_ROWS
    assert got.is_truncated is True
    assert got.total_rows == MAX_ROWS + 50


def test_the_truncation_shows_up_in_the_text() -> None:
    """验证表格截断后的文本输出包含总行数说明。"""
    body = "\n".join(f"p{index}" for index in range(MAX_ROWS + 50))
    got = parse_table("点表.csv", f"code\n{body}\n".encode())
    assert str(MAX_ROWS + 50) in to_text(got)


def test_the_text_is_pipe_separated_not_json() -> None:
    """验证表格文本输出使用竖线分隔表头与列。"""
    got = parse_table("点表.csv", b"code,name\na,b\n")
    assert to_text(got).splitlines()[0] == "code | name"


def test_a_text_file_comes_through_verbatim() -> None:
    """验证纯文本文件会保留原始内容并原样输出。"""
    got = parse_table(
        "巡检记录.txt", "上午 9 点，1 号机组正常。\n下午停机。".encode()
    )
    assert got.columns == []
    assert got.body == "上午 9 点，1 号机组正常。\n下午停机。"
    assert to_text(got) == got.body


def test_a_markdown_file_is_treated_as_text_not_a_table() -> None:
    """验证文档类文本文件按纯文本而非表格解析。"""
    got = parse_table("工艺.md", "# 流程\n先开阀，再升温".encode())
    assert got.rows == []
    assert "先开阀" in to_text(got)


def test_a_long_text_is_truncated_and_says_so() -> None:
    """验证超长纯文本会被截断并在输出中提示总行数。"""
    body = "行\n" * MAX_TEXT_CHARS
    got = parse_table("手册.txt", body.encode())
    assert got.is_truncated is True
    assert len(got.body) == MAX_TEXT_CHARS
    assert str(got.total_rows) in to_text(got)


def test_an_empty_text_file_reads_as_empty() -> None:
    """验证仅含空白的纯文本文件会输出空内容提示。"""
    got = parse_table("空.txt", b"  \n\n")
    assert to_text(got) == "（这个文件里没有读到任何内容）"


def test_an_unknown_suffix_is_refused_plainly() -> None:
    """验证不支持的文件后缀会被明确拒绝。"""
    with pytest.raises(UnsupportedTable):
        parse_table("点表.pdf", b"%PDF")


def test_an_unreadable_encoding_is_refused_plainly() -> None:
    """验证无法解码的表格文件会被明确拒绝。"""
    with pytest.raises(UnsupportedTable):
        parse_table("点表.csv", b"\xff\xfe\x00\x00\xff")


def test_a_binary_blob_with_a_text_suffix_is_refused_plainly() -> None:
    """验证伪装成纯文本后缀的二进制内容会被明确拒绝。"""
    with pytest.raises(UnsupportedTable):
        parse_table("伪装.txt", b"\xff\xfe\x00\x00\xff")
