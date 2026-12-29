"""验证 TDengine 独立时序层幂等建库与双超级表自举逻辑及实连烟测契约。"""

from __future__ import annotations

import os
import socket
from collections.abc import Sequence
from dataclasses import dataclass
from unittest.mock import AsyncMock

import pytest

from deploy import tier_bootstrap
from lib.db import (
    AsyncTdengineClient,
    PoolProfile,
    TdengineAdapter,
    TdengineColumnParam,
    TdengineStmt2Batch,
    TdengineTagParam,
    TimeSeriesEndpoint,
)
from timeseries import (
    TDENGINE_DATASET_RECORDS_STABLE,
    TDENGINE_POINT_HISTORY_STABLE,
)

_LIVE_HOST = os.getenv("TDENGINE_TEST_HOST", "127.0.0.1")  # 实测容器地址
_LIVE_PORT = int(os.getenv("TDENGINE_TEST_PORT", "16041"))  # 实测容器端口
_LIVE_USER = os.getenv("TDENGINE_TEST_USER", "root")  # 实测容器账号
_LIVE_PASSWORD = os.getenv("TDENGINE_TEST_PASSWORD", "taosdata")  # 实测口令
_SMOKE_DATABASE = "dt_bootstrap_smoke"  # 隔离烟测库名


def _is_local_tdengine_reachable(host: str, port: int) -> bool:
    """探测本机回环 TDengine WebSocket 端口是否可达。

    Args: host, port。
    """
    try:
        with socket.create_connection((host, port), timeout=0.3):
            return True
    except OSError:
        return False


def test_tdengine_bootstrap_ddl_schema_and_identifier_validation() -> None:
    """验证自举 DDL 包含全部调优参数、复合主键、载荷列及库名防注入校验。"""
    statements = tier_bootstrap._tdengine_bootstrap_ddl("dt_metrics")
    assert len(statements) == 3

    create_db, point_stable, dataset_stable = statements
    assert "CREATE DATABASE IF NOT EXISTS `dt_metrics`" in create_db
    for option in (
        "PRECISION 'us'",
        "DURATION 10d",
        "KEEP 36500d",
        "BUFFER 256",
        "COMP 2",
        "CACHEMODEL 'both'",
        "CACHESIZE 64",
        "VGROUPS 4",
        "STT_TRIGGER 2",
        "MINROWS 100",
        "MAXROWS 4096",
        "WAL_LEVEL 2",
        "WAL_FSYNC_PERIOD 3000",
    ):
        assert option in create_db

    expected_point = (
        f"CREATE STABLE IF NOT EXISTS `dt_metrics`."
        f"`{TDENGINE_POINT_HISTORY_STABLE}`"
    )
    assert expected_point in point_stable
    assert "`value_text` VARCHAR(65000)" in point_stable
    assert "`point_code` NCHAR(512)" in point_stable

    expected_dataset = (
        f"CREATE STABLE IF NOT EXISTS `dt_metrics`."
        f"`{TDENGINE_DATASET_RECORDS_STABLE}`"
    )
    assert expected_dataset in dataset_stable
    assert "`row_id` VARCHAR(36) PRIMARY KEY" in dataset_stable
    assert "`payload` VARBINARY(64000)" in dataset_stable
    assert "`table_id` VARCHAR(36)" in dataset_stable

    for bad_name in ("", "dt;DROP DATABASE x", "123db", "dt-metrics"):
        with pytest.raises(ValueError, match="非法的 TDengine 标识符"):
            tier_bootstrap._tdengine_bootstrap_ddl(bad_name)


@pytest.mark.asyncio
async def test_bootstrap_timeseries_tier_dispatches_to_tdengine(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 bootstrap_timeseries_tier 按引擎名分派至 TDengine 自举入口。

    Args: monkeypatch。
    """
    captured: dict[str, object] = {}

    async def fake_bootstrap(
        endpoint: TimeSeriesEndpoint, *, wait_timeout_s: float = 30.0
    ) -> None:
        """记录分派参数以校验调用路由。Args: endpoint, wait_timeout_s。"""
        captured["endpoint"] = endpoint
        captured["wait_timeout_s"] = wait_timeout_s

    monkeypatch.setattr(
        tier_bootstrap, "bootstrap_tdengine_tier", fake_bootstrap
    )
    endpoint = TimeSeriesEndpoint(
        host="tdengine.internal",
        port=6041,
        user="root",
        password="secret",
        database="dt_ts",
    )
    await tier_bootstrap.bootstrap_timeseries_tier(
        "tdengine", endpoint, wait_timeout_s=12.5
    )
    assert captured["endpoint"] == endpoint
    assert captured["wait_timeout_s"] == 12.5


@pytest.mark.asyncio
async def test_bootstrap_timeseries_tier_rejects_unsupported_non_sqlalchemy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未知非 SQLAlchemy 时序引擎在自举阶段显式报错而非静默跳过。

    Args: monkeypatch。
    """

    @dataclass(frozen=True)
    class _UnsupportedTimeSeriesAdapter:
        """模拟未接入自举分支的非 SQLAlchemy 时序引擎适配器。"""

        name: str = "influxdb"
        has_sqlalchemy_engine: bool = False

    monkeypatch.setattr(
        tier_bootstrap,
        "get_timeseries_adapter",
        lambda _engine_name: _UnsupportedTimeSeriesAdapter(),
    )
    endpoint = TimeSeriesEndpoint(
        host="ts.internal",
        port=8086,
        user="root",
        password="secret",
        database="dt_ts",
    )
    with pytest.raises(
        ValueError, match="不支持的非 SQLAlchemy 引擎：influxdb"
    ):
        await tier_bootstrap.bootstrap_timeseries_tier("influxdb", endpoint)


@pytest.mark.asyncio
async def test_bootstrap_tdengine_tier_waits_runs_ddl_and_disposes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证自举使用无库名连接串等待就绪、顺序执行全部 DDL 并释放客户端。

    Args: monkeypatch。
    """
    executed: list[str] = []
    created_dsns: list[str] = []

    class _FakeClient:
        """模拟 TDengine 异步客户端以追踪探测、执行与释放顺序。"""

        def __init__(self, *, dsn: str, profile: PoolProfile) -> None:
            """记录初始化连接串并预置一次短暂不可达探测。Args: dsn, profile。"""
            del profile
            created_dsns.append(dsn)
            self._ping_calls = 0
            self.dispose = AsyncMock()

        async def ping(self) -> bool:
            """首次返回未就绪、第二次返回就绪。"""
            self._ping_calls += 1
            return self._ping_calls >= 2

        async def execute(self, sql: str) -> int:
            """记录执行的 DDL 语句。Args: sql。"""
            executed.append(sql)
            return 0

    holder: list[_FakeClient] = []

    def build_client(*, dsn: str, profile: PoolProfile) -> _FakeClient:
        """构造并保存假客户端实例。Args: dsn, profile。"""
        instance = _FakeClient(dsn=dsn, profile=profile)
        holder.append(instance)
        return instance

    monkeypatch.setattr(tier_bootstrap, "AsyncTdengineClient", build_client)
    monkeypatch.setattr(tier_bootstrap.asyncio, "sleep", AsyncMock())

    endpoint = TimeSeriesEndpoint(
        host="tdengine.internal",
        port=6041,
        user="root",
        password="secret",
        database="dt_ts",
    )
    await tier_bootstrap.bootstrap_tdengine_tier(endpoint, wait_timeout_s=5.0)

    assert created_dsns == ["taosws://root:secret@tdengine.internal:6041"]
    assert len(executed) == 3
    assert "CREATE DATABASE IF NOT EXISTS `dt_ts`" in executed[0]
    assert TDENGINE_POINT_HISTORY_STABLE in executed[1]
    assert TDENGINE_DATASET_RECORDS_STABLE in executed[2]
    holder[0].dispose.assert_awaited_once()


@pytest.mark.asyncio
async def test_bootstrap_tdengine_tier_timeout_disposes_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 TDengine 探测超时抛出运行期异常且必定释放客户端资源。

    Args: monkeypatch。
    """
    dispose = AsyncMock()

    class _UnreachableClient:
        """模拟持续不可达的 TDengine 异步客户端。"""

        def __init__(self, *, dsn: str, profile: PoolProfile) -> None:
            """初始化不可达假客户端。Args: dsn, profile。"""
            del dsn, profile
            self.dispose = dispose

        async def ping(self) -> bool:
            """始终返回不可达状态。"""
            return False

        async def execute(self, sql: str) -> int:
            """不应在未就绪时执行语句。Args: sql。"""
            del sql
            raise AssertionError("未就绪时不应执行 DDL")

    monkeypatch.setattr(
        tier_bootstrap, "AsyncTdengineClient", _UnreachableClient
    )
    endpoint = TimeSeriesEndpoint(
        host="127.0.0.1",
        port=16041,
        user="root",
        password="secret",
        database="dt_ts",
    )
    with pytest.raises(RuntimeError, match="独立时序库未就绪"):
        await tier_bootstrap.bootstrap_tdengine_tier(
            endpoint, wait_timeout_s=0.05
        )
    dispose.assert_awaited_once()


def _column_names(rows: Sequence[dict[str, object]]) -> set[str]:
    """从 DESCRIBE 查询结果提取列名集合。Args: rows。"""
    names: set[str] = set()
    for row in rows:
        field_value = row.get("field") or row.get("Field")
        if isinstance(field_value, str):
            names.add(field_value)
    return names


@pytest.mark.asyncio
async def test_bootstrap_tdengine_idempotent_live_or_offline_smoke(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 TDengine 双次幂等自举、超级表结构与 STMT2 写入（实连容器优先）。

    Args: monkeypatch。
    """
    is_live = _is_local_tdengine_reachable(_LIVE_HOST, _LIVE_PORT)
    if os.getenv("TDENGINE_REQUIRE_LIVE") == "1":
        assert is_live is True

    endpoint = TimeSeriesEndpoint(
        host=_LIVE_HOST,
        port=_LIVE_PORT,
        user=_LIVE_USER,
        password=_LIVE_PASSWORD,
        database=_SMOKE_DATABASE,
    )
    if not is_live:
        executed_offline: list[str] = []

        class _OfflineClient:
            """离线 CI 环境下用于验证双次幂等调用序列的轻量假客户端。"""

            def __init__(self, *, dsn: str, profile: PoolProfile) -> None:
                """初始化离线假客户端。Args: dsn, profile。"""
                del dsn, profile

            async def ping(self) -> bool:
                """返回可达状态。"""
                return True

            async def execute(self, sql: str) -> int:
                """记录自举语句。Args: sql。"""
                executed_offline.append(sql)
                return 0

            async def dispose(self) -> None:
                """空释放操作。"""
                return

        monkeypatch.setattr(
            tier_bootstrap, "AsyncTdengineClient", _OfflineClient
        )
        await tier_bootstrap.bootstrap_tdengine_tier(
            endpoint, wait_timeout_s=1.0
        )
        await tier_bootstrap.bootstrap_tdengine_tier(
            endpoint, wait_timeout_s=1.0
        )
        assert len(executed_offline) == 6
        return

    root_dsn = TdengineAdapter().build_async_url(
        TimeSeriesEndpoint(
            host=_LIVE_HOST,
            port=_LIVE_PORT,
            user=_LIVE_USER,
            password=_LIVE_PASSWORD,
            database="",
        )
    )
    db_dsn = TdengineAdapter().build_async_url(endpoint)
    root_client = AsyncTdengineClient(
        dsn=root_dsn,
        profile=PoolProfile(pool_size=1, statement_timeout_ms=15000),
    )
    db_client = AsyncTdengineClient(
        dsn=db_dsn,
        profile=PoolProfile(pool_size=2, statement_timeout_ms=15000),
    )
    try:
        await root_client.execute(
            f"DROP DATABASE IF EXISTS `{_SMOKE_DATABASE}`"
        )
        await tier_bootstrap.bootstrap_tdengine_tier(
            endpoint, wait_timeout_s=10.0
        )
        await tier_bootstrap.bootstrap_tdengine_tier(
            endpoint, wait_timeout_s=10.0
        )

        stables = await db_client.query("SHOW STABLES")
        stable_names = {
            str(row.get("stable_name") or row.get("name")) for row in stables
        }
        assert TDENGINE_POINT_HISTORY_STABLE in stable_names
        assert TDENGINE_DATASET_RECORDS_STABLE in stable_names

        point_cols = _column_names(
            await db_client.query(f"DESCRIBE `{TDENGINE_POINT_HISTORY_STABLE}`")
        )
        assert {
            "ts",
            "value_num",
            "value_text",
            "quality",
            "source_id",
            "point_code",
        }.issubset(point_cols)

        dataset_cols = _column_names(
            await db_client.query(
                f"DESCRIBE `{TDENGINE_DATASET_RECORDS_STABLE}`"
            )
        )
        assert {
            "ts",
            "row_id",
            "payload",
            "has_overrides",
            "source",
            "created_by",
            "created_by_name",
            "created_at",
            "updated_at",
            "table_id",
        }.issubset(dataset_cols)

        insert_sql = (
            "INSERT INTO ? USING `collect_point_history` "
            "TAGS (?, ?) VALUES (?, ?, ?, ?)"
        )
        batch_one = TdengineStmt2Batch(
            table_name="cph_0123456789abcdef0123456789abcdef",
            tags=(
                TdengineTagParam(
                    "varchar", "11111111-1111-7111-8111-111111111111"
                ),
                TdengineTagParam("nchar", "smoke_temp"),
            ),
            columns=(
                TdengineColumnParam("timestamp_us", (1700000000000001,)),
                TdengineColumnParam("double", (23.5,)),
                TdengineColumnParam("varchar", (None,)),
                TdengineColumnParam("varchar", ("good",)),
            ),
        )
        batch_two = TdengineStmt2Batch(
            table_name="cph_0123456789abcdef0123456789abcdef",
            tags=(
                TdengineTagParam(
                    "varchar", "11111111-1111-7111-8111-111111111111"
                ),
                TdengineTagParam("nchar", "smoke_temp"),
            ),
            columns=(
                TdengineColumnParam("timestamp_us", (1700000000000002,)),
                TdengineColumnParam("double", (24.5,)),
                TdengineColumnParam("varchar", (None,)),
                TdengineColumnParam("varchar", ("good",)),
            ),
        )
        assert await db_client.stmt2_insert(insert_sql, (batch_one,)) == 1
        assert await db_client.stmt2_insert(insert_sql, (batch_two,)) == 1
        rows = await db_client.query(
            "SELECT ts, value_num, quality FROM `collect_point_history` "
            "ORDER BY ts ASC"
        )
        assert len(rows) == 2
        assert rows[0]["value_num"] == 23.5
        assert rows[1]["value_num"] == 24.5
    finally:
        await db_client.dispose()
        await root_client.execute(
            f"DROP DATABASE IF EXISTS `{_SMOKE_DATABASE}`"
        )
        await root_client.dispose()
