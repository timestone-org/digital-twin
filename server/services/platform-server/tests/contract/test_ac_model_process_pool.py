"""验证训练与推理入口的独立导入、隔离执行与旧工件兼容性。"""

import io
import pickle
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from functools import partial
from multiprocessing import get_context

import pytest
from integration.legacy_hvac.training import (
    MIN_SAMPLES,
    InsufficientSamples,
    train,
)

from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
)
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)

# 待验证独立导入的模块入口
COLD_IMPORT_MODULES = (
    "platform_server.apps.modeling.services.node_task",
    "platform_server.apps.hvac.modeling.features",
    "platform_server.apps.modeling.services.inference_task",
)
# 旧工件兼容的模块路径
LEGACY_MODULE = "platform_server.apps.hvac.services.ac_startup_frames"
TZ = "Asia/Shanghai"  # 测试用时区
HALF_LIFE_DAYS = 30.0  # 测试用衰减半衰期
POOL_TIMEOUT_S = 180.0  # 隔离执行超时秒数


def units() -> list[RoomUnit]:
    """构造两台带温度达标范围的测试机组。"""
    band = MetricBand(lower=Decimal("18"), upper=Decimal("26"))
    return [
        RoomUnit(serial=serial, bands={METRIC_WORKSHOP_TEMP: band})
        for serial in ("A", "B")
    ]


def samples() -> list[EpisodeSample]:
    """构造满足最小样本量且包含零与非零时长的事件样本。"""
    base = datetime(2026, 1, 5, tzinfo=UTC)
    return [
        EpisodeSample(
            conditions=StartConditions(
                started_at=base + timedelta(hours=at),
                running_set=("A",) if at % 2 else ("A", "B"),
                idle_minutes=at % 7,
                readings={
                    serial: {
                        METRIC_WORKSHOP_TEMP: 25.0 + at % 5,
                        METRIC_WORKSHOP_HUMIDITY: 50.0 + at % 3,
                        METRIC_FAN_FREQUENCY: 40.0,
                    }
                    for serial in ("A", "B")
                },
            ),
            duration_minutes=max(0, at % 5 - 1) * 4,
        )
        for at in range(MIN_SAMPLES)
    ]


@pytest.mark.parametrize("module", COLD_IMPORT_MODULES)
def test_the_training_entry_imports_in_a_bare_interpreter(module: str) -> None:
    """验证入口模块可在全新解释器中独立导入。Args: module。"""
    done = subprocess.run(  # noqa: S603  # 参数全是本文件字面量
        [sys.executable, "-c", f"import {module}"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr


def test_training_runs_through_a_real_spawned_process_pool() -> None:
    """验证训练任务可在独立执行环境中完成并返回产物。"""
    fitted = partial(
        train,
        samples(),
        units=units(),
        timezone=TZ,
        half_life_days=HALF_LIFE_DAYS,
    )
    with ProcessPoolExecutor(
        max_workers=1, mp_context=get_context("spawn")
    ) as pool:
        trained = pool.submit(fitted).result(timeout=POOL_TIMEOUT_S)
    assert trained.sample_count == MIN_SAMPLES
    assert trained.artifact.payload
    assert trained.oof


@pytest.mark.parametrize("is_filtered", [False, True], ids=["short", "curated"])
def test_a_refusal_survives_the_trip_back_from_the_subprocess(
    is_filtered: bool,
) -> None:
    """验证样本不足时的拒训异常与原因可跨边界原样返回。Args: is_filtered。"""
    rows = samples()
    if is_filtered:
        rows[-1] = replace(rows[-1], duration_minutes=61)
    else:
        rows = rows[: MIN_SAMPLES - 1]
    fitted = partial(
        train,
        rows,
        units=units(),
        timezone=TZ,
        half_life_days=HALF_LIFE_DAYS,
    )
    with (
        ProcessPoolExecutor(
            max_workers=1, mp_context=get_context("spawn")
        ) as pool,
        pytest.raises(InsufficientSamples) as caught,
    ):
        pool.submit(fitted).result(timeout=POOL_TIMEOUT_S)
    assert caught.value.got == MIN_SAMPLES - 1
    assert caught.value.overlong_episode_count == int(is_filtered)
    assert str(caught.value).count("可用事件只有") == 1


def test_stored_artifacts_still_resolve_the_legacy_unit_path() -> None:
    """验证旧工件类路径仍可解析为当前领域类型。"""
    reader = pickle.Unpickler(io.BytesIO(b""))  # noqa: S301  # 仅验证类路径解析
    assert reader.find_class(LEGACY_MODULE, "RoomUnit") is RoomUnit
    assert reader.find_class(LEGACY_MODULE, "MetricBand") is MetricBand
