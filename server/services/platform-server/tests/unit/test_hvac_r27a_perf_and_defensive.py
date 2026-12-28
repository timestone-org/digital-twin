"""验证 R27a 批量元数据探测、工作流校验上下文、快照指纹与防御收敛契约。"""

import hashlib
import json
import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import DependencyUnavailable
from lib.web import CursorParams
from platform_server.apps.hvac import (
    datasets,
    models,
    publications,
    rooms,
    schemas,
)
from platform_server.apps.hvac import errors as err
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    StartConditions,
    feature_names,
)
from platform_server.apps.hvac.schemas import (
    ac_configuration,
    ac_model_maintenance,
)
from platform_server.apps.hvac.schemas import ac_workflow_binding as wfb
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services import (
    ac_live_readings,
    ac_model_predictor,
    ac_publication_service,
    ac_publish_service,
    ac_reading_service,
    ac_room_configuration,
    ac_shutdown_extract,
    ac_shutdown_loss,
    ac_shutdown_rules,
    ac_shutdown_service,
    ac_source_reader,
    ac_startup_extract,
    ac_startup_rules,
    ac_startup_service,
    ac_startup_shards,
    ac_startup_windows,
    ac_workflow,
    ac_workflow_samples,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

TZ = "Asia/Shanghai"  # 单测业务时区
ROOM_ID = uuid.UUID("00000000-0000-7000-8000-000000000271")  # 单测房间标识
MODEL_ID = uuid.UUID("00000000-0000-7000-8000-000000000272")  # 单测模型标识
NOW = datetime(2026, 8, 12, 2, 0, tzinfo=UTC)  # 单测基准 UTC 时刻
T_KEY = rooms.METRIC_WORKSHOP_TEMP  # 温度指标键
H_KEY = rooms.METRIC_WORKSHOP_HUMIDITY  # 湿度指标键
F_KEY = rooms.METRIC_FAN_FREQUENCY  # 频率指标键
BASE_COLS: dict[str, str] = {  # 单测基础外部视图列结构
    "CT": "datetime",
    **dict.fromkeys(datasets.RAW_MINUTE_METRIC_KEYS, "float"),
}


@dataclass
class RecordingSqlSource:
    """记录元数据与查询调用明细的只读外库替身。"""

    columns: dict[str, dict[str, str]]
    rows: dict[str, list[dict[str, object]]] | None = None
    describe_calls: list[list[str]] = field(default_factory=list[list[str]])
    failure: Exception | None = None

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """按目标对象返回预设结果行。Args: sql, params。"""
        _ = params
        if self.failure is not None:
            raise self.failure
        for name, items in (self.rows or {}).items():
            if f"[{name}]" in sql:
                return list(items)
        return []

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """记录单次批量元数据探测参数并返回预设列映射。Args: object_names。"""
        self.describe_calls.append(list(object_names))
        if self.failure is not None:
            raise self.failure
        wanted = {n.lower() for n in object_names}
        return {
            n: dict(c) for n, c in self.columns.items() if n.lower() in wanted
        }


@dataclass(frozen=True)
class _StubSessions:
    """返回指定会话对象的轻量会话工厂替身。"""

    _session: AsyncSession

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供异步会话上下文。"""
        yield self._session


def _unit(serial: str, *, has_winter: bool = False) -> rooms.RoomUnit:
    """构造带达标范围的测试机组。Args: serial, has_winter。"""
    band = rooms.MetricBand
    bands = {
        T_KEY: band(Decimal(18), Decimal(26)),
        H_KEY: band(Decimal(40), None),
    }
    if not has_winter:
        return rooms.RoomUnit(serial, bands)
    winter_bands = {
        T_KEY: band(Decimal("16.50"), Decimal("24.50")),
        H_KEY: band(None, Decimal("65.00")),
    }
    return rooms.RoomUnit(
        serial,
        bands,
        winter_period=WinterPeriod("11-15", "03-15"),
        winter_bands=winter_bands,
    )


def _config(
    serials: Sequence[str] = ("K01", "K02"),
    *,
    objects: Mapping[str, str] | None = None,
    has_winter: bool = False,
) -> ac_room_configuration.RoomConfiguration:
    """构造测试用房间配置对象。Args: serials, objects, has_winter。"""
    rules = ac_startup_rules.ExtractionRules()
    mapping = objects or {s: f"KT_{s}" for s in serials}
    units = tuple(
        ac_room_configuration.BoundUnit(
            _unit(s, has_winter=has_winter), mapping[s]
        )
        for s in serials
    )
    return ac_room_configuration.RoomConfiguration(
        units, tuple(serials), TZ, rules.fingerprint(), rules
    )


def _model(sets: list[list[str]]) -> models.AcModel:
    """构造测试用双向预测空调模型。Args: sets。"""
    return models.AcModel(
        id=MODEL_ID,
        room_id=ROOM_ID,
        name="m",
        serving_sets=sets,
        status="ready",
        prediction_mode="both",
    )


def _reg(
    kind: wfb.WorkflowKind,
    fp: str,
    *,
    serial: str | None = None,
    running_set: tuple[str, ...] | None = None,
    input_mode: str = "snapshot",
    window: str | None = None,
    cols: tuple[str, ...] = ("mean_temp", "mean_humidity"),
) -> FrozenRegression:
    """构造测试用冻结回归版本。

    Args: kind, fp, serial, running_set, input_mode, window, cols。
    """
    target_key = (
        "duration_minutes" if kind == "hvac_startup" else "loss_minutes"
    )
    src: dict[str, object] = {
        "kind": kind,
        "room_id": str(ROOM_ID),
        "serial": serial,
        "running_set": list(running_set) if running_set is not None else None,
        "configuration_fingerprint": fp,
        "feature_version": FEATURE_VERSION,
        "input_mode": input_mode,
        **({"readings_window": window} if window is not None else {}),
    }
    serving: dict[str, object] = {"hvac_source": src, "steps": []}
    return FrozenRegression(
        uuid.uuid4(),
        f"v-{kind}",
        1,
        target_key,
        cols,
        serving,
        None,
        uuid.uuid4(),
        1.0,
        1.5,
        NOW,
        uuid.uuid4(),
    )


def _sessions() -> Sessions:
    """返回基于空替身会话的会话工厂。"""
    return cast(Sessions, _StubSessions(cast(AsyncSession, MagicMock())))


async def test_describe_many_and_batch_metadata_probing() -> None:
    """验证批量列探测去重、无跨请求缓存及窗口/开机前样本单次批量探测。"""
    src = RecordingSqlSource({"KT_Shared": dict(BASE_COLS)})
    reader = ac_source_reader.AcSourceReader(source=src, timezone=TZ)
    assert (await reader.describe_many([]), src.describe_calls) == ({}, [])
    first = await reader.describe_many(["KT_Shared", "kt_shared", "KT_Missing"])
    assert (src.describe_calls, first) == (
        [["KT_Shared", "KT_Missing"]],
        {"kt_shared": dict(BASE_COLS), "kt_missing": {}},
    )
    src.columns["KT_Shared"]["outdoor_temp"] = "float"
    assert "outdoor_temp" in await reader.describe("KT_Shared")
    assert len(src.describe_calls) == 2
    src.failure = DependencyUnavailable("ems down")
    with pytest.raises(err.SourceUnavailable):
        await reader.describe_many(["KT_Shared"])

    base_row: dict[str, object] = {
        "started_at": datetime.fromisoformat("2026-08-12T10:00:00"),
        "CT": datetime.fromisoformat("2026-08-12T09:59:00"),
        T_KEY: 24.0,
        H_KEY: 55.0,
        F_KEY: 0.0,
    }
    cols = {
        "KT_Shared": dict(BASE_COLS),
        "KT_Out": {**BASE_COLS, "outdoor_temp": "float"},
    }
    rows = {
        "KT_Shared": [base_row],
        "KT_Out": [{**base_row, "outdoor_temp": 30.0}],
    }
    batch_src = RecordingSqlSource(cols, rows)
    batch_reader = ac_source_reader.AcSourceReader(
        source=batch_src, timezone=TZ
    )
    objs = {"K01": "KT_Shared", "K02": "KT_Shared", "K03": "KT_Out"}
    room = _config(("K01", "K02", "K03"), objects=objs)
    wins = await ac_startup_windows.startup_windows(
        batch_reader, room.units, [NOW]
    )
    assert (NOW in wins, batch_src.describe_calls) == (
        True,
        [["KT_Shared", "KT_Out"]],
    )
    batch_src.describe_calls.clear()
    loaded = await ac_workflow_samples.load_prestart_samples(
        batch_reader, room, [(StartConditions(NOW, ("K01",), 10, {}), 12)]
    )
    assert batch_src.describe_calls == [["KT_Shared", "KT_Out"]]
    assert set(loaded[0][0].readings) == {"K01", "K02", "K03"}
    assert loaded[0][0].raw_readings is not None
    assert loaded[0][0].raw_readings["K03"]["outdoor_temp"] == 30.0


async def test_fetch_live_batches_metadata_and_parses_latest_row_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证实时读数单次探测共享视图且最新样本仅解析一次。Args: monkeypatch。"""
    lr = ac_live_readings
    outdoor = {
        **BASE_COLS,
        "outdoor_temp": "float",
        "outdoor_humidity": "float",
    }
    ct = datetime.fromisoformat("2026-08-12T09:58:00")
    usable: dict[str, object] = {
        "CT": ct,
        T_KEY: 23.5,
        H_KEY: 55.0,
        F_KEY: 32.0,
        "outdoor_temp": 31.0,
    }
    zeroed: dict[str, object] = {
        "CT": ct + timedelta(minutes=1),
        T_KEY: 0.0,
        H_KEY: 0.0,
        F_KEY: 0.0,
    }
    objs = {"K01": "KT_Shared", "K02": "KT_Shared", "K03": "KT_Out"}
    src = RecordingSqlSource(
        {"KT_Shared": dict(BASE_COLS), "KT_Out": outdoor},
        {"KT_Shared": [usable, zeroed], "KT_Out": [usable]},
    )
    reader = ac_source_reader.AcSourceReader(source=src, timezone=TZ)
    room = _config(("K01", "K02", "K03"), objects=objs)
    spy = MagicMock(wraps=lr.numeric_values)
    monkeypatch.setattr(lr, "numeric_values", spy)

    live = await lr.fetch_live(reader, room.units, at=NOW)
    assert src.describe_calls == [["KT_Shared", "KT_Out"]]
    assert live.units[0].raw_values is not None
    assert (
        live.units[0].readings.workshop_temp_avg,
        live.units[0].raw_values.workshop_temp_avg,
        live.units[2].readings.outdoor_temp,
        spy.call_count,
    ) == (23.5, 0.0, 31.0, 5)
    assert "outdoor_temp" in await lr.observation_columns(reader, "KT_Out")
    empty = await lr.fetch_live(
        reader, [ac_room_configuration.BoundUnit(_unit("K09"), "KT_E")], at=NOW
    )
    assert empty.units[0].sampled_at is None

    row = ac_source_reader.SourceRow
    spike = row(NOW, {T_KEY: 250.0, H_KEY: 52.0, F_KEY: float("nan")})
    orig, cleaned = lr.original_values(spike), lr.raw_readings(spike)
    assert (orig[T_KEY], orig[F_KEY], cleaned[T_KEY], cleaned[H_KEY]) == (
        250.0,
        None,
        None,
        52.0,
    )
    zrow = row(NOW, {T_KEY: 0.0, H_KEY: 0.0, F_KEY: 0.0})
    assert (lr.raw_readings(zrow), lr._last_usable([zrow])) == ({}, None)
    assert lr._last_usable([spike]) is not None


async def test_workflow_validation_context_reuses_fingerprint_and_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证工作流校验在单请求内仅算一次指纹并缓存列集。Args: monkeypatch。"""
    wf, room = ac_workflow, _config(("K01", "K02"))
    fp, model = room.fingerprint(), _model([["K01"], ["K01", "K02"]])
    v1, v2 = _reg("hvac_startup", fp), _reg("hvac_shutdown_loss", fp)
    v3 = _reg(
        "hvac_shutdown_loss",
        fp,
        serial="K01",
        input_mode="trend_5m",
        cols=("mean_temp", "room_temp_slope_5m"),
    )
    v_bad = _reg("hvac_startup", fp, input_mode="trend_5m")

    fp_spy, fn_spy = MagicMock(return_value=fp), MagicMock(wraps=feature_names)
    bind = wfb.AcWorkflowBindingIn
    items = [
        bind(kind="hvac_startup", model_version_id=v1.id),
        bind(kind="hvac_shutdown_loss", model_version_id=v2.id),
        bind(kind="hvac_shutdown_loss", serial="K01", model_version_id=v3.id),
    ]

    async def fake_cands(
        _s: AsyncSession, _k: str, _sc: Mapping[str, object]
    ) -> AsyncIterator[FrozenRegression]:
        """按顺序产出多条候选回归版本。Args: _s, _k, _sc。"""
        for row in (v1, v2, v3, v_bad):
            yield row

    by_id = {v.id: v for v in (v1, v2, v3)}
    for tgt, name, value in (
        (ac_room_configuration.RoomConfiguration, "fingerprint", fp_spy),
        (wf, "feature_names", fn_spy),
        (wf.ac_model_crud, "get", AsyncMock(return_value=model)),
        (wf.ac_model_crud, "lock", AsyncMock(return_value=model)),
        (wf, "load_configuration", AsyncMock(return_value=room)),
        (wf, "regressions_for_scope", fake_cands),
        (wf, "_bindings", AsyncMock(return_value=items)),
        (wf, "regressions_by_id", AsyncMock(return_value=by_id)),
        (wf, "lock_regressions", AsyncMock()),
        (wf.workflow_binding, "replace", AsyncMock()),
    ):
        monkeypatch.setattr(tgt, name, value)

    sess = cast(AsyncSession, MagicMock())
    found = await wf.list_candidates(sess, MODEL_ID, TZ)
    assert [i.model_version_id for i in found] == [v1.id, v2.id, v3.id]
    assert (fp_spy.call_count, fn_spy.call_count) == (1, 3)

    fp_spy.reset_mock()
    listed = await wf.list_bindings(
        sess, MODEL_ID, TZ, should_show_metadata=True
    )
    assert all(
        e.assessment is not None and e.assessment.is_eligible for e in listed
    )
    assert (len(listed), fp_spy.call_count) == (3, 1)

    fp_spy.reset_mock()
    targets = await wf.load_targets(sess, MODEL_ID, TZ, model=model)
    assert targets is not None
    assert (len(targets.targets), fp_spy.call_count) == (3, 1)

    fp_spy.reset_mock()
    bins = wfb.AcWorkflowBindingsIn
    empty = await wf.save_bindings(
        sess, MODEL_ID, bins(bindings=[]), timezone=TZ, actor="a"
    )
    assert (empty, fp_spy.call_count) == ([], 0)
    saved = await wf.save_bindings(
        sess, MODEL_ID, bins(bindings=items[:2]), timezone=TZ, actor="a"
    )
    assert (len(saved), fp_spy.call_count) == (2, 1)

    context = wf._ValidationContext.from_configuration(room, fingerprint=fp)
    fn_spy.reset_mock()
    c1 = context.allowed_columns("hvac_startup", "snapshot")
    c2 = context.allowed_columns("hvac_startup", "snapshot")
    assert (c1 is c2, fn_spy.call_count) == (True, 1)
    with pytest.raises(err.ModelConfigInvalid, match="五分钟趋势"):
        context.allowed_columns("hvac_startup", "trend_5m")


async def test_adopt_version_and_rebuild_compute_snapshot_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证版本采用与重算建批均仅序列化一次房间配置快照。Args: monkeypatch。"""
    wf, ss, room = ac_workflow, ac_startup_service, _config(("K01",))
    expected_snap, expected_fp = room.snapshot_and_fingerprint()
    model, ver = _model([["K01"]]), _reg("hvac_shutdown_loss", expected_fp)
    cls = ac_room_configuration.RoomConfiguration
    orig_snap, calls = cls.snapshot, [0]

    def wrapped(
        self: ac_room_configuration.RoomConfiguration,
    ) -> dict[str, object]:
        """递增快照计数并转发给原方法。Args: self。"""
        calls[0] += 1
        return orig_snap(self)

    for target, name, value in (
        (cls, "snapshot", wrapped),
        (wf, "lock_regressions", AsyncMock()),
        (wf, "regressions_by_id", AsyncMock(return_value={ver.id: ver})),
        (ss.room_crud, "require_and_lock", AsyncMock()),
        (
            ss.ac_startup_batch_crud,
            "find_running",
            AsyncMock(return_value=None),
        ),
        (ss, "load_configuration", AsyncMock(return_value=room)),
        (ss.ac_startup_shard_crud, "seed", AsyncMock()),
        (ss.ac_dispatch, "stage_dispatch", MagicMock()),
        (ss, "commit_before_receipt", AsyncMock()),
    ):
        monkeypatch.setattr(target, name, value)

    sess = cast(AsyncSession, MagicMock())
    sess.merge, sess.add, sess.flush = AsyncMock(), MagicMock(), AsyncMock()
    adopted = await wf.adopt_version(sess, model, ver.id, room, "alice")
    assert (adopted.model_version_id, calls[0]) == (ver.id, 1)
    assert model.configuration_snapshot == expected_snap
    calls[0] = 0
    plan = await ss.request_rebuild(
        sess,
        room_id=ROOM_ID,
        window=schemas.TimeWindow(NOW, NOW + timedelta(days=1)),
        rules=ac_startup_rules.ExtractionRules(),
        timezone=TZ,
    )
    assert (calls[0], plan.batch.params_fingerprint) == (1, expected_fp)


def test_snapshot_and_fingerprint_byte_parity_with_legacy_roundtrip() -> None:
    """验证房间快照与关机快照指纹与既有往返实现逐字节完全等价。"""
    room = _config(("K01", "K02"), has_winter=True)
    sr = ac_shutdown_rules
    rules = sr.ShutdownExtractionRules(480, 5)
    snap_cls = ac_configuration.RoomConfigurationSnapshot
    legacy_room = snap_cls(
        units=[ac_room_configuration.unit_snapshot(b) for b in room.units],
        members=list(room.members),
        timezone=room.timezone,
        rules_fingerprint=room.rules_fingerprint,
        rules=asdict(room.rules),
    ).model_dump(mode="json")

    def canon(data: Mapping[str, object]) -> tuple[str, str]:
        """计算规范化 JSON 及其摘要。Args: data。"""
        raw = json.dumps(data, sort_keys=True, separators=(",", ":"))
        return raw, hashlib.sha256(raw.encode()).hexdigest()

    room_json, room_fp = canon(legacy_room)
    snap, fp = room.snapshot_and_fingerprint()
    assert (canon(snap), fp, room.fingerprint()) == (
        (room_json, room_fp),
        room_fp,
        room_fp,
    )

    legacy_stop = snap_cls(
        units=snap_cls.model_validate(room.snapshot()).units,
        members=list(room.members),
        timezone=room.timezone,
        rules_fingerprint=rules.fingerprint(),
        rules=asdict(rules),
    ).model_dump(mode="json")
    stop_json, stop_fp = canon(legacy_stop)
    s_snap, s_fp = sr.shutdown_snapshot_and_fingerprint(room, rules)
    assert (canon(s_snap), s_fp, sr.shutdown_fingerprint(room, rules)) == (
        (stop_json, stop_fp),
        stop_fp,
        stop_fp,
    )
    assert sr.shutdown_snapshot(room, rules) == legacy_stop
    batch = ac_shutdown_service._new_shutdown_batch(
        ROOM_ID,
        room,
        schemas.TimeWindow(NOW, NOW + timedelta(days=1)),
        rules,
        1,
    )
    assert (batch.params_fingerprint, batch.configuration_snapshot) == (
        stop_fp,
        legacy_stop,
    )


async def test_shutdown_loss_checks_target_and_trend_once_per_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证停机失标试算与实时预测只查询目标一次。Args: monkeypatch。"""
    sl, wt = ac_shutdown_loss, ac_workflow.WorkflowTargets
    room = _config(("K01",))
    fp = room.fingerprint()
    t_ver = _reg(
        "hvac_shutdown_loss",
        fp,
        input_mode="trend_5m",
        cols=("mean_temp", "room_temp_slope_5m"),
    )
    s_ver = _reg("hvac_shutdown_loss", fp, input_mode="snapshot")
    reader = ac_source_reader.AcSourceReader(
        source=RecordingSqlSource({}), timezone=TZ
    )
    inf = MagicMock(spec=ac_workflow.WorkflowInference)
    inf.estimate = AsyncMock(return_value=14.0)
    sessions = _sessions()

    orig_fg, fg_calls = wt.for_group, [0]

    def tracked_fg(
        self: ac_workflow.WorkflowTargets,
        kind: wfb.WorkflowKind,
        serials: list[str],
    ) -> FrozenRegression | None:
        """记录目标查询次数并转发给原方法。Args: self, kind, serials。"""
        fg_calls[0] += 1
        return orig_fg(self, kind, serials)

    vals = schemas.LiveReadingValuesOut(
        workshop_temp_avg=22.0,
        workshop_humidity_avg=50.0,
        fresh_air_temp=None,
        fresh_air_humidity=None,
        chilled_water_supply_temp=None,
    )
    live = schemas.LiveReadingsOut(
        as_of=NOW,
        lookback_minutes=15,
        units=[
            schemas.LiveUnitReadingOut(
                serial="K01", sampled_at=NOW, is_running=True, readings=vals
            )
        ],
    )
    for tgt, name, value in (
        (wt, "for_group", tracked_fg),
        (wt, "needs_loss_trend", MagicMock(side_effect=AssertionError("禁止"))),
        (sl, "read_live_trend", AsyncMock(return_value=(0.1, -0.2))),
        (sl, "fetch_live", AsyncMock(return_value=live)),
    ):
        monkeypatch.setattr(tgt, name, value)

    def req(
        celsius: float | None,
    ) -> ac_model_maintenance.ShutdownLossPredictIn:
        """构造停机试算入参。Args: celsius。"""
        rd = (
            {
                "K01": schemas.PredictReadingsIn(
                    workshop_temp_avg=celsius, workshop_humidity_avg=50.0
                )
            }
            if celsius is not None
            else None
        )
        return ac_model_maintenance.ShutdownLossPredictIn(
            running_set=["K01"], at=NOW, readings=rd
        )

    t_trend = wt(room, {("hvac_shutdown_loss", ()): t_ver})
    t_snap = wt(room, {("hvac_shutdown_loss", ()): s_ver})
    trial_mock = AsyncMock(return_value=t_trend)
    monkeypatch.setattr(sl, "shutdown_trial_targets", trial_mock)

    cases = [
        (t_trend, 22.0, ("workflow_unavailable", True, None)),
        (t_trend, 30.0, ("predicted", False, 0)),
        (wt(room, {}), 22.0, ("workflow_unavailable", False, None)),
        (t_snap, None, ("predicted", False, 14.0)),
    ]
    for bound_targets, celsius, expected in cases:
        fg_calls[0] = 0
        trial_mock.return_value = bound_targets
        out = await sl.predict(sessions, reader, MODEL_ID, req(celsius), inf)
        actual = (
            out.status,
            out.is_trend_unavailable,
            out.predicted_loss_minutes,
        )
        assert (actual, fg_calls[0]) == (expected, 1)

    fg_calls[0] = 0
    got_live = await sl.predict_live(
        sessions, MODEL_ID, live, reader=reader, inference=inf, targets=t_trend
    )
    assert (got_live, fg_calls[0]) == (14.0, 1)


async def test_recommend_caches_prepared_readings_and_keeps_unknown_unit_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证组合推荐复用读数缓存且拦截未知机组。Args: monkeypatch。"""
    pr, wt = ac_model_predictor, ac_workflow.WorkflowTargets
    room = _config(("K01", "K02", "K03", "K04"))
    fp = room.fingerprint()
    v_def = _reg("hvac_startup", fp)
    v_pre = _reg(
        "hvac_startup", fp, running_set=("K01",), window="preceding_minute"
    )
    targets = wt(
        room, {("hvac_startup", ()): v_def, ("hvac_startup", ("K01",)): v_pre}
    )
    inf = MagicMock(spec=ac_workflow.WorkflowInference)
    inf.reader, inf.estimate = None, AsyncMock(return_value=12.0)

    spy = MagicMock(wraps=pr._build_prepared_readings)
    monkeypatch.setattr(pr, "_build_prepared_readings", spy)
    readings = {
        "K01": schemas.PredictReadingsIn(
            sampled_at=NOW - timedelta(seconds=30),
            workshop_temp_avg=25.0,
            workshop_humidity_avg=55.0,
        )
    }
    payload = schemas.RecommendIn(
        at=NOW, comparison_units=["K01", "K02", "K03", "K04"], readings=readings
    )
    sets = [["K01"], ["K01", "K02"]]
    mixed = await pr.recommend_with_targets(
        targets, sets, "startup", payload, timezone=TZ, inference=inf
    )
    assert (len(mixed.entries), spy.call_count) == (15, 2)

    spy.reset_mock()
    uni_t = wt(room, {("hvac_startup", ()): v_def})
    uni = await pr.recommend_with_targets(
        uni_t, sets, "startup", payload, timezone=TZ, inference=inf
    )
    assert (len(uni.entries), spy.call_count) == (15, 1)

    with pytest.raises(err.ModelConfigInvalid, match="未知机组"):
        await pr.recommend_with_targets(
            uni_t,
            [["K01", "K99"]],
            "startup",
            schemas.RecommendIn(at=NOW, readings=readings),
            timezone=TZ,
            inference=inf,
        )

    sessions = _sessions()
    monkeypatch.setattr(
        pr, "_serving_context", AsyncMock(return_value=(uni_t, [["K01"]]))
    )

    bad_in = schemas.PredictIn(running_set=["K99"], at=NOW, readings=readings)
    with pytest.raises(err.ModelConfigInvalid, match="未知机组"):
        await pr.predict_with_workflow(
            sessions, MODEL_ID, bad_in, timezone=TZ, inference=inf
        )
    ok_in = schemas.PredictIn(running_set=["K01"], at=NOW, readings=readings)
    ok = await pr.predict_with_workflow(
        sessions, MODEL_ID, ok_in, timezone=TZ, inference=inf
    )
    assert ok.p50 == 12.0


async def test_raw_minute_constants_and_publish_service_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原始指标键常量复用及发布计划集合提升。Args: monkeypatch。"""
    rs, ps = ac_reading_service, ac_publish_service
    keys = datasets.RAW_MINUTE_METRIC_KEYS
    assert tuple(m.key for m in datasets.RAW_MINUTE_METRICS) == keys
    assert frozenset(keys) == datasets.RAW_MINUTE_METRIC_KEY_SET

    monkeypatch.setattr(
        rs, "require_dataset", MagicMock(side_effect=AssertionError("禁止重查"))
    )
    assert rs.validated_metrics("workshop_temp_avg, fan_frequency") == (
        "workshop_temp_avg",
        "fan_frequency",
    )
    with pytest.raises(err.MetricUnknown):
        rs.validated_metrics("unknown_metric")

    monkeypatch.setattr(
        rs,
        "require_binding",
        AsyncMock(return_value=models.AcDataBinding(source_object="KT_K01")),
    )
    reader = MagicMock(spec=ac_source_reader.AcSourceReader)
    reader.timezone, reader.fetch_samples = TZ, AsyncMock(return_value=[])
    sessions = _sessions()
    end = NOW + timedelta(hours=1)
    page = await rs.list_raw_samples(
        sessions,
        reader,
        ac_unit_id=uuid.uuid4(),
        window=schemas.TimeWindow(NOW, end),
        cursor=CursorParams(limit=10, after=None),
    )
    assert page.items == []
    assert reader.fetch_samples.await_args is not None
    assert reader.fetch_samples.await_args.kwargs["columns"] == keys

    room = _config(("K01",))
    win = ac_startup_shards.ExtractRange(NOW, end, NOW, end)
    await ac_startup_extract.extract_window(
        ac_startup_extract.ExtractionContext(
            reader, ac_startup_rules.ExtractionRules(), 100, room
        ),
        window=win,
    )
    assert reader.fetch_samples.await_args.kwargs["columns"] == keys
    await ac_shutdown_extract.extract_shutdown_window(
        ac_shutdown_extract.ShutdownExtractionContext(
            reader, ac_shutdown_rules.ShutdownExtractionRules(), 100, room
        ),
        window=win,
    )
    assert reader.fetch_samples.await_args.kwargs["columns"] == keys
    assert not hasattr(ps, "_conditions")
    b1, b2, sb = (
        models.AcModelSetBinding(
            model_id=MODEL_ID, set_key=k, node_id=uuid.uuid4(), identifier=i
        )
        for k, i in (("K01", "k01"), ("K02", "k02"), ("", "loss"))
    )
    inst = uuid.uuid4()
    pub, unbound = (
        models.AcModelPublication(
            model_id=MODEL_ID,
            opcua_instance_id=inst,
            recommendation_node_id=rid,
            recommendation_identifier="rec" if rid else None,
            is_enabled=True,
        )
        for rid in (uuid.uuid4(), None)
    )
    view = ac_publication_service.PublicationView(
        pub, [b1, b2], ("K01",), ROOM_ID
    )
    entry = ac_model_predictor.RecommendEntry(
        ("K01",), "K01", None, None, 18.5, None, False, True
    )
    rec = ac_model_predictor.RecommendResult([entry], NOW, TZ)
    assert [(i.set_key, i.value) for i in ps._normal(view, rec)] == [
        (None, "K01"),
        ("K01", 18.5),
    ]
    assert [
        (i.set_key, i.value) for i in ps._degraded(view, reason="断连")
    ] == [
        (None, f"{publications.NO_PREDICTION_PREFIX}断连"),
        ("K01", publications.NO_PREDICTION),
    ]
    stop_only = ac_publication_service.PublicationView(
        unbound, [], (), ROOM_ID, shutdown_binding=sb
    )
    assert ps._degraded(stop_only, reason="x") == ()
    with pytest.raises(err.PublicationBindingInvalid):
        ps._region_item(replace(view, publication=unbound), "K01")
