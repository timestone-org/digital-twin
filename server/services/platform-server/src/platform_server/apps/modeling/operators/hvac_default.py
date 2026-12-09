"""将房间开机两段式训练、前向折外评估与组合预测接入工作流。"""

import math
import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Any, cast

from pydantic import BaseModel, Field
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.services.ac_workflow_estimator import (
    FEATURE_VERSION,
    DurationForest,
    InsufficientSamples,
    ModelBundle,
    OofPrediction,
    RoomUnit,
    StagePair,
    TrainedModel,
    ZeroClassifier,
    feature_names,
    load,
    predict_mixture,
    seal,
    set_key,
    train,
)
from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    CONTRACT_MODEL,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    Frame,
    FrameColumn,
)
from platform_server.apps.modeling.operators.hvac_source import (
    STARTUP_TARGET,
    StartupTrainingFrame,
)
from platform_server.apps.modeling.operators.model import (
    SCORED_PRED,
    SCORED_TRUE,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    BlockAt,
    ReportBlock,
    RowCounts,
    rows_block,
)

type _Group = Annotated[
    tuple[Annotated[str, Field(min_length=1, max_length=64)], ...],
    Field(min_length=1, max_length=32),
]


_PAIR_SIZE = 2


class StartupEvidence(BaseModel):
    trained_at: datetime
    batch_id: uuid.UUID
    window_start: datetime
    window_end: datetime
    fingerprint: str
    batch_fingerprint: str
    logic_version: int
    is_precomputed: bool
    half_life_days: float
    sample_count: int
    oof: tuple[OofPrediction, ...]


class StartupModelConfig(OperatorConfig):
    half_life_days: float = Field(
        default=180, ge=7, le=3650, title="样本半衰期（天）"
    )
    serving_sets: tuple[_Group, ...] = Field(
        default=(),
        max_length=256,
        title="服务组合",
        description="留空使用全部实测组合，达到样本下限时训练组合专属模型。",
    )


class HvacStartupModel(OperatorBase):
    CODE = "hvac_startup_model"
    NAME = "开机达标时长（默认模型）"
    DESCRIPTION = (
        "房间完整观测按时间衰减拟合两段式森林，以前向折外预测评估实际达标分钟数"
    )
    CATEGORY = "model"
    ICON = "network"
    MODEL_TASK = "regression"
    REQUIRES_FIT = True
    SERVING_CHANNEL = "binary"
    CONFIG_MODEL = StartupModelConfig
    INPUTS = (
        PortSpec(name="train", contract=CONTRACT_FRAME, label="完整开机观测"),
    )
    OUTPUTS = (
        PortSpec(name="model", contract=CONTRACT_MODEL, label="房间模型"),
        PortSpec(name="scored", contract=CONTRACT_FRAME, label="前向折外预测"),
    )

    def __init__(self, config: OperatorConfig) -> None:
        super().__init__(config)
        self._evidence: StartupEvidence | None = None
        self._keys: tuple[str, ...] = ()
        self._groups: dict[str, StagePair] = {}

    def run(self, inputs: dict[str, object]) -> dict[str, object]:
        """复用原模型的训练函数及原始评估行。Args: inputs。"""
        frame = inputs.get("train")
        if not isinstance(frame, StartupTrainingFrame) or not isinstance(
            self.config, StartupModelConfig
        ):
            raise OperatorError("请直接连接启用完整训练特征的开机观测源")
        groups = self.config.serving_sets or tuple(
            sorted({sample.conditions.running_set for sample in frame.samples})
        )
        serials = {unit.serial for unit in frame.units}
        if any(
            len(set(group)) != len(group) or set(group) - serials
            for group in groups
        ):
            raise OperatorError("服务组合必须使用该房间内不重复的空调序号")
        try:
            trained = train(
                frame.samples,
                units=frame.units,
                timezone=frame.timezone,
                half_life_days=self.config.half_life_days,
                serving_sets=groups,
            )
        except InsufficientSamples as exc:
            raise OperatorError(str(exc)) from exc
        self._evidence = _evidence(frame, trained, self.config.half_life_days)
        saved = trained.artifact
        bundle = load(
            saved.payload,
            digest=saved.digest,
            format_version=saved.format_version,
            trained_sklearn_version=saved.sklearn_version,
        )
        self._groups = {"": bundle.pooled, **bundle.by_set}
        self._keys = (*bundle.feature_names, "instant_compliance")
        return {
            "model": ModelPayload(
                algo=self.CODE,
                task="regression",
                feature_keys=self._keys,
                target_key=STARTUP_TARGET,
                hyper_params=self.config.model_dump(mode="json"),
                fitted=self.dump_fitted(),
                serving_channel="binary",
            ),
            "scored": _oof(frame, trained.oof),
        }

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        del config, inputs
        return {
            "scored": (
                SCORED_TRUE,
                SCORED_PRED,
                "p10",
                "p90",
                "fold",
                "running_set",
            )
        }

    def report(self) -> tuple[ReportBlock, ...]:
        evidence = self._evidence
        if evidence is None:
            return ()
        return (
            rows_block(
                BlockAt(
                    zone="step",
                    title="参与拟合的事件与前向验证行",
                    port="scored",
                ),
                RowCounts(
                    before=evidence.sample_count, after=len(evidence.oof)
                ),
            ),
        )

    def trained_estimator(self) -> object | None:
        """仅将 sklearn 森林与常量交给受限工件存储。"""
        if self._evidence is None:
            return None
        return {
            "groups": {
                key: (
                    pair.zero_classifier.export_state(),
                    (
                        pair.duration_forest.export_state()
                        if pair.duration_forest
                        else None
                    ),
                )
                for key, pair in self._groups.items()
            },
            "evaluation": self._evidence.model_dump(mode="json"),
        }

    def room_model(
        self, estimator: object, units: tuple[RoomUnit, ...], timezone: str
    ) -> tuple[TrainedModel, StartupEvidence]:
        """从冻结森林生成原生房间预测工件。Args: units, timezone。"""
        self.attach_estimator(estimator)
        evidence = StartupEvidence.model_validate(
            cast(dict[str, object], estimator).get("evaluation")
        )
        if self._keys != (*feature_names(units), "instant_compliance"):
            raise OperatorError("默认工作流的评估或机组特征与房间不匹配")
        bundle = ModelBundle(
            FEATURE_VERSION,
            feature_names(units),
            units,
            timezone,
            evidence.half_life_days,
            self._groups[""],
            {key: value for key, value in self._groups.items() if key},
        )
        return (
            TrainedModel(
                seal(bundle), evidence.oof, evidence.sample_count, 0, 0, 0
            ),
            evidence,
        )

    def dump_fitted(self) -> dict[str, Any]:
        return {"feature_keys": list(self._keys)}

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        keys: object = params.get("feature_keys")
        if not isinstance(keys, list) or not keys:
            raise OperatorError("缺少默认模型的特征列序")
        names = cast(list[object], keys)
        if (
            not all(isinstance(key, str) for key in names)
            or names[-1] != "instant_compliance"
            or len(set(names)) != len(names)
        ):
            raise OperatorError("默认模型的特征列序无效")

    def load_fitted(self, params: dict[str, Any]) -> None:
        self.validate_fitted(params)
        self._keys = tuple(cast(list[str], params["feature_keys"]))

    def attach_estimator(self, estimator: object) -> None:
        """核对共用模型和全部组合的森林类型。Args: estimator。"""
        if not isinstance(estimator, dict):
            raise OperatorError("默认模型工件格式不符")
        data = cast(dict[str, object], estimator)
        raw_groups = data.get("groups")
        if not isinstance(raw_groups, dict) or "" not in raw_groups:
            raise OperatorError("默认模型工件缺少房间共用模型")
        groups: dict[str, StagePair] = {}
        for key, value in cast(dict[object, object], raw_groups).items():
            if (
                not isinstance(key, str)
                or not isinstance(value, tuple)
                or len(cast(tuple[object, ...], value)) != _PAIR_SIZE
            ):
                raise OperatorError("默认模型工件组合无效")
            zero, duration = cast(tuple[object, object], value)
            if not isinstance(
                zero, (bool, RandomForestClassifier)
            ) or not isinstance(duration, (RandomForestRegressor, type(None))):
                raise OperatorError("默认模型工件与两段式训练不匹配")
            groups[key] = StagePair(
                ZeroClassifier.from_state(zero),
                (
                    DurationForest.from_state(duration)
                    if duration is not None
                    else None
                ),
            )
        self._groups = groups

    def predict_rows(self, frame: Frame) -> list[float]:
        """用实际开机组合、即时达标事实和冻结特征预测 P50。Args: frame。"""
        if not self._groups or not self._keys:
            raise OperatorError("缺少已训练的房间开机模型")
        positions = [frame.position_of(key) for key in self._keys]
        predictions: list[float] = []
        for row in frame.rows:
            values = [
                float(value) if isinstance(value, (int, float)) else math.nan
                for value in (row[position] for position in positions)
            ]
            known = values.pop()
            fact = known if known in (0.0, 1.0) else None
            running = [
                key[4:]
                for key, value in zip(self._keys[:-1], values, strict=True)
                if key.startswith("run_") and value == 1
            ]
            pair = self._groups.get(set_key(running), self._groups[""])
            if not pair.supports_start(fact):
                pair = self._groups[""]
            if not pair.supports_start(fact):
                raise OperatorError("该房间没有非零时长观测，当前工况无法估计")
            predictions.append(
                predict_mixture(pair, values, known_compliance=fact).p50
            )
        return predictions


register_operator(HvacStartupModel)


def _evidence(
    frame: StartupTrainingFrame, trained: TrainedModel, half_life: float
) -> StartupEvidence:
    source = frame.source
    if (
        source.precomputed_batch_fingerprint is None
        or source.precomputed_batch_logic_version is None
    ):
        raise OperatorError("默认模型缺少开机批次出处")
    return StartupEvidence(
        trained_at=utcnow(),
        batch_id=frame.batch_id,
        window_start=frame.window_start,
        window_end=frame.window_end,
        fingerprint=source.configuration_fingerprint,
        batch_fingerprint=source.precomputed_batch_fingerprint,
        logic_version=source.precomputed_batch_logic_version,
        is_precomputed=source.precomputed_batch_id is not None,
        half_life_days=half_life,
        sample_count=trained.sample_count,
        oof=trained.oof,
    )


def _oof(frame: Frame, rows: Sequence[OofPrediction]) -> Frame:
    return Frame(
        columns=(
            FrameColumn(SCORED_TRUE, "实际时长", DTYPE_NUMBER, unit="min"),
            FrameColumn(SCORED_PRED, "P50", DTYPE_NUMBER, unit="min"),
            FrameColumn("p10", "P10", DTYPE_NUMBER, unit="min"),
            FrameColumn("p90", "P90", DTYPE_NUMBER, unit="min"),
            FrameColumn("fold", "验证折", DTYPE_NUMBER),
            FrameColumn("running_set", "运行组合", "string"),
        ),
        rows=tuple(
            (
                row.actual_minutes,
                row.p50,
                row.p10,
                row.p90,
                row.fold,
                set_key(row.running_set),
            )
            for row in rows
        ),
        index=tuple(int(row.started_at.timestamp() * 1000) for row in rows),
        provenance=frame.provenance,
    )
