"""确认直传的幂等：重复调用与上一次半途失败之后的重试。"""

import datetime as dt
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from integration.asset_fixtures import glb_bytes
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import run_after_commit_hooks
from lib.testing import FakeObjectStore
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets.errors import (
    AssetNotCompressible,
    AssetNotFound,
    AssetUploadMissing,
)
from platform_server.apps.assets.models import Asset, AssetModelVariant
from platform_server.apps.assets.schemas import AssetOut
from platform_server.apps.assets.schemas.asset import ReplaceUploadIn
from platform_server.apps.assets.services import asset_service, replacement
from platform_server.apps.assets.services.initial_publication import (
    claim_upload,
    publish_original,
)
from platform_server.apps.assets.services.upload_content import (
    check_upload_content,
)

ASSET_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000004")  # 测试素材 ID
REQUEST = asset_service.FinalizeRequest(name="pump", actor="tester")  # 确认请求
GLB = glb_bytes("asset finalization")  # 示例模型字节


@dataclass
class FakeSession:
    """数据库会话替身。"""

    info: dict[str, object] = field(default_factory=dict[str, object])

    async def flush(self) -> None:
        """空操作刷新会话。"""
        return None  # noqa: RET501

    async def rollback(self) -> None:
        """空操作回滚会话。"""
        return None  # noqa: RET501


def model_row(*, size_bytes: int = 1) -> Asset:
    """构造测试用模型素材记录。

    Args: size_bytes。
    """
    return Asset(
        id=ASSET_ID,
        kind="model",
        name="pump",
        content_type="model/gltf-binary",
        size_bytes=size_bytes,
        checksum="etag",
        created_at=dt.datetime.now(dt.UTC),
        created_by="tester",
    )


@dataclass
class FakeTables:
    """素材表与档位表的替身。"""

    asset: Asset | None = None
    rows: list[AssetModelVariant] = field(
        default_factory=list[AssetModelVariant]
    )
    written: list[crud.AssetWrite] = field(
        default_factory=list[crud.AssetWrite]
    )
    effect_count: int = 0

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """将替身查询与写入方法挂载到素材数据访问层。

        Args: monkeypatch。
        """

        async def get(_session: object, _asset_id: uuid.UUID) -> Asset | None:
            """返回预置素材记录。

            Args: _session, _asset_id。
            """
            return self.asset

        async def list_for_asset(
            _session: object, _asset_id: uuid.UUID
        ) -> list[AssetModelVariant]:
            """返回预置模型档位列表。

            Args: _session, _asset_id。
            """
            return self.rows

        async def count_for_asset(
            _session: object, _asset_id: uuid.UUID
        ) -> int:
            """返回预置特效数量。

            Args: _session, _asset_id。
            """
            return self.effect_count

        async def seed_pending(*_args: object) -> None:
            """跳过待处理档位初始化。

            Args: _args。
            """
            return None  # noqa: RET501

        async def insert_if_absent(
            _session: object, write: crud.AssetWrite
        ) -> None:
            """记录新增素材并更新预置记录。

            Args: _session, write。
            """
            self.written.append(write)
            self.asset = model_row(size_bytes=write.size_bytes)

        monkeypatch.setattr(crud, "get", get)
        monkeypatch.setattr(crud, "insert_if_absent", insert_if_absent)
        variants = crud.asset_variant
        monkeypatch.setattr(variants, "list_for_asset", list_for_asset)
        monkeypatch.setattr(variants, "seed_pending", seed_pending)
        monkeypatch.setattr(
            crud.asset_effect, "count_for_asset", count_for_asset
        )


async def finalize(store: FakeObjectStore) -> AssetOut:
    """执行测试素材的直传确认。

    Args: store。
    """
    return await asset_service.finalize_upload(
        cast(Any, FakeSession()), store, ASSET_ID, REQUEST
    )


async def test_finalizing_again_reports_the_real_variants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重复确认返回真实的模型档位状态与特效数。

    Args: monkeypatch。
    """
    done = AssetModelVariant(
        asset_id=ASSET_ID,
        variant="high",
        status="ready",
        size_bytes=7,
        checksum="sum",
        error="",
    )
    FakeTables(asset=model_row(), rows=[done], effect_count=2).install(
        monkeypatch
    )

    again = await finalize(FakeObjectStore())

    high = next(item for item in again.variants if item.variant == "high")
    assert (high.status, high.size_bytes) == ("ready", 7)
    assert again.effect_count == 2


async def test_a_retry_after_a_lost_commit_adopts_the_promoted_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证事务未提交但字节已转正时重试可补齐素材记录。

    Args: monkeypatch。
    """
    tables = FakeTables()
    tables.install(monkeypatch)
    store = FakeObjectStore()
    await store.put_bytes(
        keys.object_key("model", ASSET_ID),
        GLB,
        content_type="model/gltf-binary",
    )

    saved = await finalize(store)

    assert saved.id == ASSET_ID
    assert [write.size_bytes for write in tables.written] == [len(GLB)]
    assert tables.written[0].kind == "model"


async def test_finalizing_with_no_bytes_anywhere_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证暂存与正式前缀均无字节时确认被拒绝。

    Args: monkeypatch。
    """
    FakeTables().install(monkeypatch)

    with pytest.raises(AssetUploadMissing):
        await finalize(FakeObjectStore())


async def test_a_missing_claimed_copy_does_not_select_a_new_upload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已认领副本缺失时不会改用后续新上传的暂存文件。

    Args: monkeypatch。
    """
    FakeTables().install(monkeypatch)
    store = FakeObjectStore()
    staging = keys.staging_key("model", ASSET_ID)
    await store.put_bytes(staging, GLB, content_type="model/gltf-binary")
    source = await store.stat(staging)
    assert source is not None
    claim = await claim_upload(store, ASSET_ID, "model", source)
    await store.delete(claim.candidate.key)
    newer = glb_bytes("another legitimate model")
    await store.put_bytes(staging, newer, content_type="model/gltf-binary")

    with pytest.raises(AssetUploadMissing):
        await finalize(store)
    assert await store.stat(keys.model_key(ASSET_ID)) is None
    assert await store.get_bytes(staging) == newer


async def test_two_valid_candidates_reuse_the_same_publication() -> None:
    """验证两次认领候选复用同一份已认领发布副本。"""
    store = FakeObjectStore()
    staging = keys.staging_key("model", ASSET_ID)
    await store.put_bytes(staging, GLB, content_type="model/gltf-binary")
    first = await store.stat(staging)
    assert first is not None
    winner = await claim_upload(store, ASSET_ID, "model", first)

    newer = glb_bytes("normal uploaded replacement")
    await store.put_bytes(staging, newer, content_type="model/gltf-binary")
    latest = await store.stat(staging)
    assert latest is not None
    reused = await claim_upload(store, ASSET_ID, "model", latest)

    assert reused == winner
    assert await store.list_prefix(keys.confirmation_prefix(ASSET_ID)) == [
        winner.candidate.key
    ]
    public = await publish_original(store, ASSET_ID, reused)
    assert await store.get_bytes(public.key) == GLB
    assert public.etag == first.etag
    assert await store.get_bytes(staging) == newer


@dataclass
class LedgerSession(FakeSession):
    """记下 rollback 在什么时候发生。"""

    ledger: list[str] = field(default_factory=list[str])

    async def rollback(self) -> None:
        """记录回滚事件。"""
        self.ledger.append("rollback")


class LedgerStore(FakeObjectStore):
    """每次碰存储都记一笔，用来断言「事务放掉之后才做外部 IO」。"""

    def __init__(self, ledger: list[str]) -> None:
        """初始化记录外部 IO 顺序的存储替身。

        Args: ledger。
        """
        super().__init__()
        self.ledger = ledger

    async def stat(self, key: str) -> Any:
        """记录一次对象元数据查询。

        Args: key。
        """
        self.ledger.append("io")
        return await super().stat(key)

    async def read_prefix(
        self, key: str, *, max_bytes: int, expected_etag: str
    ) -> bytes:
        """记录一次对象前缀读取。

        Args: key, max_bytes, expected_etag。
        """
        self.ledger.append("io")
        return await super().read_prefix(
            key, max_bytes=max_bytes, expected_etag=expected_etag
        )

    async def copy(
        self,
        source_key: str,
        target_key: str,
        *,
        expected_etag: str | None = None,
    ) -> None:
        """记录一次对象复制操作。

        Args: source_key, target_key, expected_etag。
        """
        self.ledger.append("io")
        await super().copy(source_key, target_key, expected_etag=expected_etag)

    async def delete_prefix(self, prefix: str) -> int:
        """记录一次按前缀删除操作。

        Args: prefix。
        """
        self.ledger.append("io")
        return await super().delete_prefix(prefix)


async def test_finalizing_lets_go_of_the_transaction_before_moving_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证确认上传在执行对象搬运前先释放事务。

    Args: monkeypatch。
    """
    FakeTables().install(monkeypatch)
    ledger: list[str] = []
    store = LedgerStore(ledger=ledger)
    await store.put_bytes(
        keys.staging_key("model", ASSET_ID),
        GLB,
        content_type="model/gltf-binary",
    )
    ledger.clear()

    await asset_service.finalize_upload(
        cast(Any, LedgerSession(ledger=ledger)), store, ASSET_ID, REQUEST
    )

    assert ledger[0] == "rollback"
    assert "io" in ledger


async def test_deleting_defers_storage_cleanup_until_after_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除素材先删除数据库记录并在提交后清理对象存储。

    Args: monkeypatch。
    """
    tables = FakeTables(asset=model_row())
    tables.install(monkeypatch)
    removed: list[uuid.UUID] = []

    async def remove(_session: object, asset_id: uuid.UUID) -> None:
        """记录被删除的素材 ID。

        Args: _session, asset_id。
        """
        removed.append(asset_id)

    monkeypatch.setattr(crud, "remove", remove)
    monkeypatch.setattr(crud.asset_variant, "remove_for_asset", remove)
    monkeypatch.setattr(crud.asset_effect, "remove_for_asset", remove)
    ledger: list[str] = []
    session = LedgerSession(ledger=ledger)

    await asset_service.delete_asset(
        cast(Any, session),
        LedgerStore(ledger=ledger),
        ASSET_ID,
    )

    assert ledger == []
    assert removed == [ASSET_ID, ASSET_ID, ASSET_ID]
    await run_after_commit_hooks(cast(Any, session))
    assert ledger == ["io"]


def image_row() -> Asset:
    """构造测试用图片素材记录。"""
    return Asset(
        id=ASSET_ID,
        kind="image",
        name="cover.png",
        content_type="image/png",
        size_bytes=16,
        checksum="img-etag",
        created_at=dt.datetime.now(dt.UTC),
        created_by="tester",
    )


@dataclass
class CountingSessions:
    """记录事务开启次数的短事务会话工厂替身。"""

    opened: int = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """打开一次事务并记录开启次数。"""
        self.opened += 1
        yield cast(AsyncSession, FakeSession())


async def test_non_model_assets_skip_variant_and_effect_queries_and_deletes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非模型素材列表、详情与删除跳过模型专属分档与特效操作。

    Args: monkeypatch。
    """
    img = image_row()
    list_variants = AsyncMock(return_value=[])
    list_variants_batch = AsyncMock(return_value=[])
    count_effects = AsyncMock(return_value=0)
    count_effects_batch = AsyncMock(return_value={})
    remove_variants = AsyncMock()
    remove_effects = AsyncMock()
    remove_asset = AsyncMock()

    monkeypatch.setattr(crud, "get", AsyncMock(return_value=img))
    monkeypatch.setattr(crud, "list_by_kind", AsyncMock(return_value=[img]))
    monkeypatch.setattr(crud.asset_variant, "list_for_asset", list_variants)
    monkeypatch.setattr(
        crud.asset_variant, "list_for_assets", list_variants_batch
    )
    monkeypatch.setattr(crud.asset_effect, "count_for_asset", count_effects)
    monkeypatch.setattr(
        crud.asset_effect, "count_for_assets", count_effects_batch
    )
    monkeypatch.setattr(crud.asset_variant, "remove_for_asset", remove_variants)
    monkeypatch.setattr(crud.asset_effect, "remove_for_asset", remove_effects)
    monkeypatch.setattr(crud, "remove", remove_asset)

    session = cast(AsyncSession, FakeSession())
    single = await asset_service.present_asset(session, img)
    assert single.variants == []
    assert single.effect_count == 0
    assert list_variants.await_count == 0
    assert count_effects.await_count == 0

    listed = await asset_service.list_assets(
        session, kind="image", keyword=None, limit=20, offset=0
    )
    assert len(listed) == 1
    list_variants_batch.assert_awaited_once_with(session, [])
    count_effects_batch.assert_awaited_once_with(session, [])

    await asset_service.delete_asset(session, FakeObjectStore(), ASSET_ID)
    assert remove_variants.await_count == 0
    assert remove_effects.await_count == 0
    assert remove_asset.await_count == 1


@pytest.mark.parametrize("kind", ["model", "image"])
async def test_delete_asset_keeps_transaction_active_without_rollback(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """验证删除素材在当前事务内直接删除记录而不回滚会话。

    Args: monkeypatch, kind。
    """

    class ExpiringRow:
        """模拟 SQLAlchemy 回滚后属性过期并拒绝惰性加载的记录替身。"""

        def __init__(self, row_kind: str) -> None:
            """初始化未过期记录替身。Args: row_kind。"""
            self._kind = row_kind
            self.is_expired = False

        @property
        def kind(self) -> str:
            """返回素材类别；若已回滚过期则抛出运行时异常。"""
            if self.is_expired:
                raise RuntimeError("MissingGreenlet: expired attribute access")
            return self._kind

    class ExpiringSession(FakeSession):
        """在回滚时将关联记录标记为过期的会话替身。"""

        def __init__(self, target: ExpiringRow) -> None:
            """初始化绑定目标记录的会话替身。Args: target。"""
            super().__init__()
            self._target = target

        async def rollback(self) -> None:
            """将目标记录标记为已过期。"""
            self._target.is_expired = True

    row = ExpiringRow(kind)
    remove_variants = AsyncMock()
    remove_effects = AsyncMock()
    remove_asset = AsyncMock()
    monkeypatch.setattr(crud, "get", AsyncMock(return_value=row))
    monkeypatch.setattr(crud.asset_variant, "remove_for_asset", remove_variants)
    monkeypatch.setattr(crud.asset_effect, "remove_for_asset", remove_effects)
    monkeypatch.setattr(crud, "remove", remove_asset)

    await asset_service.delete_asset(
        cast(AsyncSession, ExpiringSession(row)),
        FakeObjectStore(),
        ASSET_ID,
    )
    expected_model_calls = 1 if kind == "model" else 0
    assert row.is_expired is False
    assert remove_variants.await_count == expected_model_calls
    assert remove_effects.await_count == expected_model_calls
    assert remove_asset.await_count == 1


async def test_replacement_checks_and_replay_use_single_pre_io_transaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模型替换预签与重放在单次短事务内校验且拒绝非模型或空文件。

    Args: monkeypatch。
    """
    store = FakeObjectStore()
    upload_id = uuid.UUID("0192f0aa-0000-7000-8000-000000000099")
    request = asset_service.UploadRequest(
        kind="model", content_type="model/gltf-binary", size_bytes=len(GLB)
    )
    body = ReplaceUploadIn(upload_id=upload_id, expected_checksum="etag")

    monkeypatch.setattr(crud, "get", AsyncMock(return_value=None))
    with pytest.raises(AssetNotFound):
        await replacement.presign_replacement(
            CountingSessions(), store, ASSET_ID, request
        )

    monkeypatch.setattr(crud, "get", AsyncMock(return_value=image_row()))
    with pytest.raises(AssetNotCompressible):
        await replacement.presign_replacement(
            CountingSessions(), store, ASSET_ID, request
        )

    model = model_row(size_bytes=len(GLB))
    model.content_upload_id = upload_id
    monkeypatch.setattr(crud, "get", AsyncMock(return_value=model))
    monkeypatch.setattr(
        crud.asset_variant, "list_for_asset", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        crud.asset_effect, "count_for_asset", AsyncMock(return_value=0)
    )
    sessions = CountingSessions()
    replayed = await replacement.replace_content(
        sessions, store, ASSET_ID, body
    )
    assert replayed.id == ASSET_ID
    assert sessions.opened == 1

    model.content_upload_id = None
    stage_key = keys.replacement_key(ASSET_ID, upload_id)
    await store.put_bytes(stage_key, b"", content_type="model/gltf-binary")
    empty_stat = await store.stat(stage_key)
    assert empty_stat is not None
    with pytest.raises(AssetUploadMissing):
        await check_upload_content(store, empty_stat)

    await store.put_bytes(stage_key, GLB, content_type="model/gltf-binary")
    monkeypatch.setattr(
        replacement, "switch_content", AsyncMock(return_value=False)
    )

    async def get_after_conflict(
        _session: AsyncSession, _asset_id: uuid.UUID
    ) -> Asset:
        """返回并发切换后的最新素材记录。Args: _session, _asset_id。"""
        return model

    async def switch_sets_upload(
        _session: AsyncSession, *_args: object
    ) -> bool:
        """模拟并发胜出方已完成替换切换。Args: _session, _args。"""
        model.content_upload_id = upload_id
        return False

    monkeypatch.setattr(crud, "get", get_after_conflict)
    monkeypatch.setattr(replacement, "switch_content", switch_sets_upload)
    conflict_sessions = CountingSessions()
    recovered = await replacement.replace_content(
        conflict_sessions, store, ASSET_ID, body
    )
    assert recovered.id == ASSET_ID
    assert conflict_sessions.opened == 2


async def test_asset_crud_list_by_kind_escapes_like_wildcards() -> None:
    """验证素材按关键词查询复用公共 LIKE 转义工具处理通配符。"""
    captured_sql: list[str] = []
    captured_params: list[dict[str, object]] = []

    class FakeResult:
        """返回空标量列表的查询结果替身。"""

        def scalars(self) -> "FakeResult":
            """返回自身作为标量结果集。"""
            return self

        def all(self) -> list[Asset]:
            """返回空素材列表。"""
            return []

    class CaptureSession:
        """捕获编译后 SQL 与绑定参数的会话替身。"""

        async def execute(self, statement: Any) -> FakeResult:
            """记录语句编译结果。Args: statement。"""
            compiled = statement.compile()
            captured_sql.append(str(compiled))
            captured_params.append(dict(compiled.params))
            return FakeResult()

    await crud.list_by_kind(
        cast(AsyncSession, CaptureSession()),
        kind="model",
        keyword=r"50%_a\b",
        limit=10,
        offset=0,
    )
    assert captured_sql
    assert "ESCAPE" in captured_sql[0].upper()
    assert r"%50\%\_a\\b%" in captured_params[0].values()
