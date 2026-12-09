"""默认训练工作流与原生开机模型的可重复兼容性检查。"""

from dataclasses import replace

import pytest
from contract.modeling_report_hvac import startup_training_frame

from platform_server.apps.hvac.modeling.artifact import load, predict_mixture
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    build_row,
    feature_names,
    instant_compliance,
)
from platform_server.apps.hvac.modeling.training import TrainedModel, train
from platform_server.apps.modeling.operators.base import OperatorError
from platform_server.apps.modeling.operators.frame import Frame, FrameColumn
from platform_server.apps.modeling.operators.hvac_default import (
    HvacStartupModel,
    StartupModelConfig,
)
from platform_server.apps.modeling.services import artifact_store
from unit.test_ac_model_features import TZ, UNITS
from unit.test_ac_model_training import sample


def _open(result: TrainedModel):
    item = result.artifact
    return load(
        item.payload,
        digest=item.digest,
        format_version=item.format_version,
        trained_sklearn_version=item.sklearn_version,
    )


def _prediction(result: TrainedModel, case: StartConditions):
    bundle = _open(result)
    known = instant_compliance(case, units=UNITS, timezone=TZ)
    pair, dedicated = bundle.pair_for(
        set_key(case.running_set), known_compliance=known
    )
    return (
        predict_mixture(
            pair,
            build_row(case, units=UNITS, timezone=TZ),
            known_compliance=known,
        ),
        dedicated,
    )


def _row(case: StartConditions) -> Frame:
    names = (*feature_names(UNITS), "instant_compliance")
    values = (
        *build_row(case, units=UNITS, timezone=TZ),
        instant_compliance(case, units=UNITS, timezone=TZ),
    )
    return Frame(
        columns=tuple(FrameColumn(key, key, "number") for key in names),
        rows=(values,),
    )


def test_frozen_workflow_replays_mixed_and_missing_readings() -> None:
    samples = tuple(sample(i) for i in range(96))
    groups = (("K11",), ("K11", "K12"))
    reference = train(
        samples,
        units=UNITS,
        timezone=TZ,
        half_life_days=180,
        serving_sets=groups,
    )
    frame = replace(
        startup_training_frame(),
        samples=samples,
        units=tuple(UNITS),
        timezone=TZ,
    )
    model = HvacStartupModel(StartupModelConfig())
    output = model.run({"train": frame})["scored"]
    assert isinstance(output, Frame)
    assert [row[1:4] for row in output.rows] == [
        (r.p50, r.p10, r.p90) for r in reference.oof
    ]
    frozen = artifact_store.seal(model.trained_estimator())
    loaded = artifact_store.load(
        frozen.payload,
        digest=frozen.digest,
        format_version=frozen.format_version,
        runtime=frozen.runtime,
    )
    restored = HvacStartupModel(StartupModelConfig())
    restored.load_fitted(model.dump_fitted())
    adopted, evidence = restored.room_model(loaded, tuple(UNITS), TZ)
    assert evidence.oof == reference.oof
    for case in (
        samples[0].conditions,
        samples[2].conditions,
        samples[3].conditions,
        replace(samples[2].conditions, readings={}, idle_minutes=None),
    ):
        expected, dedicated = _prediction(reference, case)
        assert _prediction(adopted, case) == (expected, dedicated)
        assert restored.predict_rows(_row(case)) == [expected.p50]


@pytest.mark.parametrize(
    "value",
    [None, {}, {"groups": {"": ()}}, {"groups": {"": (object(), None)}}],
)
def test_invalid_workflow_artifact_is_rejected(value: object) -> None:
    model = HvacStartupModel(StartupModelConfig())
    with pytest.raises(OperatorError):
        model.attach_estimator(value)
