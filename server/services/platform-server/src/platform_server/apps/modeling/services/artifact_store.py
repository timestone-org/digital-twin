"""提供模型二进制产物的封存、校验与受限加载能力。"""

import hashlib
import io
import pickle
import re
from dataclasses import dataclass
from typing import Any, cast

import catboost
import lightgbm
import numpy
import sklearn
import xgboost

ARTIFACT_FORMAT_VERSION = 1  # 产物序列化格式版本
MAX_ARTIFACT_BYTES = 32 * 1024 * 1024  # 单个产物最大字节数
RUN_PREFIX = "modeling/runs"  # 运行期产物对象前缀
MODEL_PREFIX = "modeling/models"  # 模型版本产物对象前缀
CONTENT_TYPE = "application/octet-stream"  # 产物默认内容类型

_PIPELINE_STEP_SIZE = 2  # 流水线步骤元组元素数
_BOOSTER_ROOTS = ("xgboost", "lightgbm", "catboost")  # 梯度提升库根模块
# 允许反序列化的科学计算根模块
_ALLOWED_ROOTS = ("numpy", "scipy", "sklearn", "joblib", *_BOOSTER_ROOTS)
_ALLOWED_BUILTINS = frozenset(  # 允许反序列化的内建类型
    {
        "bool",
        "bytearray",
        "bytes",
        "complex",
        "dict",
        "float",
        "frozenset",
        "int",
        "list",
        "object",
        "set",
        "slice",
        "str",
        "tuple",
    }
)
_ALLOWED_COPYREG = frozenset({"_reconstructor"})  # 允许的重建辅助函数
# 允许反序列化的集合类型
_ALLOWED_COLLECTIONS = frozenset({"defaultdict", "OrderedDict"})


class ArtifactRejected(Exception):
    """产物校验或加载被拒绝时抛出的异常。"""


@dataclass(frozen=True)
class SealedArtifact:
    """已封存且可直接存储的模型产物及元信息。"""

    payload: bytes
    digest: str
    format_version: int
    runtime: dict[str, str]

    @property
    def size_bytes(self) -> int:
        """返回产物的字节长度。"""
        return len(self.payload)


def runtime_versions(estimator: object | None = None) -> dict[str, str]:
    """收集当前环境与模型实际依赖的运行库版本。Args: estimator。"""
    result = {"numpy": numpy.__version__, "sklearn": sklearn.__version__}
    for name in sorted(_booster_libraries(estimator)):
        result[name] = _package_version(name)
    return result


def _booster_libraries(estimator: object | None) -> set[str]:
    """收集模型对象使用的梯度提升库名称。Args: estimator。"""
    root = type(estimator).__module__.partition(".")[0]
    libraries = {root} if root in _BOOSTER_ROOTS else set[str]()
    steps: object = getattr(estimator, "steps", None)
    if isinstance(steps, list):
        for item in cast("list[object]", steps):
            if isinstance(item, tuple):
                step = cast("tuple[object, ...]", item)
                if len(step) == _PIPELINE_STEP_SIZE:
                    libraries.update(_booster_libraries(step[1]))
    return libraries


def _package_version(name: str) -> str:
    """读取指定梯度提升库的版本号。Args: name。"""
    return {
        "xgboost": xgboost.__version__,
        "lightgbm": lightgbm.__version__,
        "catboost": catboost.__version__,
    }[name]


def seal(estimator: object) -> SealedArtifact:
    """序列化模型对象并生成摘要与运行库元信息。Args: estimator。"""
    payload = pickle.dumps(estimator, protocol=5)
    if len(payload) > MAX_ARTIFACT_BYTES:
        raise ArtifactRejected(
            "训练产物超过 32 MB，请减少样本、特征或模型复杂度"
        )
    return SealedArtifact(
        payload=payload,
        digest=hashlib.sha256(payload).hexdigest(),
        format_version=ARTIFACT_FORMAT_VERSION,
        runtime=runtime_versions(estimator),
    )


def meta_of(sealed: SealedArtifact, object_key: str) -> dict[str, Any]:
    """组装封存产物入库所需的元信息字典。Args: sealed, object_key。"""
    return {
        "object_key": object_key,
        "digest": sealed.digest,
        "size_bytes": sealed.size_bytes,
        "format_version": sealed.format_version,
        "runtime": dict(sealed.runtime),
    }


def load(
    payload: bytes,
    *,
    digest: str,
    format_version: int,
    runtime: dict[str, str],
) -> Any:
    """校验产物完整性与兼容性后反序列化模型对象。

    Args: payload, digest, format_version, runtime。
    """
    if hashlib.sha256(payload).hexdigest() != digest:
        raise ArtifactRejected("产物与摘要不符（存储损坏或被改动），请重新训练")
    if format_version != ARTIFACT_FORMAT_VERSION:
        raise ArtifactRejected(
            f"产物格式 v{format_version} 不被当前代码"
            f"（v{ARTIFACT_FORMAT_VERSION}）支持，请重新训练"
        )
    _refuse_version_drift(runtime)
    if len(payload) > MAX_ARTIFACT_BYTES:
        raise ArtifactRejected("模型产物超过 32 MB，拒绝加载")
    return _RestrictedUnpickler(io.BytesIO(payload)).load()


# 合法对象键片段正则
_SAFE_KEY_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


def run_key(run_id: str, node_id: str) -> str:
    """生成指定运行节点的产物对象键。Args: run_id, node_id。"""
    if not _SAFE_KEY_SEGMENT.fullmatch(node_id):
        raise ValueError(f"非法的节点标识：{node_id!r}")
    return f"{RUN_PREFIX}/{run_id}/{node_id}.pkl"


def run_prefix(run_id: str) -> str:
    """生成指定运行全部产物的对象键前缀。Args: run_id。"""
    return f"{RUN_PREFIX}/{run_id}/"


def model_key(version_id: str) -> str:
    """生成指定模型版本的产物对象键。Args: version_id。"""
    return f"{MODEL_PREFIX}/{version_id}/model.pkl"


def _refuse_version_drift(runtime: dict[str, str]) -> None:
    """校验产物训练时的运行库版本与当前环境兼容性。Args: runtime。"""
    current = runtime_versions()
    for name in _BOOSTER_ROOTS:
        if name in runtime:
            current[name] = _package_version(name)
    for name, trained in sorted(runtime.items()):
        is_drifted = (
            trained != current.get(name, "")
            if name in _BOOSTER_ROOTS
            else _minor(trained) != _minor(current.get(name, ""))
        )
        if is_drifted:
            raise ArtifactRejected(
                f"这个产物是用 {name} {trained} 训的，当前环境是 "
                f"{current.get(name, '未知')}，跨版本加载不可信，请重新训练"
            )


def _minor(version: str) -> tuple[str, str]:
    """提取版本号字符串的主次版本元组。Args: version。"""
    parts = version.split(".")
    return (parts[0] if parts else "", parts[1] if len(parts) > 1 else "")


class _RestrictedUnpickler(pickle.Unpickler):
    """仅允许白名单模块与类型通行的受限反序列化器。"""

    def find_class(self, module: str, name: str) -> Any:
        """按白名单解析允许加载的类或函数。Args: module, name。"""
        if module == "builtins" and name in _ALLOWED_BUILTINS:
            return super().find_class(module, name)
        if module == "copyreg" and name in _ALLOWED_COPYREG:
            return super().find_class(module, name)
        if module == "collections" and name in _ALLOWED_COLLECTIONS:
            return super().find_class(module, name)
        root = module.split(".", maxsplit=1)[0]
        if root in _ALLOWED_ROOTS:
            return super().find_class(module, name)
        raise ArtifactRejected(
            f"产物里出现了名单外的东西（{module}.{name}），拒绝加载"
        )
