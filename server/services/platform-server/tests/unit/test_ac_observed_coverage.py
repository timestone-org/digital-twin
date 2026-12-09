"""额外组合样本门槛仅由原训练窗内的有效开机决定。"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
)
from platform_server.apps.hvac.modeling.training import MIN_SAMPLES
from platform_server.apps.hvac.models import AcModel, AcStartupBatch
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services.ac_observed_coverage import (
    training_window_counts,
)
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
)
from platform_server.apps.hvac.startups import BATCH_STATUS_READY

START = datetime(2026, 1, 1, tzinfo=UTC)
END = START + timedelta(days=1)
UNITS = [RoomUnit("A", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))})]


def _model() -> AcModel:
    return AcModel(
        id=uuid4(),
        window_start=START,
        window_end=END,
        trained_at=END + timedelta(hours=1),
        batch_fingerprint="room",
        batch_logic_version=4,
        sample_count=MIN_SAMPLES,
    )


def _batch() -> AcStartupBatch:
    return AcStartupBatch(
        id=uuid4(),
        window_start=START,
        window_end=END + timedelta(days=1),
        created_at=START,
        params_fingerprint="room",
        logic_version=4,
        status=BATCH_STATUS_READY,
    )


def _event(at: datetime, minutes: int = 12) -> EpisodeSample:
    return EpisodeSample(
        StartConditions(at, ("A",), None, {"A": {METRIC_WORKSHOP_TEMP: 30.0}}),
        minutes,
    )


def test_daily_extension_keeps_only_original_curated_training_events() -> None:
    model, batch = _model(), _batch()
    rows = [_event(START + timedelta(minutes=i)) for i in range(MIN_SAMPLES)]
    rows += [
        _event(START - timedelta(minutes=1)),
        _event(END),
        _event(END + timedelta(minutes=1)),
        _event(START + timedelta(hours=2), 90),
    ]
    for batch.window_end in (END, END + timedelta(days=2)):
        assert training_window_counts(model, batch, rows, UNITS, "UTC") == {
            "A": MIN_SAMPLES
        }
    model.sample_count = MIN_SAMPLES - 1
    assert training_window_counts(model, batch, rows[1:], UNITS, "UTC") == {
        "A": MIN_SAMPLES - 1
    }


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("window_start", START - timedelta(days=1)),
        ("window_end", END - timedelta(minutes=1)),
        ("created_at", END + timedelta(days=1)),
        ("logic_version", 9),
        ("params_fingerprint", "changed"),
        ("status", "running"),
    ],
)
def test_changed_training_evidence_is_rejected(
    field: str, value: object
) -> None:
    model, batch = _model(), _batch()
    setattr(batch, field, value)
    with pytest.raises(TrainingRejected, match="批次"):
        training_window_counts(model, batch, [], UNITS, "UTC")


def test_changed_training_sample_count_is_rejected() -> None:
    with pytest.raises(TrainingRejected, match="样本数"):
        training_window_counts(_model(), _batch(), [], UNITS, "UTC")
