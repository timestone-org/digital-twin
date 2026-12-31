"""提供已发布模型制品的核验、复用与批量预测任务函数。"""

import json
from dataclasses import dataclass
from functools import lru_cache

from lib.errors import AppError
from platform_server.apps.modeling.errors import (
    DeploymentUnservable,
    PredictRequestInvalid,
)
from platform_server.apps.modeling.operators import OperatorError
from platform_server.apps.modeling.services.artifact_io import ArtifactCache
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
    load,
)
from platform_server.apps.modeling.services.serving import (
    PredictionRow,
    compile_model,
)

type Prediction = list[float | None]


@dataclass(frozen=True)
class ArtifactIdentity:
    """模型制品标识与完整性校验参数。"""

    key: str
    digest: str
    version: int
    runtime: dict[str, str]

    def cache_key(self) -> str:
        """根据摘要、版本与运行时信息生成稳定键。"""
        return json.dumps(
            [self.digest, self.version, self.runtime], sort_keys=True
        )


@dataclass(frozen=True)
class ScoreRows:
    """用于离线执行的批量预测输入数据。"""

    serving: dict[str, object]
    rows: list[PredictionRow]


@dataclass(frozen=True)
class RequiredArtifact:
    """表示目标模型制品尚未加载。"""


@dataclass(frozen=True)
class ArtifactLoadRejected:
    """表示模型制品校验未通过。"""

    reason: str


@lru_cache(maxsize=1)
def _models() -> ArtifactCache:
    """返回当前执行上下文复用的有界模型缓存。"""
    return ArtifactCache()


def verify_artifact(
    identity: ArtifactIdentity,
    payload: bytes | None = None,
) -> RequiredArtifact | ArtifactLoadRejected | None:
    """核验并加载指定模型制品。Args: identity, payload。"""
    key = identity.cache_key()
    if _models().get(key) is not None:
        return None
    if payload is None:
        return RequiredArtifact()
    try:
        estimator = load(
            payload,
            digest=identity.digest,
            format_version=identity.version,
            runtime=identity.runtime,
        )
    except ArtifactRejected as error:
        return ArtifactLoadRejected(str(error))
    _models().put(key, estimator)
    return None


def score(
    rows: ScoreRows,
    identity: ArtifactIdentity | None,
    payload: bytes | None = None,
) -> Prediction | RequiredArtifact | AppError:
    """对输入样本批次执行冻结模型预测。Args: rows, identity, payload。"""
    try:
        estimator: object | None = None
        if identity is not None:
            key = identity.cache_key()
            estimator = _models().get(key)
            if estimator is None:
                if payload is None:
                    return RequiredArtifact()
                estimator = load(
                    payload,
                    digest=identity.digest,
                    format_version=identity.version,
                    runtime=identity.runtime,
                )
                _models().put(key, estimator)
        compiled = compile_model(rows.serving, estimator=estimator)
    except (ArtifactRejected, OperatorError) as error:
        return DeploymentUnservable(str(error))
    try:
        return compiled.predict_many(rows.rows)
    except OperatorError as error:
        return PredictRequestInvalid(str(error))
