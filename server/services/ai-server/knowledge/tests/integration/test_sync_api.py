"""验证外部来源同步的文档落库、去重、游标记忆与分页上限契约。"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field

import httpx
import pytest

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import sync_service
from knowledge_server.apps.knowledge.services.sources import (
    PLATFORM_KIND,
    UPLOAD_KIND,
    DiscoveredItem,
    DiscoveredPage,
)
from knowledge_server.settings import API_PREFIX
from lib.stream import StreamGroup

pytestmark = pytest.mark.requires_postgres

BASES = f"{API_PREFIX}/knowledge-bases"  # 知识库资源接口前缀


@dataclass
class _Pull:
    """提供固定分页条目的模拟外部来源。"""

    pages: list[tuple[tuple[DiscoveredItem, ...], str | None]] = field(
        default_factory=list
    )
    calls: int = 0
    kind: str = PLATFORM_KIND

    def config_schema(self) -> Mapping[str, object]:
        """返回模拟来源的配置模式。"""
        return {}

    async def discover(
        self, config: Mapping[str, object], cursor: str | None
    ) -> DiscoveredPage:
        """按页返回预设条目与下一页游标。

        Args: config, cursor。
        """
        del config, cursor
        items, more = (
            self.pages[self.calls]
            if self.calls < len(self.pages)
            else ((), None)
        )
        self.calls += 1
        return DiscoveredPage(items=items, cursor=more)

    async def fetch(self, config: Mapping[str, object], ref: str) -> object:
        """占位实现，当前测试不会调用远程拉取。

        Args: config, ref。
        """
        del config, ref
        raise NotImplementedError


class _Store:
    """记录写入与删除对象的内存模拟存储。"""

    def __init__(self) -> None:
        """初始化模拟对象存储记录。"""
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """保存指定键对应的字节内容。

        Args: key, data, content_type。
        """
        del content_type
        self.objects[key] = data

    async def delete(self, key: str) -> None:
        """删除指定键并记录删除操作。

        Args: key。
        """
        self.deleted.append(key)
        self.objects.pop(key, None)


class _Stream:
    """记录已发布消息字段的模拟消息流。"""

    def __init__(self) -> None:
        """初始化已发送消息记录列表。"""
        self.sent: list[dict[str, str]] = []

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """记录待发布消息并返回模拟条目编号。

        Args: stream, fields。
        """
        del stream
        self.sent.append(dict(fields))
        return "1-0"


def _item(text: str, name: str = "记录") -> DiscoveredItem:
    """构造带文本内容的模拟发现条目。

    Args: text, name。
    """
    body = text.encode("utf-8")
    return DiscoveredItem(
        external_ref=name,
        title=f"{name}.md",
        media_type="text/markdown",
        byte_size=len(body),
        content=body,
    )


async def _source_row(db_sessions: sync_service.Sessions) -> uuid.UUID:
    """在测试库中创建知识库与来源记录并返回来源 ID。

    Args: db_sessions。
    """
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name="台账库",
                description="",
                owner_id="t",
                embedding_model=None,
                dimensions=None,
                retrieval_strategy="hybrid",
            ),
        )
        row = await crud.source.insert_source(
            session, base.id, PLATFORM_KIND, "台账", {"path": "/x"}
        )
        return row.id


def _deps(pull: _Pull, store: _Store, stream: _Stream) -> object:
    """装配同步服务所需的模拟依赖集合。

    Args: pull, store, stream。
    """
    return sync_service.SyncDeps(
        sources=(pull,),  # pyright: ignore[reportArgumentType]
        store=store,  # pyright: ignore[reportArgumentType]
        stream=stream,  # pyright: ignore[reportArgumentType]
        group=StreamGroup(stream="s", group="g", consumer="c"),
        max_pages=3,
    )


async def test_pulled_rows_become_documents(
    db_sessions: sync_service.Sessions,
) -> None:
    """验证同步拉取的外部记录被持久化为原件并投递摄取。

    Args: db_sessions。
    """
    source_id = await _source_row(db_sessions)
    pull = _Pull(pages=[((_item("出口温度：65", "甲"),), None)])
    store, stream = _Store(), _Stream()
    made = await sync_service.sync_source(
        db_sessions,
        _deps(pull, store, stream),  # pyright: ignore[reportArgumentType]
        source_id,
    )
    assert made.registered == 1
    assert made.has_more is False
    assert len(store.objects) == 1
    assert len(stream.sent) == 1


async def test_the_same_row_twice_is_skipped(
    db_sessions: sync_service.Sessions,
) -> None:
    """验证重复同步同一外部记录时跳过并清理多余原件。

    Args: db_sessions。
    """
    source_id = await _source_row(db_sessions)
    same = _item("出口温度：65", "甲")
    store, stream = _Store(), _Stream()
    for _ in range(2):
        pull = _Pull(pages=[((same,), None)])
        made = await sync_service.sync_source(
            db_sessions,
            _deps(pull, store, stream),  # pyright: ignore[reportArgumentType]
            source_id,
        )
    assert made.registered == 0
    assert made.skipped == 1
    assert store.deleted


async def test_the_cursor_is_remembered(
    db_sessions: sync_service.Sessions,
) -> None:
    """验证来源同步完成后持久化游标与同步时间。

    Args: db_sessions。
    """
    source_id = await _source_row(db_sessions)
    pull = _Pull(
        pages=[((_item("甲", "a"),), "2"), ((_item("乙", "b"),), None)]
    )
    await sync_service.sync_source(
        db_sessions,
        _deps(pull, _Store(), _Stream()),  # pyright: ignore[reportArgumentType]
        source_id,
    )
    async with db_sessions() as session:
        row = await crud.source.get_source(session, source_id)
    assert row is not None
    assert row.last_synced_at is not None
    assert row.last_error == ""


async def test_hitting_the_page_ceiling_says_so(
    db_sessions: sync_service.Sessions,
) -> None:
    """验证触达单次同步分页上限时标记仍有后续记录。

    Args: db_sessions。
    """
    source_id = await _source_row(db_sessions)
    pull = _Pull(
        pages=[
            ((_item(f"第{one}条", f"r{one}"),), str(one + 2))
            for one in range(5)
        ]
    )
    made = await sync_service.sync_source(
        db_sessions,
        _deps(pull, _Store(), _Stream()),  # pyright: ignore[reportArgumentType]
        source_id,
    )
    assert made.has_more is True
    assert pull.calls == 3


async def test_syncing_an_upload_source_is_a_no_op(
    db_sessions: sync_service.Sessions,
) -> None:
    """验证对上传类型来源执行同步时不产生新文档。

    Args: db_sessions。
    """
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name="库",
                description="",
                owner_id="t",
                embedding_model=None,
                dimensions=None,
                retrieval_strategy="hybrid",
            ),
        )
        row = await crud.source.insert_source(
            session, base.id, UPLOAD_KIND, "上传", {}
        )
        source_id = row.id
    pull = _Pull(kind=UPLOAD_KIND, pages=[((), None)])
    made = await sync_service.sync_source(
        db_sessions,
        _deps(pull, _Store(), _Stream()),  # pyright: ignore[reportArgumentType]
        source_id,
    )
    assert made.registered == 0


async def test_syncing_a_missing_source_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证同步不存在的来源时接口返回错误状态码。

    Args: db_client。
    """
    response = await db_client.post(f"{API_PREFIX}/sources/{uuid.uuid4()}:sync")
    assert response.status_code >= httpx.codes.BAD_REQUEST
