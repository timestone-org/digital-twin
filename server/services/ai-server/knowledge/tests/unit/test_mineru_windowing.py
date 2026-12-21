"""验证 PDF 页数统计与 MinerU 分页窗口解析、页码对齐及超时预算契约。"""

import base64
import json
import zlib
from typing import Any

import httpx
import pytest

from knowledge_server.apps.knowledge.services.parsing import mineru
from knowledge_server.apps.knowledge.services.parsing.pdf_pages import (
    pdf_page_count,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    ExternalParseFailed,
    RawItem,
)


def _pdf_with_pages_dict(pages_body: bytes) -> bytes:
    """构造含单页树字典的最小 PDF 字节串。Args: pages_body。"""
    return b"%PDF-1.4\n1 0 obj\n<<" + pages_body + b">>\nendobj\n%%EOF\n"


def _pdf_with_objstm(decoded_body: bytes) -> bytes:
    """构造含压缩对象流的 PDF 1.5 字节串。Args: decoded_body。"""
    compressed = zlib.compress(decoded_body)
    return (
        b"%PDF-1.5\n"
        b"10 0 obj\n"
        b"<</Type /ObjStm /Filter /FlateDecode /N 1 /First 4 /Length "
        + str(len(compressed)).encode("ascii")
        + b">>\nstream\n"
        + compressed
        + b"\nendstream\nendobj\n%%EOF\n"
    )


def test_pdf_page_count_reads_uncompressed_pages_tree() -> None:
    """验证能从常规未压缩 PDF 页树字典读取总页数。"""
    sample = _pdf_with_pages_dict(b"/Type /Pages /Kids [2 0 R 3 0 R] /Count 91")
    assert pdf_page_count(sample) == 91


def test_pdf_page_count_handles_count_before_type_and_nested_dict() -> None:
    """验证页数在类型之前且包含嵌套字典时仍能正确读取最大页数。"""
    sample = (
        b"%PDF-1.4\n"
        b"1 0 obj\n<</Count 20 /Type /Pages /Kids [2 0 R]>>\nendobj\n"
        b"2 0 obj\n<</Resources <</Font <<>>>> /Type /Pages /Count 594>>\n"
        b"endobj\n"
        b"3 0 obj\n<</Type /Pages /Resources <</X <<>>>> /Count 12>>\nendobj\n"
        b"%%EOF\n"
    )
    assert pdf_page_count(sample) == 594


def test_pdf_page_count_skips_unclosed_zero_and_non_flate_streams() -> None:
    """验证未闭合页树、零页计数及非 FlateDecode 对象流均被安全跳过。"""
    sample = (
        b"%PDF-1.5\n"
        b"1 0 obj\n/Type /Pages /Count 9\nendobj\n"
        b"2 0 obj\n<</Type /Pages /Count 0>>\nendobj\n"
        b"3 0 obj\n<</Type /Pages /Kids []>>\nendobj\n"
        b"4 0 obj\n<</Type /Pages /Count 8\nendobj\n"
        b"5 0 obj\n<</Type /ObjStm /Filter /ASCIIHexDecode>>\n"
        b"stream\n4142\nendstream\nendobj\n"
        b"%%EOF\n"
    )
    assert pdf_page_count(sample) is None


def test_pdf_page_count_reads_compressed_object_stream() -> None:
    """验证能从 PDF 1.5 压缩对象流读取总页数。"""
    body = b"1 0 <</Type /Pages /Kids [2 0 R] /Count 550>>"
    assert pdf_page_count(_pdf_with_objstm(body)) == 550


def test_pdf_page_count_falls_back_to_leaf_page_objects() -> None:
    """验证缺少页树计数时回退统计叶子页对象数量。"""
    sample = (
        b"%PDF-1.4\n"
        b"1 0 obj\n<</Type /Page /Parent 9 0 R>>\nendobj\n"
        b"2 0 obj\n<</Type /Page /Parent 9 0 R>>\nendobj\n"
        b"3 0 obj\n<</Type /Page /Parent 9 0 R>>\nendobj\n"
        b"%%EOF\n"
    )
    assert pdf_page_count(sample) == 3


def test_pdf_page_count_ignores_non_pdf_corrupt_and_oversized_streams() -> None:
    """验证非 PDF、损坏流与超限解压流均安全返回空或跳过。"""
    assert pdf_page_count(b"plain text") is None
    corrupt = (
        b"%PDF-1.5\n"
        b"1 0 obj\n<</Type /ObjStm /Filter /FlateDecode>>\n"
        b"stream\nnot-zlib-bytes\nendstream\nendobj\n%%EOF\n"
    )
    assert pdf_page_count(corrupt) is None
    oversized = _pdf_with_objstm(
        b" " * (3 * 1024 * 1024) + b"<</Type /Pages /Count 77>>"
    )
    assert pdf_page_count(oversized) is None


async def test_mineru_windows_large_pdf_aligns_pages_headings_and_figures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证大 PDF 按窗口分段提交并正确合并页码、标题栈与图片引用。

    Args: monkeypatch。
    """
    image_one = base64.b64encode(b"img-one").decode("ascii")
    image_two = base64.b64encode(b"img-two").decode("ascii")
    submitted: list[tuple[str | None, str | None]] = []
    window_results: dict[str, dict[str, Any]] = {
        "task-1": {
            "results": {
                "doc": {
                    "content_list": json.dumps(
                        [
                            {
                                "type": "text",
                                "text": "第一章 概述",
                                "text_level": 1,
                                "page_idx": 0,
                            },
                            {
                                "type": "image",
                                "img_path": "images/shared.jpg",
                                "image_caption": ["图 1"],
                                "page_idx": 1,
                            },
                        ]
                    ),
                    "images": {
                        "shared.jpg": f"data:image/jpeg;base64,{image_one}"
                    },
                }
            }
        },
        "task-2": {"results": {"doc": {"content_list": "[]", "images": {}}}},
        "task-3": {
            "results": {
                "doc": {
                    "content_list": json.dumps(
                        [
                            {
                                "type": "text",
                                "text": "跨窗正文",
                                "page_idx": 0,
                            },
                            {
                                "type": "image",
                                "img_path": "images/shared.jpg",
                                "image_caption": ["图 2"],
                                "page_idx": 0,
                            },
                        ]
                    ),
                    "images": {
                        "shared.jpg": f"data:image/jpeg;base64,{image_two}"
                    },
                }
            }
        },
    }

    def handler(request: httpx.Request) -> httpx.Response:
        """按窗口序号返回模拟 MinerU 任务、状态与分片结果。Args: request。"""
        if request.method == "POST" and request.url.path == "/tasks":
            body = request.content.decode("utf-8", errors="ignore")
            start = _extract_form_value(body, "start_page_id")
            end = _extract_form_value(body, "end_page_id")
            submitted.append((start, end))
            return httpx.Response(
                202, json={"task_id": f"task-{len(submitted)}"}
            )
        if request.url.path.endswith("/result"):
            task_id = request.url.path.split("/")[2]
            return httpx.Response(200, json=window_results[task_id])
        return httpx.Response(200, json={"status": "completed"})

    monkeypatch.setattr(
        mineru.MineruBackend,
        "_client",
        lambda _self: httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(handler),
        ),
    )

    backend = mineru.MineruBackend(base_url="http://mineru.test", page_window=2)
    raw = RawItem(
        filename="manual.pdf",
        content=_pdf_with_pages_dict(b"/Type /Pages /Count 5"),
        media_type="application/pdf",
    )

    parsed = await backend.parse_remote(raw, timeout_s=30.0)

    assert submitted == [("0", "1"), ("2", "3"), ("4", "4")]
    assert parsed.title == "第一章 概述"
    paragraph = next(
        block for block in parsed.blocks if block.text == "跨窗正文"
    )
    assert paragraph.locator.page == 5
    assert paragraph.locator.path == ("第一章 概述",)
    figure_blocks = [block for block in parsed.blocks if block.kind == "figure"]
    assert len(figure_blocks) == 2
    assert figure_blocks[0].locator.page == 2
    assert figure_blocks[1].locator.page == 5
    assert figure_blocks[0].figure_ref != figure_blocks[1].figure_ref
    figure_by_ref = {figure.ref: figure for figure in parsed.figures}
    assert figure_by_ref[figure_blocks[0].figure_ref].content == b"img-one"
    assert figure_by_ref[figure_blocks[0].figure_ref].page == 2
    assert figure_by_ref[figure_blocks[1].figure_ref].content == b"img-two"
    assert figure_by_ref[figure_blocks[1].figure_ref].page == 5


async def test_mineru_window_preserves_already_absolute_page_indices(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证远端已返回绝对页索引时分段合并不会重复叠加偏移。

    Args: monkeypatch。
    """
    counter = [0]

    def handler(request: httpx.Request) -> httpx.Response:
        """返回带绝对页索引的模拟窗口结果。Args: request。"""
        if request.method == "POST":
            counter[0] += 1
            return httpx.Response(202, json={"task_id": f"abs-{counter[0]}"})
        if request.url.path.endswith("/result"):
            page_index = 0 if request.url.path.startswith("/tasks/abs-1") else 2
            return httpx.Response(
                200,
                json={
                    "results": {
                        "doc": {
                            "content_list": [
                                {
                                    "type": "text",
                                    "text": f"页-{page_index + 1}",
                                    "page_idx": page_index,
                                }
                            ]
                        }
                    }
                },
            )
        return httpx.Response(200, json={"status": "completed"})

    monkeypatch.setattr(
        mineru.MineruBackend,
        "_client",
        lambda _self: httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(handler),
        ),
    )

    backend = mineru.MineruBackend(base_url="http://mineru.test", page_window=2)
    raw = RawItem(
        filename="abs.pdf",
        content=_pdf_with_pages_dict(b"/Type /Pages /Count 3"),
        media_type="application/pdf",
    )

    parsed = await backend.parse_remote(raw, timeout_s=30.0)
    assert [(block.text, block.locator.page) for block in parsed.blocks] == [
        ("页-1", 1),
        ("页-3", 3),
    ]


async def test_mineru_stops_submitting_windows_after_max_blocks_and_cancelled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证块数达上限后停止后续分段且取消态立即判定失败。

    Args: monkeypatch。
    """
    monkeypatch.setattr(mineru, "_MAX_BLOCKS", 2)
    posts = [0]

    def full_handler(request: httpx.Request) -> httpx.Response:
        """首窗返回满额块数以验证不再提交次窗。Args: request。"""
        if request.method == "POST":
            posts[0] += 1
            return httpx.Response(202, json={"task_id": "cap-1"})
        if request.url.path.endswith("/result"):
            return httpx.Response(
                200,
                json={
                    "results": {
                        "doc": {
                            "content_list": [
                                {"type": "text", "text": "段一", "page_idx": 0},
                                {"type": "text", "text": "段二", "page_idx": 1},
                            ]
                        }
                    }
                },
            )
        return httpx.Response(200, json={"status": "completed"})

    monkeypatch.setattr(
        mineru.MineruBackend,
        "_client",
        lambda _self: httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(full_handler),
        ),
    )

    backend = mineru.MineruBackend(base_url="http://mineru.test", page_window=2)
    raw = RawItem(
        filename="huge.pdf",
        content=_pdf_with_pages_dict(b"/Type /Pages /Count 6"),
        media_type="application/pdf",
    )
    parsed = await backend.parse_remote(raw, timeout_s=30.0)
    assert posts[0] == 1
    assert parsed.is_truncated is True

    def cancelled_handler(request: httpx.Request) -> httpx.Response:
        """模拟任务轮询返回取消状态。Args: request。"""
        if request.method == "POST":
            return httpx.Response(202, json={"task_id": "cancel-1"})
        return httpx.Response(
            200, json={"status": "cancelled", "message": "上游已取消"}
        )

    monkeypatch.setattr(
        mineru.MineruBackend,
        "_client",
        lambda _self: httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(cancelled_handler),
        ),
    )
    with pytest.raises(ExternalParseFailed, match="上游已取消"):
        await backend.parse_remote(raw, timeout_s=30.0)


async def test_mineru_window_fails_when_all_windows_empty_or_deadline_passed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证所有分段为空或剩余预算耗尽时均报错。Args: monkeypatch。"""

    def empty_handler(request: httpx.Request) -> httpx.Response:
        """返回空版面列表的模拟窗口结果。Args: request。"""
        if request.method == "POST":
            return httpx.Response(202, json={"task_id": "empty-1"})
        if request.url.path.endswith("/result"):
            return httpx.Response(
                200, json={"results": {"doc": {"content_list": []}}}
            )
        return httpx.Response(200, json={"status": "completed"})

    monkeypatch.setattr(
        mineru.MineruBackend,
        "_client",
        lambda _self: httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(empty_handler),
        ),
    )

    backend = mineru.MineruBackend(base_url="http://mineru.test", page_window=2)
    raw = RawItem(
        filename="blank.pdf",
        content=_pdf_with_pages_dict(b"/Type /Pages /Count 4"),
        media_type="application/pdf",
    )
    with pytest.raises(ExternalParseFailed, match="空白页"):
        await backend.parse_remote(raw, timeout_s=30.0)

    with pytest.raises(ExternalParseFailed, match="没在限时内解完"):
        await backend.parse_remote(raw, timeout_s=-1.0)


def _extract_form_value(multipart_body: str, field_name: str) -> str | None:
    """从 multipart 请求体提取指定文本字段的值。

    Args: multipart_body, field_name。
    """
    marker = f'name="{field_name}"\r\n\r\n'
    start = multipart_body.find(marker)
    if start < 0:
        return None
    tail = multipart_body[start + len(marker) :]
    return tail.split("\r\n", 1)[0]
