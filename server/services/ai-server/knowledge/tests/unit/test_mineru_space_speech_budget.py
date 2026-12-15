"""MinerU 失败与轮询边界、嵌入空间状态判定、语音适配器断连与预算折算。"""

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
    raw = RawItem(
        filename="a.pdf", content=b"%PDF-1.4", media_type="application/pdf"
    )
    backend = mineru.MineruBackend(
        base_url="http://mineru.test", api_key=SecretStr("k")
    )

    def make_client(handler: Any) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url="http://mineru.test",
            transport=httpx.MockTransport(handler),
        )

    def connect_fail(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    monkeypatch.setattr(
        mineru.MineruBackend, "_client", lambda _s: make_client(connect_fail)
    )
    with pytest.raises(ExternalParseFailed, match="连不上"):
        await backend.parse_remote(raw, timeout_s=1.0)

    def missing_id(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={})

    monkeypatch.setattr(
        mineru.MineruBackend, "_client", lambda _s: make_client(missing_id)
    )
    with pytest.raises(ExternalParseFailed, match="没有回任务号"):
        await backend.parse_remote(raw, timeout_s=1.0)

    def failed_task(request: httpx.Request) -> httpx.Response:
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
    clock = [0.0]
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        clock[0] += seconds

    monkeypatch.setattr(mineru.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    def pending(_request: httpx.Request) -> httpx.Response:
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
    target = EmbeddingSpace(identity="space-a", model="emb-v1", dimensions=1024)
    other = EmbeddingSpace(identity="space-b", model="emb-v2", dimensions=1024)

    class _ResolverEmbedder:
        id = "fake"
        dimensions = 1024
        model = "emb-v1"
        max_input_tokens = 512
        can_embed = True

        def __init__(
            self, active: EmbeddingSpace | None, is_pinned: bool = False
        ) -> None:
            self.space = active
            self._is_pinned = is_pinned

        async def embed(self, _texts: list[str]) -> list[list[float]]:
            return []

        async def embed_batch(self, _texts: list[str]) -> object:
            return None

        def for_space(self, identity: str) -> object | None:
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
    class _BrokenWs:
        def __init__(self, mode: str) -> None:
            self.mode = mode

        async def receive(self) -> dict[str, object]:
            if self.mode == "runtime":
                raise RuntimeError("closed")
            return {"type": DISCONNECT}

        async def send_json(self, _msg: dict[str, object]) -> None:
            raise WebSocketDisconnect(code=1001)

        async def close(self, code: int = 1000) -> None:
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
    assert budget.history_chars(0, 1000) == 0
    assert budget.history_chars(4000, 5000) == budget.MIN_HISTORY_CHARS
    assert budget.history_chars(20000, 1000) > budget.MIN_HISTORY_CHARS
    assert budget.context_chars(0) == 0
    assert budget.context_chars(6656) > budget.MIN_RESULT_CHARS
