"""平台服务安全边界测试：路径前缀、修正权限、ZIP 炸弹与节点标识。"""

import io
import struct
import tracemalloc
import uuid
import zipfile
import zlib
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from pydantic import SecretStr, ValidationError

from lib.errors import PermissionDenied
from platform_server.apps.dataset.formula import build_plan
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import RecordCreateIn, RecordUpdateIn
from platform_server.apps.dataset.services import record_write
from platform_server.apps.dataset.services.buckets import collected_row_id
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.dataset.services.record_values import Actor
from platform_server.apps.modeling.api.modeling_runs import _as_download
from platform_server.apps.modeling.schemas.graph import GraphNode
from platform_server.apps.modeling.services import artifact_store, frame_export
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.api_source import (
    ReportApiColumn,
    ReportApiConnection,
    ReportApiSource,
)
from platform_server.apps.report.schemas.api_variable import (
    parse_date_variable,
)
from platform_server.apps.report.services.aggregation import (
    aggregate,
    decimal_value,
    format_value,
)
from platform_server.apps.report.services.api_request import (
    ApiRequest,
    fetch_requests,
)
from platform_server.apps.report.services.docx_import import (
    WordImportInvalid,
    validate_archive,
)


def test_date_layout_requires_date_token() -> None:
    """无日期占位符的布局（如 `day:..`）不得通过变量解析。"""
    assert parse_date_variable("day:..") is None
    assert parse_date_variable("day:.") is None
    assert parse_date_variable("day:YYYY-MM-DD") is not None
    assert parse_date_variable("month-1:YYYY-MM") is not None


async def test_api_request_rejects_path_prefix_escape() -> None:
    """展开后路径跳出 base_url 前缀时必须在发包前拒绝。"""
    conn = ReportApiConnection(
        code="bdm",
        name="BDM",
        base_url="https://93.184.216.34/api/v1/reports",
        headers={"Authorization": SecretStr("Bearer secret-token")},
    )
    src = ReportApiSource(
        code="leak",
        name="Leak",
        connection="bdm",
        path="/daily",
        columns=[
            ReportApiColumn(key="v", name="V", pointer="/v", data_type="text")
        ],
    )
    wanted = ApiRequest(
        source=src,
        connection=conn,
        path="/../../admin/secrets",
        query={},
        body=None,
    )
    called: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录被调用的请求地址并返回模拟响应。

        Args: request。
        """
        called.append(str(request.url))
        return httpx.Response(200, json={"v": "leaked"})

    with pytest.raises(ReportInvalid, match="路径"):
        await fetch_requests([wanted], httpx.MockTransport(handler))
    assert called == []


async def test_record_write_requires_dataset_override_for_point_cols(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """缺少修正权限时拒绝改写点位修正值。Args: monkeypatch。"""
    tid = uuid.uuid4()
    ts = datetime(2026, 8, 23, 10, 0, tzinfo=UTC)
    rid = collected_row_id(tid, ts)
    table = DatasetTable(
        id=tid,
        code="t1",
        name="T1",
        collect_mode="aggregate",
        collect_interval_ms=3_600_000,
    )
    col = DatasetColumn(
        id=uuid.uuid4(),
        table_id=tid,
        key="温度",
        name="温度",
        data_type="number",
        source="point",
        agg="avg",
        node_key="s:t",
        order_index=0,
        is_required=False,
    )
    rec = DatasetRecord(
        table_id=tid,
        ts=ts,
        row_id=rid,
        values_json={"温度": 20.0},
        overrides_json=None,
        computed_json={},
        source="collect",
        created_at=ts,
        updated_at=ts,
    )
    scope = ComputeScope(
        plan=build_plan([], known_keys={"温度"}),
        table_ids={},
        timezone=UTC,
    )
    writer = record_write.RecordWriter(
        dirty=MagicMock(),
        timezone=UTC,
        actor=Actor(user_id=str(uuid.uuid4()), name="operator"),
        sessions=MagicMock(),
        has_override_permission=False,
    )
    monkeypatch.setattr(
        record_write.RecordWriter,
        "prepare",
        AsyncMock(return_value=(table, [col], scope)),
    )
    monkeypatch.setattr(
        record_write, "require_record", AsyncMock(return_value=rec)
    )
    session = AsyncMock()
    locator = record_write.RecordLocator(table_id=tid, row_id=rid, ts=ts)

    with pytest.raises(PermissionDenied):
        await record_write.update_record(
            session,
            writer,
            locator=locator,
            payload=RecordUpdateIn(values={"温度": 99.5}),
        )
    with pytest.raises(PermissionDenied):
        await record_write.create_record(
            session,
            writer,
            table_id=tid,
            payload=RecordCreateIn(ts=ts, values={"温度": 88.0}),
        )
    assert rec.overrides_json is None


def test_docx_import_rejects_spoofed_file_size_and_lzma() -> None:
    """伪造 file_size 的 DEFLATE 炸弹与 LZMA 条目必须低内存拒收。"""
    buf = io.BytesIO()
    big_ct = b"<Types>" + b" " * (20 * 1024 * 1024) + b"</Types>"
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", big_ct)
        zf.writestr("word/document.xml", b"<w:document/>")
    raw = bytearray(buf.getvalue())
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        info = zf.getinfo("[Content_Types].xml")
        lfh_pos = info.header_offset
        cd_pos = raw.index(b"PK\x01\x02")
        fake_crc = zlib.crc32(big_ct[:100]) & 0xFFFFFFFF
        struct.pack_into("<I", raw, lfh_pos + 14, fake_crc)
        struct.pack_into("<I", raw, lfh_pos + 22, 100)
        struct.pack_into("<I", raw, cd_pos + 16, fake_crc)
        struct.pack_into("<I", raw, cd_pos + 24, 100)

    tracemalloc.start()
    try:
        with pytest.raises(WordImportInvalid):
            validate_archive(bytes(raw))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 8 * 1024 * 1024

    lzma_buf = io.BytesIO()
    with zipfile.ZipFile(lzma_buf, "w", compression=zipfile.ZIP_LZMA) as zf:
        zf.writestr("word/document.xml", b"<w:document/>")
    with pytest.raises(WordImportInvalid, match="压缩格式"):
        validate_archive(lzma_buf.getvalue())


def test_decimal_exponent_is_bounded() -> None:
    """超大指数科学计数法不得展开 OOM 或触发未捕获 Overflow。"""
    assert decimal_value("1e999999999") is None
    assert decimal_value("1e-999999999") is None
    assert decimal_value("12345.6789") is not None
    assert aggregate(["1e999999999"], "min") is None
    assert aggregate(["1e999999999", "1e999999999"], "avg") is None
    assert format_value("1e999999999", "number", 2) == "1e999999999"


@pytest.mark.parametrize(
    "bad_id",
    [
        "../../models/00000000-0000-0000-0000-000000000001/model",
        'a"; filename="evil.exe',
        "a\r\nX-Injected: 1",
        "中文节点",
        "..\\..\\evil",
    ],
)
def test_graph_node_id_and_keys_reject_injection(bad_id: str) -> None:
    """非法节点标识在模型、对象键与下载头均被拦阻。Args: bad_id。"""
    with pytest.raises(ValidationError):
        GraphNode(id=bad_id, operator="ledger_source")
    with pytest.raises(ValueError, match="标识"):
        artifact_store.run_key("run-1", bad_id)
    with pytest.raises(ValueError, match="标识"):
        frame_export.frame_key("run-1", bad_id, "frame")


def test_download_header_sanitizes_unsafe_filename(
    tmp_path: Path,
) -> None:
    """下载响应头清理非法字符以防注入。Args: tmp_path。"""
    csv_path = tmp_path / "frame.csv"
    csv_path.write_text("a\n1\n", encoding="utf-8")
    stream = frame_export.DownloadStream(
        filename='中文"; \r\nX:1.frame.csv',
        directory=tmp_path,
        path=csv_path,
    )
    response = _as_download(stream)
    header = response.headers["content-disposition"]
    assert "\r" not in header
    assert "\n" not in header
    assert header.isascii()
    assert header.startswith('attachment; filename="')
