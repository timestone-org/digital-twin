"""报告最新渲染只读预览、富文本扩展块、采集边界与表格/调度边界的单元测试。"""

from __future__ import annotations

import base64
import io
import json
import uuid
import zlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from decimal import Decimal
from typing import cast
from zoneinfo import ZoneInfo

import httpx
import pytest
from docx import Document
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStore
from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.collect.services.snapshot_source import PointReading
from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.errors import (
    ReportInvalid,
    ReportNotFound,
    ReportUnavailable,
)
from platform_server.apps.report.models.entities import (
    ReportRender,
    ReportTemplate,
)
from platform_server.apps.report.schemas.api_source import (
    ReportApiColumn,
    ReportApiConnection,
    ReportApiProbeIn,
    ReportApiSource,
)
from platform_server.apps.report.schemas.collect_source import (
    ReportCollectPoint,
    ReportCollectSource,
)
from platform_server.apps.report.schemas.document import (
    DocumentMark,
    DocumentNode,
    PageSettings,
)
from platform_server.apps.report.schemas.nodes import DataNodeSpec
from platform_server.apps.report.schemas.preview import PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services import render_service
from platform_server.apps.report.services.api_probe import (
    _json_preview,
    probe_api_source,
)
from platform_server.apps.report.services.api_request import (
    ApiRequest,
    ApiResponseMeta,
    fetch_single_with_meta,
)
from platform_server.apps.report.services.api_source import (
    _boolean,
    _column_value,
    _number,
    _parse_flexible_stamp,
)
from platform_server.apps.report.services.collect_source import (
    MAX_COLLECT_ROWS,
    CollectPorts,
    _coerce_value,
    fetch_collect_sources,
)
from platform_server.apps.report.services.docx_blocks import (
    add_image_paragraph,
    apply_extra_marks,
    inline_special_text,
    resolve_image_bytes,
)
from platform_server.apps.report.services.docx_builder import build_docx
from platform_server.apps.report.services.docx_tables import (
    extract_cell_styles,
    extract_column_ratios,
    header_row_count,
    table_placements,
)
from platform_server.apps.report.services.scheduler import ReportScheduler
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.table import build_table
from platform_server.apps.report.services.worker import WorkerOptions


class _MemoryStore:
    """提供用于测试的对象字节内存存储。"""

    def __init__(self, items: dict[str, bytes]) -> None:
        """初始化内存存储。Args: items。"""
        self._items = items

    async def get_bytes(self, key: str) -> bytes:
        """读取指定键对应的字节内容。Args: key。"""
        return self._items[key]


class _NoopSession:
    """提供仅记录提交次数的空会话替身。"""

    def __init__(self) -> None:
        """初始化空会话的提交计数器。"""
        self.commits = 0

    async def commit(self) -> None:
        """累计提交次数。"""
        self.commits += 1


def _png_bytes(width: int = 12, height: int = 8) -> bytes:
    """生成测试用 PNG 图片字节。Args: width, height。"""
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color=(30, 90, 160)).save(
        buffer, format="PNG"
    )
    return buffer.getvalue()


def _render_row(
    *,
    template_id: uuid.UUID,
    period: str,
    created_at: datetime,
    status: str = "succeeded",
    watermark: str | None = "内部阅览",
) -> ReportRender:
    """构造记录。Args: template_id, period, created_at, status, watermark。"""
    watermark_json = {"text": watermark} if watermark else None
    return ReportRender(
        id=uuid.uuid4(),
        template_id=template_id,
        kind="render",
        period=period,
        granularity="month",
        timezone="Asia/Shanghai",
        status=status,
        object_key="reports/demo.docx" if status == "succeeded" else None,
        warnings_json=[],
        snapshot_json={
            "name": "能耗月报",
            "page_json": {"watermark": watermark_json},
        },
        traceparent="",
        created_by="tester",
        created_at=created_at,
        finished_at=created_at,
    )


@pytest.mark.asyncio
async def test_latest_render_orders_by_period_and_handles_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证最新渲染按报告期或时间排序并处理缺失模板。Args: monkeypatch。"""
    template_id = uuid.uuid4()
    template = ReportTemplate(
        id=template_id,
        code="energy_monthly",
        name="能源月报",
        granularity="month",
        is_enabled=True,
        body_json={"doc_json": {"type": "doc", "content": []}},
    )
    older_period_newer_run = _render_row(
        template_id=template_id,
        period="2026-10",
        created_at=datetime(2026, 12, 2, tzinfo=UTC),
    )
    newer_period = _render_row(
        template_id=template_id,
        period="2026-11",
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
    )

    async def _get_by_code(
        _session: object, code: str
    ) -> ReportTemplate | None:
        """按编码返回预设模板。Args: _session, code。"""
        return template if code == "energy_monthly" else None

    async def _recent(
        _session: object, _tid: object, *, limit: int = 50
    ) -> list[ReportRender]:
        """返回预设成功渲染列表。Args: _session, _tid, limit。"""
        assert limit == 50
        return [older_period_newer_run, newer_period]

    monkeypatch.setattr(
        render_service.template_crud, "get_by_code", _get_by_code
    )
    monkeypatch.setattr(render_service.renders, "recent_succeeded", _recent)
    session = cast(AsyncSession, _NoopSession())

    by_period = await render_service.latest_render(
        session, template_code="energy_monthly", order_by="period"
    )
    assert by_period.render is not None
    assert by_period.render.period == "2026-11"
    assert by_period.watermark_text == "内部阅览"

    by_created = await render_service.latest_render(
        session, template_code="energy_monthly", order_by="created_at"
    )
    assert by_created.render is not None
    assert by_created.render.period == "2026-10"

    with pytest.raises(ReportNotFound):
        await render_service.latest_render(session, template_code="unknown")


@pytest.mark.asyncio
async def test_latest_render_empty_and_preview_file(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无成功渲染及预览文件读取与不可用边界。Args: monkeypatch。"""
    template_id = uuid.uuid4()
    row = _render_row(
        template_id=template_id,
        period="2026-11",
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
    )
    pending = _render_row(
        template_id=template_id,
        period="2026-11",
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
        status="pending",
    )

    async def _empty(
        _session: object, _tid: object, *, limit: int = 50
    ) -> list[ReportRender]:
        """返回空渲染列表。Args: _session, _tid, limit。"""
        assert limit == 50
        return []

    monkeypatch.setattr(render_service.renders, "recent_succeeded", _empty)
    session = _NoopSession()
    empty_out = await render_service.latest_render(cast(AsyncSession, session))
    assert empty_out.render is None

    async def _require(_session: object, rid: uuid.UUID) -> ReportRender:
        """按渲染编号返回预设记录。Args: _session, rid。"""
        return row if rid == row.id else pending

    monkeypatch.setattr(render_service, "require_render", _require)
    store = cast(ObjectStore, _MemoryStore({"reports/demo.docx": b"PK-docx"}))
    found = await render_service.preview_file(
        cast(AsyncSession, session), row.id, store
    )
    assert found.payload == b"PK-docx"
    assert session.commits == 1

    with pytest.raises(ReportUnavailable):
        await render_service.preview_file(
            cast(AsyncSession, session), pending.id, store
        )


def test_docx_blocks_data_uri_widths_marks_and_inline_specials() -> None:
    """验证图片解析、宽度对齐、附加样式与行内特殊节点文案。"""
    png = _png_bytes(16, 10)
    data_uri = "data:image/png;base64," + base64.b64encode(png).decode("ascii")
    assert resolve_image_bytes(data_uri, {}) == png
    assert resolve_image_bytes("data:image/png;base64,!!!invalid", {}) is None

    document = Document()
    paragraph = document.add_paragraph()
    left_img = DocumentNode(
        type="image", attrs={"src": data_uri, "width": "50%", "align": "left"}
    )
    assert add_image_paragraph(paragraph, left_img, {}, 5_000_000) is True
    right_img = DocumentNode(
        type="image",
        attrs={"src": data_uri, "width": "120px", "nodeAlign": "right"},
    )
    assert add_image_paragraph(paragraph, right_img, {}, 5_000_000) is True
    assert (
        add_image_paragraph(
            paragraph, DocumentNode(type="image", attrs={}), {}, 5_000_000
        )
        is False
    )

    run = paragraph.add_run("重点内容")
    apply_extra_marks(
        run, DocumentMark(type="highlight", attrs={"color": "#FEF08A"})
    )
    apply_extra_marks(run, DocumentMark(type="code"))
    apply_extra_marks(run, DocumentMark(type="link"))
    apply_extra_marks(
        run,
        DocumentMark(
            type="textStyle",
            attrs={"backgroundColor": "#E2E8F0", "letterSpacing": "2px"},
        ),
    )
    assert run.underline is True
    assert (
        inline_special_text(
            DocumentNode(type="datetime", attrs={"date": "2026-11-01"})
        )
        == "2026-11-01"
    )
    assert (
        inline_special_text(DocumentNode(type="tag", attrs={"text": "紧急"}))
        == "[紧急]"
    )
    assert (
        inline_special_text(
            DocumentNode(
                type="optionBox", attrs={"checked": True, "label": "已复核"}
            )
        )
        == "☑ 已复核"
    )


def test_docx_builder_callout_and_ordered_list() -> None:
    """验证提示块与指定起始编号的有序列表可导出到 Word。"""
    png = _png_bytes(8, 8)
    data_uri = "data:image/png;base64," + base64.b64encode(png).decode("ascii")
    doc = DocumentNode(
        type="doc",
        content=[
            DocumentNode(
                type="callout",
                content=[
                    DocumentNode(
                        type="paragraph",
                        content=[
                            DocumentNode(type="text", text="重要提示"),
                            DocumentNode(
                                type="inlineImage",
                                attrs={"src": data_uri, "width": 24},
                            ),
                        ],
                    )
                ],
            ),
            DocumentNode(
                type="orderedList",
                attrs={"start": 3},
                content=[
                    DocumentNode(
                        type="listItem",
                        content=[
                            DocumentNode(
                                type="paragraph",
                                content=[
                                    DocumentNode(type="text", text="第三项")
                                ],
                            )
                        ],
                    )
                ],
            ),
        ],
    )
    preview = PreviewOut(
        is_valid=True,
        period="2026-11",
        timezone="Asia/Shanghai",
        metrics=[],
        nodes={},
        warnings=[],
    )
    result = build_docx(
        TemplateBody(
            name="富文本",
            granularity="month",
            doc_json=doc,
            page_json=PageSettings(),
        ),
        preview,
    )
    loaded = Document(io.BytesIO(result.payload))
    joined = "\n".join(paragraph.text for paragraph in loaded.paragraphs)
    assert "重要提示" in joined
    assert "3. 第三项" in joined


def test_table_numeric_first_column_summary_without_time() -> None:
    """验证隐藏时间列且首列为数值时的合计展示格式。"""
    cols = [ColumnSpec(key="kwh", name="电量", data_type="number", unit="kWh")]
    ts = datetime(2026, 11, 1, tzinfo=UTC)
    table_out = build_table(
        SourceData(
            columns=cols,
            rows=[
                EffectiveRow(
                    ts=ts, source="manual", values={"kwh": Decimal("5")}
                ),
                EffectiveRow(
                    ts=ts, source="manual", values={"kwh": Decimal("7")}
                ),
            ],
            is_truncated=False,
        ),
        DataNodeSpec(
            table="energy",
            keys=["kwh"],
            is_time_shown=False,
            summary="sum",
            decimals=1,
        ),
        "Asia/Shanghai",
    )
    assert table_out.rows[-1] == ["合计：12.0"]


@pytest.mark.asyncio
async def test_collect_source_coercion_and_edge_errors() -> None:
    """验证采集值转换、缺失端口报错与行数截断边界。"""
    assert _coerce_value(True, "boolean") is True
    assert _coerce_value("true", "boolean") is True
    assert _coerce_value("false", "boolean") is False
    assert _coerce_value(float("nan"), "number") is None
    assert _coerce_value("abc", "text") == "abc"

    sid = uuid.uuid4()
    nk = f"{sid}:p1"
    specs = {
        nk: PointSpec(
            node_key=nk,
            source_id=sid,
            code="p1",
            name="功率",
            data_type="float",
            unit="kW",
            archive_enabled=True,
        )
    }
    source = ReportCollectSource(
        code="arc",
        name="归档",
        mode="archive",
        bucket="raw",
        points=[ReportCollectPoint(node_key=nk, key="p1", name="功率")],
    )
    with pytest.raises(ReportInvalid, match="只读连接"):
        await fetch_collect_sources(
            [source], specs, CollectPorts(), "2026-11", "month", "Asia/Shanghai"
        )

    class _HugeHistory:
        """返回超上限历史数据的假查询源。"""

        async def fetch_all(
            self, _sql: str, _params: object
        ) -> list[dict[str, object]]:
            """返回超上限的历史行。Args: _sql, _params。"""
            base = datetime(2026, 11, 1, tzinfo=UTC)
            return [
                {
                    "bucket_ts": base,
                    "source_id": sid,
                    "point_code": "p1",
                    "value_num": Decimal("1"),
                    "value_text": None,
                }
                for _ in range(MAX_COLLECT_ROWS + 1)
            ]

    class _FakeSnapshots:
        """返回空快照的假快照源。"""

        async def read(self, _keys: object) -> dict[str, PointReading]:
            """返回空快照映射。Args: _keys。"""
            return {}

        async def ping(self) -> bool:
            """返回快照源健康状态。"""
            return True

        async def close(self) -> None:
            """关闭假快照源。"""
            return None  # noqa: RET501

    class _FakeOnline:
        """返回预设在线集合的假状态源。"""

        async def online_ids(self, _ids: object) -> frozenset[uuid.UUID]:
            """返回预设在线源编号集合。Args: _ids。"""
            return frozenset({sid})

    fetched = await fetch_collect_sources(
        [source],
        specs,
        CollectPorts(
            snapshots=_FakeSnapshots(),
            history=_HugeHistory(),
            states=_FakeOnline(),
        ),
        "2026-11",
        "month",
        "Asia/Shanghai",
    )
    assert fetched["collect:arc"].is_truncated is True


@pytest.mark.asyncio
async def test_api_source_tolerant_types_and_scheduler_lease() -> None:
    """验证接口容错类型转换、时间解析与调度租约流程。"""
    assert _number("   ", is_tolerant=True) is None
    assert _boolean("yes", is_tolerant=True) is True
    assert _boolean("no", is_tolerant=True) is False
    assert _boolean(0, is_tolerant=True) is False
    with pytest.raises(ReportInvalid):
        _boolean("maybe", is_tolerant=True)
    text_col = ReportApiColumn(
        key="tag", name="标签", pointer="/tag", data_type="text"
    )
    assert _column_value({"tag": True}, text_col, is_tolerant=True) == "true"
    assert (
        _column_value({"tag": Decimal("12.5")}, text_col, is_tolerant=True)
        == "12.5"
    )
    zone = ZoneInfo("Asia/Shanghai")
    parsed = _parse_flexible_stamp("2026-11-05 08:30:00", zone)
    assert parsed.year == 2026
    assert _parse_flexible_stamp(1_762_300_800_000, zone).tzinfo is not None

    class _FakeLease:
        """提供记录调用次数的租约替身。"""

        def __init__(self) -> None:
            """初始化租约调用计数。"""
            self.acquired = 0
            self.renewed = 0
            self.released = 0

        async def acquire(self) -> bool:
            """模拟获取租约并计数。"""
            self.acquired += 1
            return True

        async def renew(self) -> bool:
            """模拟续期租约并计数。"""
            self.renewed += 1
            return True

        async def release(self) -> None:
            """模拟释放租约并计数。"""
            self.released += 1

    lease = _FakeLease()
    options = cast(
        WorkerOptions,
        type(
            "_Opts",
            (),
            {"database": object(), "stream": object()},
        )(),
    )
    scheduler = ReportScheduler(options, "Asia/Shanghai", True, lease=lease)
    assert await scheduler._ensure_leader() is True
    assert await scheduler._ensure_leader() is True
    await scheduler.release()
    assert lease.acquired == 1
    assert lease.renewed == 1
    assert lease.released == 1


@pytest.mark.asyncio
async def test_api_probe_custom_pointer_and_nested_object(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证接口探测自定义路径、嵌套对象推断与截断。Args: monkeypatch。"""
    payload = json.dumps(
        {
            "wrapper": {
                "list": [
                    {
                        "metrics": {"temp": 24.5, "flag": True},
                        "update_time": "2026-11-01T00:00:00Z",
                    }
                ]
            }
        }
    ).encode("utf-8")

    async def _fake_fetch(*_args: object, **_kwargs: object) -> ApiResponseMeta:
        """返回预设接口响应。Args: _args, _kwargs。"""
        return ApiResponseMeta(status_code=200, duration_ms=5, payload=payload)

    monkeypatch.setattr(
        "platform_server.apps.report.services.api_probe.fetch_single_with_meta",
        _fake_fetch,
    )
    conn = ReportApiConnection(
        code="mes", name="MES", base_url="https://mes.example.com"
    )
    out = await probe_api_source(
        ReportApiProbeIn(
            connection="mes",
            path="/nested",
            period="2026-11",
            granularity="month",
            rows_pointer="/wrapper/list",
        ),
        [conn],
        "Asia/Shanghai",
    )
    assert out.detected_rows_pointer == "/wrapper/list"
    assert out.suggested_time_pointer == "/update_time"
    assert any(col.pointer == "/metrics/temp" for col in out.suggested_columns)
    assert "(已截断)" in _json_preview({"text": "x" * 9000})


@pytest.mark.asyncio
async def test_latest_render_by_template_id_and_fallback_period(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证按模板 ID 查询最新渲染及异常报告期回退。Args: monkeypatch。"""
    template_id = uuid.uuid4()
    row = _render_row(
        template_id=template_id,
        period="bad-period",
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
        watermark=None,
    )
    template = ReportTemplate(
        id=template_id,
        code="tpl_id",
        name="按ID查询",
        granularity="month",
        is_enabled=True,
        body_json={},
    )

    async def _get(_session: object, tid: uuid.UUID) -> ReportTemplate | None:
        """按模板 ID 返回预设模板。Args: _session, tid。"""
        return template if tid == template_id else None

    async def _recent(
        _session: object, _tid: object, *, limit: int = 50
    ) -> list[ReportRender]:
        """返回预设渲染记录列表。Args: _session, _tid, limit。"""
        assert limit == 50
        return [row]

    monkeypatch.setattr(render_service.template_crud, "get", _get)
    monkeypatch.setattr(render_service.renders, "recent_succeeded", _recent)
    found = await render_service.latest_render(
        cast(AsyncSession, _NoopSession()), template_id=template_id
    )
    assert found.template_code == "tpl_id"
    assert found.watermark_text is None
    with pytest.raises(ReportNotFound):
        await render_service.latest_render(
            cast(AsyncSession, _NoopSession()), template_id=uuid.uuid4()
        )


def test_docx_tables_ratios_styles_and_header_count() -> None:
    """验证表格列宽比例、单元格样式与表头行数识别。"""
    rows = [
        DocumentNode(
            type="tableRow",
            content=[
                DocumentNode(
                    type="tableHeader",
                    attrs={
                        "colwidth": [120],
                        "background": "#1E293B",
                        "color": "#FFFFFF",
                        "align": "right-middle",
                    },
                ),
                DocumentNode(type="tableHeader", attrs={}),
            ],
        ),
        DocumentNode(
            type="tableRow",
            content=[
                DocumentNode(
                    type="tableCell", attrs={"backgroundColor": "rgb(10,20,30)"}
                ),
                DocumentNode(type="tableCell", attrs={"colwidth": [240]}),
            ],
        ),
    ]
    placements = table_placements(rows)
    ratios = extract_column_ratios(rows, placements, 2)
    assert ratios is not None
    assert ratios[1] > ratios[0]
    styles = extract_cell_styles(rows, placements)
    assert styles[(0, 0)].is_header is True
    assert styles[(0, 0)].align_h == "right"
    assert styles[(0, 0)].align_v == "center"
    assert styles[(1, 0)].background is not None
    assert header_row_count(rows) == 1
    mixed = [
        DocumentNode(
            type="tableRow",
            content=[
                DocumentNode(type="tableHeader"),
                DocumentNode(type="tableCell"),
            ],
        )
    ]
    assert header_row_count(mixed) == 1


class _RawStream(httpx.AsyncByteStream):
    """提供按分块吐出字节的异步响应流替身。"""

    def __init__(self, chunks: list[bytes]) -> None:
        """初始化分块字节列表。Args: chunks。"""
        self._chunks = chunks

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """异步逐块产出字节数据。"""
        for chunk in self._chunks:
            yield chunk


@pytest.mark.asyncio
async def test_api_request_fetch_single_with_meta_deflate_and_errors() -> None:
    """验证 deflate 响应解压及损坏或不支持编码时的错误契约。"""
    compressed = zlib.compress(b'{"items":[{"kwh":12}]}')

    def _handler(request: httpx.Request) -> httpx.Response:
        """按请求路径返回模拟响应。Args: request。"""
        if request.url.path == "/deflate":
            return httpx.Response(
                200,
                headers={"Content-Encoding": "deflate"},
                stream=_RawStream([compressed[:8], compressed[8:]]),
            )
        if request.url.path == "/corrupt":
            return httpx.Response(
                200,
                headers={"Content-Encoding": "deflate"},
                stream=_RawStream([b"not-valid-zlib"]),
            )
        if request.url.path == "/bad-enc":
            return httpx.Response(
                200,
                headers={"Content-Encoding": "br"},
                stream=_RawStream([b"{}"]),
            )
        return httpx.Response(502, content=b"bad gateway")

    transport = httpx.MockTransport(_handler)
    conn = ReportApiConnection(
        code="pub", name="Public", base_url="https://93.184.216.34"
    )
    src = ReportApiSource(
        code="s",
        name="源",
        connection="pub",
        path="/deflate",
        columns=[ReportApiColumn(key="kwh", name="电量", pointer="/kwh")],
    )
    meta = await fetch_single_with_meta(
        ApiRequest(
            source=src, connection=conn, path="/deflate", query={}, body=None
        ),
        transport=transport,
    )
    assert meta.status_code == 200
    assert b'"kwh":12' in meta.payload

    with pytest.raises(ReportInvalid, match="无法解压"):
        await fetch_single_with_meta(
            ApiRequest(
                source=src,
                connection=conn,
                path="/corrupt",
                query={},
                body=None,
            ),
            transport=transport,
        )
    with pytest.raises(ReportInvalid, match="未压缩"):
        await fetch_single_with_meta(
            ApiRequest(
                source=src,
                connection=conn,
                path="/bad-enc",
                query={},
                body=None,
            ),
            transport=transport,
        )
