"""确认直传的幂等：重复调用与上一次半途失败之后的重试。"""

import datetime as dt
import uuid
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from integration.asset_fixtures import glb_bytes

from lib.testing import FakeObjectStore
from platform_server.apps.assets import crud, keys
from platform_server.apps.assets.errors import AssetUploadMissing
from platform_server.apps.assets.models import Asset, AssetModelVariant
from platform_server.apps.assets.schemas import AssetOut
from platform_server.apps.assets.services import asset_service
from platform_server.apps.assets.services.initial_publication import (
    claim_upload,
    publish_original,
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


async def test_deleting_lets_go_of_the_transaction_before_deleting_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除素材在清理对象存储前先释放事务。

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

    await asset_service.delete_asset(
        cast(Any, LedgerSession(ledger=ledger)),
        LedgerStore(ledger=ledger),
        ASSET_ID,
    )

    assert ledger == ["rollback", "io"]
    assert removed == [ASSET_ID, ASSET_ID, ASSET_ID]
