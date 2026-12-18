"""知识库服务安全边界单测：SVG 存储型 XSS、OOXML 炸弹与进程池自愈。"""

import base64
import io
import os
import signal
import struct
import tempfile
import tracemalloc
import uuid
import zipfile
import zlib
from pathlib import Path
from typing import cast

import pytest

from knowledge_server.apps.knowledge.api.documents import _figure_response
from knowledge_server.apps.knowledge.services import (
    docx_preview,
    ingest_pipeline,
)
from knowledge_server.apps.knowledge.services.document_service import (
    FigureBytes,
)
from knowledge_server.apps.knowledge.services.embedding import NullEmbedder
from knowledge_server.apps.knowledge.services.indexing import build_indexes
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    IngestFailed,
    _parsed_locally,
)
from knowledge_server.apps.knowledge.services.parse_pool import RecyclingPool
from knowledge_server.apps.knowledge.services.parsing import (
    RawItem,
    UnsupportedRawItem,
)
from knowledge_server.apps.knowledge.services.parsing.mineru import _decoded
from knowledge_server.apps.knowledge.services.parsing.office import (
    PptxParser,
    XlsxParser,
)
from knowledge_server.apps.knowledge.services.parsing.word import DocxParser
from lib.objectstore import ObjectStore


def _docx_with_svg() -> bytes:
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>x=1</script></svg>'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/'
            'content-types">'
            '<Default Extension="rels" ContentType="application/vnd.'
            'openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Default Extension="svg" ContentType="image/svg+xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/'
            "vnd.openxmlformats-officedocument.wordprocessingml."
            'document.main+xml"/></Types>',
        )
        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/'
            '2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/'
            'officeDocument/2006/relationships/officeDocument" '
            'Target="word/document.xml"/></Relationships>',
        )
        zf.writestr(
            "word/_rels/document.xml.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/'
            '2006/relationships">'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/'
            'officeDocument/2006/relationships/image" '
            'Target="media/xss.svg"/></Relationships>',
        )
        zf.writestr(
            "word/document.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/'
            'wordprocessingml/2006/main" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/'
            'relationships">'
            "<w:body><w:p><w:r><w:t>Diagram</w:t></w:r>"
            '<w:r><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r>'
            "</w:p></w:body></w:document>",
        )
        zf.writestr("word/media/xss.svg", svg)
    return buf.getvalue()


def test_svg_figures_are_blocked_on_ingest_and_sandboxed_on_response() -> None:
    """嵌入式 SVG 图与非位图 data URI 必须被拒收，下载响应附带安全头与兜底。"""
    parsed = DocxParser().parse(
        RawItem(
            filename="manual.docx",
            media_type=(
                "application/vnd.openxmlformats-officedocument"
                ".wordprocessingml.document"
            ),
            content=_docx_with_svg(),
        )
    )
    assert parsed.figures == ()

    svg_b64 = base64.b64encode(b"<svg><script/></svg>").decode("ascii")
    assert _decoded(f"data:image/svg+xml;base64,{svg_b64}") == (b"", "")
    assert _decoded(f"data:text/html;base64,{svg_b64}") == (b"", "")
    png_b64 = base64.b64encode(b"\x89PNG\r\n\x1a\n").decode("ascii")
    decoded_bytes, decoded_media = _decoded(f"data:image/png;base64,{png_b64}")
    assert decoded_bytes == b"\x89PNG\r\n\x1a\n"
    assert decoded_media == "image/png"

    # 历史库中已存的非白名单类型按附件八位流降级，且一律带 CSP sandbox + nosniff
    legacy_resp = _figure_response(
        FigureBytes(
            content=b"<svg><script>alert(1)</script></svg>",
            media_type="image/svg+xml",
            etag="abc",
        )
    )
    assert legacy_resp.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in legacy_resp.headers["content-security-policy"]
    assert legacy_resp.media_type == "application/octet-stream"
    assert legacy_resp.headers["content-disposition"] == "attachment"

    raster_resp = _figure_response(
        FigureBytes(content=b"\x89PNG", media_type="image/png", etag="def")
    )
    assert raster_resp.media_type == "image/png"
    assert raster_resp.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in raster_resp.headers["content-security-policy"]


def _spoofed_zip(name: str, payload: bytes, comp: int) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=comp) as zf:
        zf.writestr(name, payload)
    raw = bytearray(buf.getvalue())
    lfh = raw.index(b"PK\x03\x04")
    cd = raw.index(b"PK\x01\x02")
    fake_crc = zlib.crc32(payload[:10]) & 0xFFFFFFFF
    struct.pack_into("<I", raw, lfh + 14, fake_crc)
    struct.pack_into("<I", raw, lfh + 22, 10)
    struct.pack_into("<I", raw, cd + 16, fake_crc)
    struct.pack_into("<I", raw, cd + 24, 10)
    return bytes(raw)


async def test_docx_preview_rejects_zip_bombs_and_handles_corrupt_zlib() -> (
    None
):
    """DOCX 预览清洗必须低内存拦截炸弹，且损坏 deflate 不阻断摄取。"""
    big = b"A" * (20 * 1024 * 1024)
    for bad_zip in (
        _spoofed_zip("_rels/.rels", big, zipfile.ZIP_DEFLATED),
        _spoofed_zip("word/media/bomb.bin", big, zipfile.ZIP_LZMA),
    ):
        tracemalloc.start()
        try:
            with (
                tempfile.TemporaryDirectory() as td,
                pytest.raises(docx_preview.PreviewRenderFailed),
            ):
                docx_preview._write_sanitized_docx(
                    bad_zip, Path(td) / "out.docx"
                )
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert peak < 8 * 1024 * 1024

    # 损坏的 deflate 流不得把 zlib.error 抛穿 generate_preview（ADR-0054）
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("word/media/corrupt.bin", b"Hello world " * 200)
    corrupt = bytearray(buf.getvalue())
    lfh = corrupt.index(b"PK\x03\x04")
    name_len = struct.unpack_from("<H", corrupt, lfh + 26)[0]
    extra_len = struct.unpack_from("<H", corrupt, lfh + 28)[0]
    corrupt[lfh + 30 + name_len + extra_len] = 0b00000110
    previewer = docx_preview.LibreOfficeDocxPreviewer(
        executable="soffice", timeout_s=5.0
    )
    ok = await docx_preview.generate_preview(
        previewer,
        cast("ObjectStore", object()),
        (uuid.uuid4(), uuid.uuid4()),
        RawItem(
            filename="corrupt.docx",
            media_type="application/vnd.openxmlformats-officedocument"
            ".wordprocessingml.document",
            content=bytes(corrupt),
        ),
    )
    assert ok is False


def test_ooxml_parsers_reject_lzma_and_spoofed_zip_bombs() -> None:
    """DocxParser/XlsxParser/PptxParser 必须在解压前拒绝非法压缩与伪造炸弹。"""
    lzma_zip = _spoofed_zip(
        "word/document.xml", b"A" * (5 * 1024 * 1024), zipfile.ZIP_LZMA
    )
    for parser, filename in (
        (DocxParser(), "a.docx"),
        (XlsxParser(), "a.xlsx"),
        (PptxParser(), "a.pptx"),
    ):
        with pytest.raises(UnsupportedRawItem):
            parser.parse(
                RawItem(
                    filename=filename,
                    media_type="application/octet-stream",
                    content=lzma_zip,
                )
            )


def _kill_self(_raw: RawItem) -> object:
    os.kill(os.getpid(), signal.SIGKILL)
    return None


async def test_broken_process_pool_recovers_for_subsequent_documents(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """解析子进程意外崩溃后必须自动换新进程池，后续正常文档不受影响。"""
    pool = RecyclingPool()
    deps = IngestDeps(
        sources=(),
        embedder=NullEmbedder(),
        indexes=build_indexes(4),
        pool=pool,
        store=None,
        parse_timeout_s=15.0,
    )
    healthy = RawItem(
        filename="manual.md",
        media_type="text/markdown",
        content="# 标题\n正常正文".encode(),
    )
    try:
        orig_parse = ingest_pipeline.parse_local
        monkeypatch.setattr(ingest_pipeline, "parse_local", _kill_self)
        with pytest.raises(IngestFailed):
            await _parsed_locally(deps, healthy)

        monkeypatch.setattr(ingest_pipeline, "parse_local", orig_parse)
        parsed = await _parsed_locally(deps, healthy)
        assert parsed.blocks
    finally:
        pool.close()
