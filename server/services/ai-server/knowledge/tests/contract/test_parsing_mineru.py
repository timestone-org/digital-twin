"""基于真实 MinerU 响应夹具验证解析结果映射契约。"""

import json
import pathlib

import pytest

from knowledge_server.apps.knowledge.services.parsing import (
    ExternalParseFailed,
)
from knowledge_server.apps.knowledge.services.parsing.mineru import (
    MineruBackend,
    blocks_of,
    document_of,
)

FIXTURE = (  # MinerU 响应夹具路径
    pathlib.Path(__file__).parent.parent / "fixtures" / "mineru_file_parse.json"
)
SENTINELS = {"PAGE-ONE": 1, "PAGE-TWO": 2, "PAGE-THREE": 3}  # 页码哨兵映射


def _payload() -> dict[str, object]:
    """读取 MinerU 响应夹具数据。"""
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_the_fixture_still_ships_content_list_as_a_json_string() -> None:
    """验证响应夹具中的版面列表字段为 JSON 字符串。"""
    one = _payload()["results"]["spec"]  # pyright: ignore[reportIndexIssue]
    assert isinstance(one["content_list"], str)


def test_every_block_carries_the_page_it_came_from() -> None:
    """验证所有解析块均携带页码信息。"""
    made = document_of("spec.pdf", _payload())
    assert made.blocks
    assert all(one.locator.page is not None for one in made.blocks)


@pytest.mark.parametrize(("mark", "page"), sorted(SENTINELS.items()))
def test_the_page_number_is_right_not_just_present(
    mark: str, page: int
) -> None:
    """验证解析块页码与对应内容实际所在页一致。

    Args: mark, page。
    """
    made = document_of("spec.pdf", _payload())
    hit = [one for one in made.blocks if mark in one.text]
    assert len(hit) == 1
    assert hit[0].locator.page == page


def test_the_table_header_is_folded_into_every_row() -> None:
    """验证表格行文本保留对应表头列名。"""
    made = document_of("spec.pdf", _payload())
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert rows
    assert all("参数=" in one.text for one in rows)
    assert any(
        "冷凝器出口温度" in one.text and "上限=65" in one.text for one in rows
    )


def test_the_table_rows_land_on_the_page_the_table_is_on() -> None:
    """验证表格行块均归属表格所在页码。"""
    made = document_of("spec.pdf", _payload())
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert {one.locator.page for one in rows} == {2}


def test_the_figure_caption_survives_as_searchable_text() -> None:
    """验证图片图注保留在可检索的块文本中。"""
    made = document_of("spec.pdf", _payload())
    figures = [one for one in made.blocks if one.kind == "figure"]
    assert any("冷却水回路示意图" in one.text for one in figures)


def test_a_figure_block_points_at_the_bytes_by_basename() -> None:
    """验证图片块引用与图片附件键名按文件名对齐。"""
    made = document_of("spec.pdf", _payload())
    refs = {one.figure_ref for one in made.blocks if one.kind == "figure"}
    assert refs
    assert refs <= {one.ref for one in made.figures}
    assert all("/" not in one for one in refs)


def test_the_image_bytes_come_out_of_the_data_uri() -> None:
    """验证图片附件能够正确解码出字节内容与媒体类型。"""
    made = document_of("spec.pdf", _payload())
    assert made.figures
    assert all(one.content for one in made.figures)
    assert all(one.media_type.startswith("image/") for one in made.figures)


def test_a_figure_carries_the_page_and_caption_from_the_layout_list() -> None:
    """验证图片附件携带页码、图注与位置框信息。"""
    made = document_of("spec.pdf", _payload())
    drawing = next(
        one for one in made.figures if "冷却水回路示意图" in one.caption
    )
    assert drawing.kind == "image"
    assert drawing.page == 3
    assert drawing.bbox is not None


def test_the_table_screenshot_comes_out_alongside_its_rows() -> None:
    """验证表格截图与表格行文本块同时保留。"""
    made = document_of("spec.pdf", _payload())
    tables = [one for one in made.figures if one.kind == "table"]
    assert len(tables) == 1
    assert tables[0].page == 2
    assert any(one.kind == "table_row" for one in made.blocks)


def test_chart_keeps_its_caption_and_image_location() -> None:
    """验证图表结果保留图注、引用与坐标信息。"""
    fixture = FIXTURE.with_name("mineru_chart_result.json")
    payload = json.loads(fixture.read_text(encoding="utf-8"))
    made = document_of("sample.pdf", payload)

    (block,) = made.blocks
    (figure,) = made.figures
    assert block.kind == "figure"
    assert block.figure_ref == figure.ref == "chart.jpg"
    assert block.locator.page == figure.page == 3
    assert (
        block.text
        == figure.caption
        == ("Figure 1. Cooling unit and its pipe connections.")
    )
    assert figure.kind == "image"
    assert figure.bbox == (100, 235, 810, 501)
    assert figure.media_type == "image/jpeg"
    assert figure.content == b"\xff\xd8\xff\xd9"


def test_a_figure_without_a_caption_still_gets_a_block() -> None:
    """验证无图注图片仍生成非空引用块。"""
    body = {
        "results": {
            "spec": {
                "content_list": json.dumps(
                    [
                        {
                            "type": "image",
                            "img_path": "images/x.jpg",
                            "image_caption": [],
                            "page_idx": 0,
                        }
                    ]
                )
            }
        }
    }
    made = document_of("spec.pdf", body)
    figure = next(one for one in made.blocks if one.kind == "figure")
    assert figure.text
    assert figure.figure_ref == "x.jpg"


def test_a_reply_without_images_still_parses() -> None:
    """验证不含图片附件的响应仍可正常解析正文。"""
    body = {
        "results": {
            "spec": {
                "content_list": json.dumps(
                    [{"type": "text", "text": "正文一句", "page_idx": 0}]
                )
            }
        }
    }
    made = document_of("spec.pdf", body)
    assert made.figures == ()
    assert made.blocks


def test_headings_become_headings_and_carry_a_path() -> None:
    """验证标题识别为标题块并携带标题路径。"""
    made = document_of("spec.pdf", _payload())
    headings = [one for one in made.blocks if one.kind == "heading"]
    assert [one.text for one in headings] == [
        "冷却水系统操作规程",
        "一、适用范围",
        "二、运行参数",
        "三、系统示意",
    ]
    assert all(len(one.locator.path) == 1 for one in headings)


def test_no_block_is_blank() -> None:
    """验证所有解析块均不包含空白正文。"""
    made = document_of("spec.pdf", _payload())
    assert all(one.text.strip() for one in made.blocks)


def test_a_reply_without_the_layout_list_says_which_flag_is_missing() -> None:
    """验证缺少版面列表时错误提示指明缺失字段。"""
    with pytest.raises(ExternalParseFailed, match="return_content_list"):
        document_of("spec.pdf", {"results": {"spec": {"md_content": "# 甲"}}})


def test_an_empty_parse_is_not_passed_off_as_a_document() -> None:
    """验证空版面解析结果会被判为失败而非成功。"""
    with pytest.raises(ExternalParseFailed):
        document_of("spec.pdf", {"results": {"spec": {"content_list": "[]"}}})


def test_no_results_at_all_is_an_error_not_an_empty_document() -> None:
    """验证无解析结果时抛出外部解析失败异常。"""
    with pytest.raises(ExternalParseFailed):
        document_of("spec.pdf", {"results": {}})


def test_office_is_left_to_the_local_parsers() -> None:
    """验证 MinerU 不接管由本地解析器处理的 Office 格式。"""
    made = MineruBackend(base_url="http://mineru:8000")
    assert ".pdf" in made.suffixes
    assert not {".docx", ".xlsx", ".pptx"} & set(made.suffixes)


def _table(body: str, footnote: list[str] | None = None) -> list[object]:
    """构造含表格块的测试版面列表。

    Args: body, footnote。
    """
    return [
        {
            "type": "table",
            "page_idx": 0,
            "table_body": body,
            "table_caption": ["表 1"],
            "table_footnote": footnote or [],
        }
    ]


def test_a_one_row_table_still_lands_as_text() -> None:
    """验证单行表格仍输出为可检索文本行。"""
    made = blocks_of(
        _table("<table><tr><td>额定功率</td><td>15 kW</td></tr></table>")
    )
    rows = [one.text for one in made if one.kind == "table_row"]
    assert rows == ["额定功率 | 15 kW"]


def test_a_merged_header_cell_spans_the_columns_under_it() -> None:
    """验证跨列表头单元格正确展开至对应子列。"""
    made = blocks_of(
        _table(
            '<table><tr><th colspan="2">温度</th><th>单位</th></tr>'
            "<tr><td>60</td><td>65</td><td>℃</td></tr></table>"
        )
    )
    rows = [one.text for one in made if one.kind == "table_row"]
    assert any("单位=℃" in one for one in rows)


def test_the_footnote_survives_an_empty_table_body() -> None:
    """验证表体为空时表格脚注仍作为说明块保留。"""
    made = blocks_of(_table("", ["注：数据取自 2024 年标定"]))
    assert any(
        "2024 年标定" in one.text for one in made if one.kind == "caption"
    )
