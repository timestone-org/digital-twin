"""验证文档上传登记、查询、重解析、删除、预览与原件读取接口契约。"""

import hashlib
import uuid
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import httpx
import pytest
from sqlalchemy import update

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.models import KnowledgeDocument
from knowledge_server.apps.knowledge.services.sources import preview_key
from knowledge_server.settings import API_PREFIX
from lib.objectstore import ObjectNotFound

pytestmark = pytest.mark.requires_postgres

BASES = f"{API_PREFIX}/knowledge-bases"  # 知识库接口路径
DOCS = f"{API_PREFIX}/documents"  # 文档接口路径
FAKE_UPLOAD_BYTES = "# 标题\n正文".encode()  # 替身存储预置的上传内容


async def _base(client: httpx.AsyncClient) -> str:
    """创建测试知识库并返回其标识。Args: client。"""
    response = await client.post(BASES, json={"name": "手册库"})
    return str(response.json()["data"]["id"])


async def _uploaded(
    client: httpx.AsyncClient, base_id: str, filename: str = "手册.md"
) -> dict:
    """申请上传凭证并登记文档返回其数据。Args: client, base_id, filename。"""
    ticket = await client.post(
        f"{DOCS}:upload-ticket",
        params={"base_id": base_id},
        json={"filename": filename, "size_bytes": 12},
    )
    assert ticket.status_code == httpx.codes.CREATED, ticket.text
    made = ticket.json()["data"]
    registered = await client.post(
        DOCS,
        params={"base_id": base_id},
        json={"document_id": made["document_id"], "filename": filename},
    )
    assert registered.status_code == httpx.codes.CREATED, registered.text
    return registered.json()["data"]


async def test_a_ticket_pins_the_key_before_any_row_exists(
    db_client: httpx.AsyncClient,
) -> None:
    """验证申请上传凭证不会提前写入文档记录。Args: db_client。"""
    base_id = await _base(db_client)
    ticket = await db_client.post(
        f"{DOCS}:upload-ticket",
        params={"base_id": base_id},
        json={"filename": "手册.md", "size_bytes": 12},
    )
    made = ticket.json()["data"]
    assert made["object_key"].endswith(".md")
    listed = await db_client.get(DOCS, params={"base_id": base_id})
    assert listed.json()["data"]["total"] == 0


async def test_an_unsupported_format_is_refused_before_the_upload(
    db_client: httpx.AsyncClient,
) -> None:
    """验证不支持的文件格式在申请上传凭证时即被拒绝。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{DOCS}:upload-ticket",
        params={"base_id": base_id},
        json={"filename": "图纸.pdf", "size_bytes": 12},
    )
    assert response.status_code == httpx.codes.UNSUPPORTED_MEDIA_TYPE
    assert response.json()["code"] == 42302


async def test_registering_starts_the_document_at_pending(
    db_client: httpx.AsyncClient,
) -> None:
    """验证新登记文档初始状态为待处理且包含基础元数据。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    assert made["status"] == "pending"
    assert made["title"] == "手册.md"
    assert made["byte_size"] > 0


async def test_the_same_content_twice_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证相同内容的文档重复登记会被冲突拒绝。Args: db_client。"""
    base_id = await _base(db_client)
    await _uploaded(db_client, base_id, "甲.md")
    ticket = await db_client.post(
        f"{DOCS}:upload-ticket",
        params={"base_id": base_id},
        json={"filename": "乙.md", "size_bytes": 12},
    )
    second = await db_client.post(
        DOCS,
        params={"base_id": base_id},
        json={
            "document_id": ticket.json()["data"]["document_id"],
            "filename": "乙.md",
        },
    )
    assert second.status_code == httpx.codes.CONFLICT
    assert second.json()["code"] == 42308


async def test_registering_queues_an_ingest_job(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证登记文档后会投递携带链路追踪上下文的摄取任务。

    Args: db_stack, db_client。
    """
    base_id = await _base(db_client)
    await _uploaded(db_client, base_id)
    stream = (
        db_stack.app.state.container.stream
    )  # pyright: ignore[reportAttributeAccessIssue]
    assert len(stream.sent) == 1
    assert stream.sent[0]["traceparent"]


async def test_listing_can_filter_by_status(
    db_client: httpx.AsyncClient,
) -> None:
    """验证文档列表支持按状态筛选。Args: db_client。"""
    base_id = await _base(db_client)
    await _uploaded(db_client, base_id)
    hit = await db_client.get(
        DOCS, params={"base_id": base_id, "status": "pending"}
    )
    miss = await db_client.get(
        DOCS, params={"base_id": base_id, "status": "ready"}
    )
    assert hit.json()["data"]["total"] == 1
    assert miss.json()["data"]["total"] == 0


async def test_an_unknown_status_filter_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证非法状态筛选参数会被拒绝。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.get(
        DOCS, params={"base_id": base_id, "status": "乱写的"}
    )
    assert response.status_code == httpx.codes.BAD_REQUEST
    assert response.json()["code"] == 42307


async def test_reparse_puts_it_back_in_the_queue(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证启用期次写入时重解析会投递新期次任务。Args: db_stack, db_client。"""
    container = (
        db_stack.app.state.container
    )  # pyright: ignore[reportAttributeAccessIssue]
    db_stack.app.state.container = (
        replace(  # pyright: ignore[reportAttributeAccessIssue]
            container,
            settings=container.settings.model_copy(
                update={"ingest_generation_write_enabled": True}
            ),
        )
    )
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    response = await db_client.post(f"{DOCS}/{made['id']}:reparse")
    assert response.status_code == httpx.codes.OK
    stream = (
        db_stack.app.state.container.stream
    )  # pyright: ignore[reportAttributeAccessIssue]
    assert len(stream.sent) == 2
    assert stream.sent[0].get("ingest_generation") is None
    assert stream.sent[1].get("ingest_generation") is not None


async def test_reader_first_rollout_keeps_the_existing_generation(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证默认开关下重解析不写入新的摄取期次。Args: db_stack, db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    response = await db_client.post(f"{DOCS}/{made['id']}:reparse")
    assert response.status_code == httpx.codes.OK
    stream = (
        db_stack.app.state.container.stream
    )  # pyright: ignore[reportAttributeAccessIssue]
    assert stream.sent[0].get("ingest_generation") is None
    assert stream.sent[1].get("ingest_generation") is None


async def test_a_reader_first_replica_cannot_republish_a_new_generation(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证未开启写入的副本会拒绝重发新期次任务。Args: db_stack, db_client。"""
    container = (
        db_stack.app.state.container
    )  # pyright: ignore[reportAttributeAccessIssue]
    enabled = replace(
        container,
        settings=container.settings.model_copy(
            update={"ingest_generation_write_enabled": True}
        ),
    )
    db_stack.app.state.container = (
        enabled  # pyright: ignore[reportAttributeAccessIssue]
    )
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    first = await db_client.post(f"{DOCS}/{made['id']}:reparse")
    assert first.status_code == httpx.codes.OK

    db_stack.app.state.container = (
        replace(  # pyright: ignore[reportAttributeAccessIssue]
            enabled,
            settings=enabled.settings.model_copy(
                update={"ingest_generation_write_enabled": False}
            ),
        )
    )
    blocked = await db_client.post(f"{DOCS}/{made['id']}:reparse")

    assert blocked.status_code == httpx.codes.CONFLICT
    stream = enabled.stream
    assert len(stream.sent) == 2  # pyright: ignore[reportAttributeAccessIssue]


async def test_reparse_cannot_interrupt_an_inflight_generation(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证解析中的文档拒绝触发重解析。Args: db_stack, db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    async with (
        db_stack.sessions() as session
    ):  # pyright: ignore[reportCallIssue]
        await session.execute(
            update(KnowledgeDocument)
            .where(KnowledgeDocument.id == uuid.UUID(made["id"]))
            .values(status="parsing", failure_reason="")
        )
        await session.commit()

    response = await db_client.post(f"{DOCS}/{made['id']}:reparse")

    assert response.status_code == httpx.codes.CONFLICT
    assert response.json()["code"] == 42313
    stream = (
        db_stack.app.state.container.stream
    )  # pyright: ignore[reportAttributeAccessIssue]
    assert len(stream.sent) == 1


async def test_deleting_removes_the_row_then_the_bytes(
    db_stack: object, db_client: httpx.AsyncClient
) -> None:
    """验证删除文档会清理记录及原件与派生对象。Args: db_stack, db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    store = (
        db_stack.app.state.container.objectstore
    )  # pyright: ignore[reportAttributeAccessIssue]
    derived_key = preview_key(uuid.UUID(base_id), uuid.UUID(made["id"]))
    store.objects[derived_key] = b"%PDF-1.7\npreview"
    dropped = await db_client.delete(f"{DOCS}/{made['id']}")
    assert dropped.status_code == httpx.codes.NO_CONTENT
    assert store.deleted
    assert derived_key not in store.objects
    after = await db_client.get(f"{DOCS}/{made['id']}")
    assert after.status_code == httpx.codes.NOT_FOUND


async def test_a_missing_document_is_404(
    db_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的文档返回 404 及业务错误码。Args: db_client。"""
    response = await db_client.get(f"{DOCS}/{uuid.uuid4()}")
    assert response.status_code == httpx.codes.NOT_FOUND
    assert response.json()["code"] == 42303


async def test_counting_documents_groups_by_base_in_one_query(
    db_client: httpx.AsyncClient, db_sessions: Callable[[], Any]
) -> None:
    """验证文档计数按知识库批量聚合返回。Args: db_client, db_sessions。"""
    base_id = await _base(db_client)
    await _uploaded(db_client, base_id)

    async with db_sessions() as session:
        made = await crud.document.counts_by_base(session, [uuid.UUID(base_id)])

    assert made == {uuid.UUID(base_id): 1}


async def test_counting_nothing_asks_the_database_nothing(
    db_sessions: Callable[[], Any],
) -> None:
    """验证空知识库清单计数返回空字典。Args: db_sessions。"""
    async with db_sessions() as session:
        assert await crud.document.counts_by_base(session, []) == {}


async def test_reading_the_original_streams_it_with_a_content_etag(
    db_client: httpx.AsyncClient,
) -> None:
    """验证读取原件会流式返回内容、摘要校验头与私有缓存头。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)

    response = await db_client.get(f"{DOCS}/{made['id']}/raw")

    assert response.status_code == httpx.codes.OK
    assert response.content == FAKE_UPLOAD_BYTES
    assert response.headers["content-type"] == "text/markdown; charset=utf-8"
    digest = hashlib.sha256(FAKE_UPLOAD_BYTES).hexdigest()
    assert response.headers["etag"] == f'"{digest}"'
    assert response.headers["cache-control"].startswith("private")
    assert response.headers["content-disposition"].startswith("inline")


async def test_docx_preview_prefers_the_private_pdf_derivative(
    db_stack: Any, db_client: httpx.AsyncClient
) -> None:
    """验证 Word 预览优先返回已生成的私有 PDF 派生件。

    Args: db_stack, db_client。
    """
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id, "系统图.docx")
    pdf = b"%PDF-1.7\nword-shapes"
    store = db_stack.app.state.container.objectstore
    key = preview_key(uuid.UUID(base_id), uuid.UUID(made["id"]))
    store.objects[key] = pdf

    response = await db_client.get(f"{DOCS}/{made['id']}/preview")

    assert response.content == pdf
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["etag"] == f'"{hashlib.sha256(pdf).hexdigest()}"'
    assert response.headers["cache-control"].startswith("private, max-age=")


async def test_native_pdf_preview_returns_the_original_inline(
    db_stack: Any, db_client: httpx.AsyncClient
) -> None:
    """验证原生 PDF 预览以内联方式返回原件及安全响应头。

    Args: db_stack, db_client。
    """
    built = db_stack.app.state.container
    db_stack.app.state.container = replace(
        built,
        settings=built.settings.model_copy(
            update={
                "mineru_enabled": True,
                "mineru_base_url": "http://parser-not-used-in-this-test",
            }
        ),
    )
    base_id = await _base(db_client)
    store = built.objectstore
    pdf = b"%PDF-1.7\noriginal"
    ticket = await db_client.post(
        f"{DOCS}:upload-ticket",
        params={"base_id": base_id},
        json={"filename": "规程.pdf", "size_bytes": len(pdf)},
    )
    assert ticket.status_code == httpx.codes.CREATED
    upload = ticket.json()["data"]
    store.objects[upload["object_key"]] = pdf
    registered = await db_client.post(
        DOCS,
        params={"base_id": base_id},
        json={"document_id": upload["document_id"], "filename": "规程.pdf"},
    )
    assert registered.status_code == httpx.codes.CREATED

    response = await db_client.get(f"{DOCS}/{upload['document_id']}/preview")

    assert response.status_code == httpx.codes.OK
    assert response.content == pdf
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"].startswith("inline")
    assert response.headers["cache-control"].startswith("private, max-age=")
    assert response.headers["etag"] == f'"{hashlib.sha256(pdf).hexdigest()}"'
    assert response.headers["x-content-type-options"] == "nosniff"


async def test_docx_preview_falls_back_without_caching_before_worker_finishes(
    db_client: httpx.AsyncClient,
) -> None:
    """验证 Word 派生预览未就绪时返回原件且禁止缓存。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id, "系统图.docx")

    response = await db_client.get(f"{DOCS}/{made['id']}/preview")

    assert response.content == FAKE_UPLOAD_BYTES
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    assert response.headers["cache-control"] == "private, no-store"


async def test_page_preview_rejects_an_unsupported_original(
    db_client: httpx.AsyncClient,
) -> None:
    """验证不支持页面预览的原件格式会被拒绝。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id, "规程.md")

    response = await db_client.get(f"{DOCS}/{made['id']}/preview")

    assert response.status_code == httpx.codes.UNSUPPORTED_MEDIA_TYPE
    assert response.json()["code"] == 42302


async def test_the_original_carries_the_two_guard_headers(
    db_client: httpx.AsyncClient,
) -> None:
    """验证原件响应携带防嗅探与沙箱安全头。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)

    response = await db_client.get(f"{DOCS}/{made['id']}/raw")

    assert response.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in response.headers["content-security-policy"]


async def test_an_html_original_is_never_served_inline(
    db_client: httpx.AsyncClient,
) -> None:
    """验证 HTML 原件以附件方式下发而不内联渲染。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id, "坏页面.html")

    response = await db_client.get(f"{DOCS}/{made['id']}/raw")

    assert response.status_code == httpx.codes.OK
    assert response.headers["content-disposition"].startswith("attachment")


async def test_a_chinese_filename_survives_the_response_header(
    db_client: httpx.AsyncClient,
) -> None:
    """验证包含中文的文件名能正确编码到响应头。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id, "冷却水系统手册.md")

    response = await db_client.get(f"{DOCS}/{made['id']}/raw")

    assert response.status_code == httpx.codes.OK
    disposition = response.headers["content-disposition"]
    assert "filename*=UTF-8''" in disposition
    assert disposition.isascii()


async def test_a_document_without_an_original_is_reported_apart(
    db_client: httpx.AsyncClient, db_sessions: Callable[[], Any]
) -> None:
    """验证无原件文档返回专用错误码并标记状态。Args: db_client, db_sessions。"""
    base_id = await _base(db_client)
    document_id = uuid.uuid4()
    async with db_sessions() as session:
        source = await crud.source.find_source_by_kind(
            session, uuid.UUID(base_id), "upload"
        )
        assert source is not None
        await crud.document.insert_document(
            session,
            crud.document.DocumentWrite(
                document_id=document_id,
                base_id=uuid.UUID(base_id),
                source_id=source.id,
                external_ref="ems:record:42",
                title="外部系统里的一条记录",
                media_type="",
                object_key="",
                byte_size=0,
                content_hash="d" * 64,
            ),
        )

    response = await db_client.get(f"{DOCS}/{document_id}/raw")

    assert response.status_code == httpx.codes.NOT_FOUND
    assert response.json()["code"] == 42311
    listed = await db_client.get(f"{DOCS}/{document_id}")
    assert listed.json()["data"]["has_raw"] is False


async def test_an_uploaded_document_says_it_has_an_original(
    db_client: httpx.AsyncClient,
) -> None:
    """验证上传登记的文档标记存在原件。Args: db_client。"""
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)
    assert made["has_raw"] is True


async def test_an_original_whose_bytes_are_gone_is_reported_apart(
    db_stack: Any, db_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证原件记录存在但对象缺失时返回 410 及专用错误码。

    Args: db_stack, db_client, monkeypatch。
    """
    base_id = await _base(db_client)
    made = await _uploaded(db_client, base_id)

    async def _gone(key: str) -> bytes:
        """模拟对象存储中目标键不存在。Args: key。"""
        raise ObjectNotFound(f"没有 {key}")

    monkeypatch.setattr(
        db_stack.app.state.container.objectstore, "get_bytes", _gone
    )
    response = await db_client.get(f"{DOCS}/{made['id']}/raw")

    assert response.status_code == httpx.codes.GONE
    assert response.json()["code"] == 42312
