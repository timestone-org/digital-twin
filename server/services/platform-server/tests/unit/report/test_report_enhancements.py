"""报告 HTTP 压缩容错、图表表格布局与富文本 Word 还原的单元测试。"""

from __future__ import annotations

import gzip
import io
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest
from docx import Document
from PIL import Image

from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import (
    ReportApiColumn,
    ReportApiConnection,
    ReportApiSource,
)
from platform_server.apps.report.schemas.document import (
    DocumentNode,
    PageSettings,
)
from platform_server.apps.report.schemas.nodes import DataNodeSpec, SeriesSpec
from platform_server.apps.report.schemas.preview import PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.api_request import (
    MAX_RESPONSE_BYTES,
)
from platform_server.apps.report.services.api_source import (
    ApiSourceReader,
)
from platform_server.apps.report.services.chart_data import (
    LoadedSeries,
    _category_frame,
)
from platform_server.apps.report.services.docx_builder import build_docx
from platform_server.apps.report.services.docx_import import import_docx
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.table import build_table
from platform_server.apps.report.services.table_layout import (
    compute_column_weights,
    format_table,
    visual_width,
)


def _sample_png() -> bytes:
    """生成测试用 PNG 图片字节。"""
    buf = io.BytesIO()
    Image.new("RGB", (20, 10), color=(40, 100, 180)).save(buf, format="PNG")
    return buf.getvalue()


class _ChunkedByteStream(httpx.AsyncByteStream):
    """提供按固定块大小吐出字节的异步响应流替身。"""

    def __init__(self, payload: bytes, chunk_size: int = 1024) -> None:
        """初始化待分块字节数据与块大小。

        Args: payload, chunk_size。
        """
        self._payload = payload
        self._chunk_size = chunk_size
        self.chunks_read = 0

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """异步逐块产出字节数据。"""
        for start in range(0, len(self._payload), self._chunk_size):
            self.chunks_read += 1
            yield self._payload[start : start + self._chunk_size]


@pytest.mark.asyncio
async def test_api_request_supports_gzip_and_blocks_gzip_bomb(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证接口请求支持 gzip 解压并拦截超限压缩响应。

    Args: monkeypatch。
    """
    raw = b'{"value": 42}'
    gz = gzip.compress(raw)

    async def _fake_pinned(_endpoint: str) -> list[httpx.URL]:
        """返回预设直连地址列表。

        Args: _endpoint。
        """
        return [httpx.URL("https://93.184.216.34/data")]

    monkeypatch.setattr(
        "platform_server.apps.report.services.api_request._pinned_urls",
        _fake_pinned,
    )

    transport = httpx.MockTransport(
        lambda _request: httpx.Response(
            200,
            stream=_ChunkedByteStream(gz, chunk_size=8),
            headers={
                "Content-Type": "application/json",
                "Content-Encoding": "gzip",
            },
        )
    )
    conn = ReportApiConnection(
        code="demo", name="Demo", base_url="https://example.com"
    )
    src = ReportApiSource(
        code="s1",
        name="S1",
        connection="demo",
        path="/data",
        columns=[ReportApiColumn(key="v", name="V", pointer="/value")],
    )
    fetched = await ApiSourceReader([conn], transport=transport).fetch(
        [src], "2026-11", "month", "Asia/Shanghai"
    )
    assert fetched["api:s1"].rows[0].values["v"] == Decimal("42")

    bomb = gzip.compress(b"A" * (MAX_RESPONSE_BYTES + 256 * 1024))
    bomb_stream = _ChunkedByteStream(bomb, chunk_size=128)
    bomb_transport = httpx.MockTransport(
        lambda _request: httpx.Response(
            200,
            stream=bomb_stream,
            headers={
                "Content-Type": "application/json",
                "Content-Encoding": "gzip",
            },
        )
    )
    with pytest.raises(ReportInvalid, match="超过"):
        await ApiSourceReader([conn], transport=bomb_transport).fetch(
            [src], "2026-11", "month", "Asia/Shanghai"
        )


@pytest.mark.asyncio
async def test_api_source_filter_flexible_ts_and_missing_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证弹性时间戳解析、时间窗口过滤与缺失字段容错。

    Args: monkeypatch。
    """

    async def _fake_pinned(_endpoint: str) -> list[httpx.URL]:
        """返回预设直连地址列表。

        Args: _endpoint。
        """
        return [httpx.URL("https://93.184.216.34/rows")]

    monkeypatch.setattr(
        "platform_server.apps.report.services.api_request._pinned_urls",
        _fake_pinned,
    )
    payload = (
        b'{"rows": ['
        b'{"date": "2026-10-15", "energy": "999", "ok": 1},'
        b'{"date": "2026-11-05", "energy": "1,234.5", "ok": 1},'
        b'{"date": "2026-11-06"}'
        b"]}"
    )
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(
            200,
            content=payload,
            headers={"Content-Type": "application/json"},
        )
    )
    conn = ReportApiConnection(
        code="demo", name="Demo", base_url="https://example.com"
    )
    src = ReportApiSource(
        code="flex",
        name="弹性接口",
        connection="demo",
        path="/rows",
        rows_pointer="/rows",
        time_pointer="/date",
        time_window_mode="filter",
        allow_missing_fields=True,
        columns=[
            ReportApiColumn(
                key="energy", name="电量", pointer="/energy", data_type="number"
            ),
            ReportApiColumn(
                key="flag", name="正常", pointer="/ok", data_type="boolean"
            ),
        ],
    )
    fetched = await ApiSourceReader([conn], transport=transport).fetch(
        [src], "2026-11", "month", "Asia/Shanghai"
    )
    rows = fetched["api:flex"].rows
    assert len(rows) == 2
    assert rows[0].values["energy"] == Decimal("1234.5")
    assert rows[0].values["flag"] is True
    assert rows[1].values["energy"] is None


def test_category_chart_uses_each_series_own_rows() -> None:
    """验证分类图表各系列独立基于自身数据行聚合。"""
    cols = [
        ColumnSpec(key="shop", name="车间", data_type="text", unit=None),
        ColumnSpec(key="val", name="数值", data_type="number", unit=None),
    ]
    ts = datetime(2026, 11, 1, tzinfo=UTC)
    s1 = SourceData(
        columns=cols,
        rows=[
            EffectiveRow(
                ts=ts,
                source="manual",
                values={"shop": "A车间", "val": Decimal("10")},
            ),
            EffectiveRow(
                ts=ts,
                source="manual",
                values={"shop": "B车间", "val": Decimal("20")},
            ),
        ],
        is_truncated=False,
    )
    s2 = SourceData(
        columns=cols,
        rows=[
            EffectiveRow(
                ts=ts,
                source="manual",
                values={"shop": "B车间", "val": Decimal("35")},
            ),
            EffectiveRow(
                ts=ts,
                source="manual",
                values={"shop": "C车间", "val": Decimal("50")},
            ),
        ],
        is_truncated=False,
    )
    ser1 = SeriesSpec(table="t1", key="val", name="本期")
    ser2 = SeriesSpec(table="t2", key="val", name="上期")
    spec = DataNodeSpec(
        kind="bar",
        x_axis="category",
        category_key="shop",
        agg="sum",
        series=[ser1, ser2],
    )
    frame = _category_frame(
        [
            LoadedSeries(spec=ser1, found=s1, column=cols[1]),
            LoadedSeries(spec=ser2, found=s2, column=cols[1]),
        ],
        spec,
    )
    assert frame.categories == ["A车间", "B车间", "C车间"]
    assert frame.series[0][1] == [Decimal("10"), Decimal("20"), None]
    assert frame.series[1][1] == [None, Decimal("35"), Decimal("50")]


def test_table_hide_time_column_and_computes_summary() -> None:
    """验证隐藏时间列时仍正确输出表格汇总行。"""
    cols = [
        ColumnSpec(key="shop", name="车间", data_type="text", unit=None),
        ColumnSpec(key="kwh", name="电量", data_type="number", unit="kWh"),
    ]
    ts = datetime(2026, 11, 1, tzinfo=UTC)
    data = SourceData(
        columns=cols,
        rows=[
            EffectiveRow(
                ts=ts,
                source="manual",
                values={"shop": "一车间", "kwh": Decimal("12.34")},
            ),
            EffectiveRow(
                ts=ts,
                source="manual",
                values={"shop": "二车间", "kwh": Decimal("20.00")},
            ),
        ],
        is_truncated=False,
    )
    spec = DataNodeSpec(
        table="energy",
        keys=["shop", "kwh"],
        is_time_shown=False,
        summary="sum",
        decimals=2,
    )
    out = build_table(data, spec, "Asia/Shanghai")
    assert out.columns == ["车间", "电量"]
    assert out.rows == [
        ["一车间", "12.34"],
        ["二车间", "20.00"],
        ["合计", "32.34"],
    ]


def test_table_layout_visual_weights_give_wider_share_to_long_cjk_column() -> (
    None
):
    """验证表格列宽按视觉宽度分配且长中文列占比更大。"""
    assert visual_width("电量") == 4.0
    assert visual_width("123.4") < visual_width("这是一个很长的中文备注说明列")
    weights = compute_column_weights(
        ["序号", "月度能耗 (kWh)", "详细异常说明与整改建议"],
        [
            ["1", "12345.67", "一号冷水机组回水温度持续偏高，建议排查阀门开度"],
            ["2", "18900.00", "二号冷却塔风机变频器报过流警告，已转备用机组"],
        ],
    )
    assert len(weights) == 3
    assert abs(sum(weights) - 1.0) < 1e-6
    assert weights[2] > weights[1] > weights[0]

    doc = Document()
    table = doc.add_table(rows=2, cols=10)
    for col in range(10):
        table.cell(0, col).text = f"列{col + 1}"
        table.cell(1, col).text = f"{col * 10}.5"
    format_table(table, doc)
    assert len(table.columns) == 10


def _sample_rich_doc(img_url: str) -> DocumentNode:
    """构造包含目录、分页、引用、代码、任务列表与图片的文档。

    Args: img_url。
    """
    return DocumentNode(
        type="doc",
        content=[
            DocumentNode(
                type="heading",
                attrs={"level": 1},
                content=[DocumentNode(type="text", text="能源运行月报")],
            ),
            DocumentNode(type="toc"),
            DocumentNode(type="pageBreak"),
            DocumentNode(
                type="heading",
                attrs={"level": 2},
                content=[DocumentNode(type="text", text="一、运行概览")],
            ),
            DocumentNode(
                type="blockquote",
                content=[
                    DocumentNode(
                        type="paragraph",
                        content=[
                            DocumentNode(type="text", text="重点结论引用")
                        ],
                    )
                ],
            ),
            DocumentNode(
                type="codeBlock",
                content=[DocumentNode(type="text", text="COP = 5.42")],
            ),
            DocumentNode(
                type="taskList",
                content=[
                    DocumentNode(
                        type="taskItem",
                        attrs={"checked": True},
                        content=[
                            DocumentNode(
                                type="paragraph",
                                content=[
                                    DocumentNode(type="text", text="已核对抄表")
                                ],
                            )
                        ],
                    )
                ],
            ),
            DocumentNode(type="horizontalRule"),
            DocumentNode(type="image", attrs={"src": img_url, "width": 300}),
        ],
    )


def test_docx_builder_restores_toc_page_break_image_and_rich_blocks() -> None:
    """验证 Word 导出还原富文本块与页眉页脚并支持导入回读。"""
    asset_key = "00000000-0000-4000-8000-000000000001.png"
    img_url = f"/api/v1/platform/report-assets/{asset_key}"
    doc_node = _sample_rich_doc(img_url)
    preview = PreviewOut(
        is_valid=True,
        period="2026-11",
        timezone="Asia/Shanghai",
        metrics=[],
        nodes={},
        warnings=[],
    )
    page = PageSettings(
        header="能源月报 · {{period}}",
        footer="第 {{page}} 页 / 共 {{total_pages}} 页",
        is_toc_enabled=False,
    )
    template = TemplateBody(
        name="能源月报模板",
        granularity="month",
        doc_json=doc_node,
        page_json=page,
    )
    result = build_docx(
        template,
        preview,
        images={asset_key: _sample_png()},
    )
    docx_bytes = result.payload
    loaded = Document(io.BytesIO(docx_bytes))
    all_text = "\n".join(p.text for p in loaded.paragraphs)
    assert "能源运行月报" in all_text
    assert "目录" in all_text
    assert "重点结论引用" in all_text
    assert "COP = 5.42" in all_text
    assert "☑ 已核对抄表" in all_text
    assert len(loaded.inline_shapes) == 1
    header_text = loaded.sections[0].header.paragraphs[0].text
    assert "2026-11" in header_text
    footer_xml = loaded.sections[0].footer.paragraphs[0]._p.xml
    assert "PAGE" in footer_xml
    assert "NUMPAGES" in footer_xml

    imported = import_docx(docx_bytes)
    node_types = [node.type for node in imported.doc_json.content]
    assert "pageBreak" in node_types
    assert "heading" in node_types
