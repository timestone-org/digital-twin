"""验证外部解析失败边界、嵌入空间状态判定、语音断连与对话预算契约。"""

import asyncio
import base64
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from fastapi import WebSocket, WebSocketDisconnect
from pydantic import SecretStr

from knowledge_server.apps.chat.services import budget
from knowledge_server.apps.knowledge.models import KnowledgeBase
from knowledge_server.apps.knowledge.models.knowledge_base import (
    EMBEDDING_MODEL_MAX_LENGTH,
)
from knowledge_server.apps.knowledge.services.embedding import space
from knowledge_server.apps.knowledge.services.embedding.ports import (
    EmbeddingSpace,
)
from knowledge_server.apps.knowledge.services.parsing import mineru
from knowledge_server.apps.knowledge.services.parsing.ports import (
    ExternalParseFailed,
    RawItem,
)
from knowledge_server.apps.speech.api.adapter import DISCONNECT, StarletteSocket
from knowledge_server.apps.speech.services.bridge import BrowserGone


def test_mineru_parsers_cover_equation_bad_uri_bbox_and_empty_results() -> None:
    """验证外部解析结果提取覆盖公式、非法资源、边界框与空结果。"""
    good_png = base64.b64encode(b"png-bytes").decode("ascii")
    payload: dict[str, Any] = {
        "results": {
            "doc": {
                "content_list": [
                    {"type": "equation", "text": "E=mc^2", "page_idx": 0},
                    {
                        "type": "image",
                        "img_path": "",
                        "image_caption": "not-a-list",
                        "bbox": "not-a-list",
                    },
                    {
                        "type": "chart",
                        "img_path": "images/c1.png",
                        "chart_caption": ["趋势图"],
                        "bbox": [1, 2, 3],
                    },
                ],
                "images": {
                    "bad-scheme.png": "http://not-data",
                    "bad-b64.png": "data:image/png;base64,!!!invalid!!!",
                    "c1.png": f"data:image/png;base64,{good_png}",
                },
            }
        }
    }
    doc = mineru.document_of("sample.pdf", payload)
    assert any(b.text == "E=mc^2" for b in doc.blocks)
    assert len(doc.figures) == 1
    assert doc.figures[0].ref == "c1.png"
    assert doc.figures[0].bbox is None
    assert mineru._first_result({"results": {}}) == {}
    with pytest.raises(ExternalParseFailed, match="解不开"):
        mineru.document_of(
            "bad.pdf", {"results": {"doc": {"content_list": "{not-json"}}}
        )


def test_mineru_body_of_extracts_error_message_or_status_code() -> None:
    """验证异常响应优先提取错误文案并兼容回退至状态码。"""
    assert mineru._reason({"error": "  bad pdf  "}) == "bad pdf"
    assert mineru._reason({"message": "queued failed"}) == "queued failed"
    assert mineru._reason({"error": "  "}) == ""

    bad_json = httpx.Response(502, content=b"<html>gateway</html>")
    with pytest.raises(ExternalParseFailed, match="HTTP 502"):
        mineru._body_of(bad_json)

    err_json = httpx.Response(409, json={"error": "文档已加密"})
    with pytest.raises(ExternalParseFailed, match="文档已加密"):
        mineru._body_of(err_json)


async def test_mineru_remote_handles_http_error_missing_id_fail_and_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证远端解析对连接失败、缺任务号与任务失败的报错契约。

    Args: monkeypatch。
    """
    raw = RawItem(
        filename="a.pdf", content=b"%PDF-1.4", media_type="application/pdf"
    )
    backend = mineru.MineruBackend(
        base_url="http://mineru.test", api_key=SecretStr("k")
    )

    def make_client(handler: Any) -> httpx.AsyncClient:
        """创建挂载模拟传输层的异步客户端。Args: handler。"""
        return httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(handler),
        )

    def connect_fail(_request: httpx.Request) -> httpx.Response:
        """模拟连接失败异常。Args: _request。"""
        raise httpx.ConnectError("down")

    monkeypatch.setattr(
        mineru.MineruBackend, "_client", lambda _s: make_client(connect_fail)
    )
    with pytest.raises(ExternalParseFailed, match="连不上"):
        await backend.parse_remote(raw, timeout_s=1.0)

    def missing_id(_request: httpx.Request) -> httpx.Response:
        """返回缺少任务号的成功响应。Args: _request。"""
        return httpx.Response(200, json={})

    monkeypatch.setattr(
        mineru.MineruBackend, "_client", lambda _s: make_client(missing_id)
    )
    with pytest.raises(ExternalParseFailed, match="没有回任务号"):
        await backend.parse_remote(raw, timeout_s=1.0)

    def failed_task(request: httpx.Request) -> httpx.Response:
        """模拟提交成功但轮询返回任务失败。Args: request。"""
        if request.method == "POST":
            return httpx.Response(200, json={"task_id": "t-1"})
        return httpx.Response(200, json={"status": "failed", "error": "崩溃"})

    monkeypatch.setattr(
        mineru.MineruBackend, "_client", lambda _s: make_client(failed_task)
    )
    with pytest.raises(ExternalParseFailed, match="崩溃"):
        await backend.parse_remote(raw, timeout_s=1.0)


async def test_mineru_settled_polls_and_times_out_when_stuck(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证远端任务持续运行超限时报错。Args: monkeypatch。"""
    clock = [0.0]
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        """推进模拟时钟并记录等待时长。Args: seconds。"""
        sleeps.append(seconds)
        clock[0] += seconds

    monkeypatch.setattr(mineru.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    def pending(_request: httpx.Request) -> httpx.Response:
        """返回运行中的任务状态。Args: _request。"""
        return httpx.Response(200, json={"status": "running"})

    backend = mineru.MineruBackend(base_url="http://mineru.test")
    async with httpx.AsyncClient(
        base_url="http://mineru.test",
        transport=httpx.MockTransport(pending),
    ) as client:
        with pytest.raises(ExternalParseFailed, match="没在限时内解完"):
            await backend._settled(client, "t-2", deadline_s=1.0)
    assert len(sleeps) == 1


def test_embedding_space_status_resolver_and_model_label_truncation() -> None:
    """验证嵌入空间状态判定与过长模型标签摘要化。"""
    target = EmbeddingSpace(identity="space-a", model="emb-v1", dimensions=1024)
    other = EmbeddingSpace(identity="space-b", model="emb-v2", dimensions=1024)

    class _ResolverEmbedder:
        """可按需返回指定空间客户端的测试嵌入器。"""

        id = "fake"
        dimensions = 1024
        model = "emb-v1"
        max_input_tokens = 512
        can_embed = True

        def __init__(
            self, active: EmbeddingSpace | None, is_pinned: bool = False
        ) -> None:
            """初始化当前空间与锁定标志。Args: active, is_pinned。"""
            self.space = active
            self._is_pinned = is_pinned

        async def embed(self, _texts: list[str]) -> list[list[float]]:
            """返回空向量列表。Args: _texts。"""
            return []

        async def embed_batch(self, _texts: list[str]) -> object:
            """返回空批量结果。Args: _texts。"""
            return None

        def for_space(self, identity: str) -> object | None:
            """按空间标识返回可用嵌入器。Args: identity。"""
            return self if self._is_pinned and identity == "space-a" else None

    base = cast(
        "KnowledgeBase",
        SimpleNamespace(embedding_space_id="space-a", embedding_model="emb-v1"),
    )
    assert space.status(base, cast("Any", _ResolverEmbedder(target))) == "ready"
    assert (
        space.status(
            base, cast("Any", _ResolverEmbedder(other, is_pinned=True))
        )
        == "ready"
    )
    assert (
        space.status(
            base, cast("Any", _ResolverEmbedder(other, is_pinned=False))
        )
        == "space_mismatch"
    )
    assert (
        space.status(base, cast("Any", _ResolverEmbedder(None)))
        == "model_unavailable"
    )
    long_name = "m" * (EMBEDDING_MODEL_MAX_LENGTH + 5)
    assert space.model_label(long_name).startswith("sha256:")
    assert space.model_label("short") == "short"


async def test_starlette_socket_maps_errors_to_browser_gone() -> None:
    """验证语音连接异常与断连消息均映射为客户端离线错误。"""

    class _BrokenWs:
        """模拟断连与抛错的测试连接。"""

        def __init__(self, mode: str) -> None:
            """设置连接失败模式。Args: mode。"""
            self.mode = mode

        async def receive(self) -> dict[str, object]:
            """按模式抛出异常或返回断连事件。"""
            if self.mode == "runtime":
                raise RuntimeError("closed")
            return {"type": DISCONNECT}

        async def send_json(self, _msg: dict[str, object]) -> None:
            """模拟发送时连接断开。Args: _msg。"""
            raise WebSocketDisconnect(code=1001)

        async def close(self, code: int = 1000) -> None:
            """模拟重复关闭异常。Args: code。"""
            raise RuntimeError(f"already closed {code}")

    with pytest.raises(BrowserGone):
        await StarletteSocket(cast("WebSocket", _BrokenWs("runtime"))).receive()
    with pytest.raises(BrowserGone):
        await StarletteSocket(cast("WebSocket", _BrokenWs("disc"))).receive()
    with pytest.raises(BrowserGone):
        await StarletteSocket(cast("WebSocket", _BrokenWs("disc"))).send_json(
            {"type": "delta"}
        )
    with pytest.raises(BrowserGone):
        await StarletteSocket(cast("WebSocket", _BrokenWs("disc"))).close(1000)


def test_chat_budget_history_and_context_char_bounds() -> None:
    """验证历史消息与上下文字符预算的边界约束。"""
    assert budget.history_chars(0, 1000) == 0
    assert budget.history_chars(4000, 5000) == budget.MIN_HISTORY_CHARS
    assert budget.history_chars(20000, 1000) > budget.MIN_HISTORY_CHARS
    assert budget.context_chars(0) == 0
    assert budget.context_chars(6656) > budget.MIN_RESULT_CHARS
