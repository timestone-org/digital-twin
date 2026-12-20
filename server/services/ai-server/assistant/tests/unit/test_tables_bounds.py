"""验证电子表格附件读取时解压体积与行计数的有界保护契约。"""

import io
import zipfile

import pytest
from openpyxl import Workbook

from ai_assistant.apps.chat.schemas.attachment import MAX_CONTENT_CHARS
from ai_assistant.apps.chat.services.perception import (
    UnsupportedInput,
    tables,
)
from ai_assistant.apps.chat.services.perception.tables import (
    MAX_ROWS,
    parse_table,
    summary_of,
    to_text,
)


def _xlsx(count: int) -> bytes:
    """生成指定数据行数的测试用工作簿字节内容。

    Args: count。
    """
    book = Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.append(["code", "name"])
    for index in range(count):
        sheet.append([f"p{index}", f"点{index}"])
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def test_counting_stops_at_the_bound_and_says_so(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证行计数达到上限后停止并明确标记截断与超限。

    Args: monkeypatch。
    """
    monkeypatch.setattr(tables, "MAX_COUNTED_ROWS", MAX_ROWS + 100)
    got = parse_table("点表.xlsx", _xlsx(MAX_ROWS + 500))
    assert len(got.rows) == MAX_ROWS
    assert got.is_truncated is True
    assert got.total_rows == MAX_ROWS + 100
    assert got.is_total_capped is True
    assert f"超过 {MAX_ROWS + 100} 行" in to_text(got)
    assert "已截断" in summary_of(got)


def test_a_sheet_under_the_bound_counts_exactly() -> None:
    """验证未达上限的工作表会精确统计总行数。"""
    got = parse_table("点表.xlsx", _xlsx(MAX_ROWS + 50))
    assert got.total_rows == MAX_ROWS + 50
    assert got.is_total_capped is False
    assert f"整张表共 {MAX_ROWS + 50} 行" in to_text(got)


def test_an_oversized_archive_is_refused_before_it_is_opened(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解压体积超限的压缩包在打开前即被拒绝。

    Args: monkeypatch。
    """

    def refuse(*_args: object, **_kwargs: object) -> object:
        """断言不应触发工作簿打开逻辑。

        Args: _args, _kwargs。
        """
        raise AssertionError("超限的压缩包不该被 openpyxl 打开")

    monkeypatch.setattr(tables, "MAX_UNPACKED_BYTES", 1_000)
    monkeypatch.setattr(tables, "load_workbook", refuse)
    with pytest.raises(UnsupportedInput, match="解压后"):
        parse_table("点表.xlsx", _xlsx(10))


def test_a_dense_table_at_the_upload_cap_is_still_read() -> None:
    """验证上传上限内的高压缩比正常表格仍可成功读取。"""
    uploaded = MAX_CONTENT_CHARS * 3 // 4
    buffer = io.BytesIO(_xlsx(10))
    with zipfile.ZipFile(buffer, "a", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/media/pad.bin", bytes(16 * uploaded))
    content = buffer.getvalue()
    assert len(content) < uploaded
    got = parse_table("点表.xlsx", content)
    assert got.total_rows == 10
