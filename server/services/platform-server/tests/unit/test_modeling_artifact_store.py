"""验证模型二进制产物的摘要、格式版本、运行库版本与受限反序列化校验。"""

import hashlib
import os
import pickle
from typing import Any

import numpy as np
import pytest

from platform_server.apps.modeling.services.artifact_store import (
    ARTIFACT_FORMAT_VERSION,
    ArtifactRejected,
    SealedArtifact,
    load,
    model_key,
    run_key,
    run_prefix,
    runtime_versions,
    seal,
)


class Estimator:
    """用于白名单拒绝测试的模拟估计器类。"""

    def __init__(self, weight: float) -> None:
        """初始化模拟估计器权重。Args: weight。"""
        self.weight = weight


class Runner:
    """用于反序列化安全测试的模拟对象。"""

    def __reduce__(self) -> tuple[Any, tuple[str]]:
        """返回反序列化时的命令调用描述。"""
        return (os.system, ("true",))


def _loaded(sealed: SealedArtifact, **overrides: Any) -> Any:
    """按封存件及覆盖参数加载产物。Args: sealed, overrides。"""
    return load(
        sealed.payload,
        digest=overrides.get("digest", sealed.digest),
        format_version=overrides.get("format_version", sealed.format_version),
        runtime=overrides.get("runtime", sealed.runtime),
    )


def _loading(payload: bytes) -> Any:
    """以匹配的摘要和版本参数加载原始字节。Args: payload。"""
    return load(
        payload,
        digest=hashlib.sha256(payload).hexdigest(),
        format_version=ARTIFACT_FORMAT_VERSION,
        runtime=runtime_versions(),
    )


def test_a_numpy_artifact_round_trips() -> None:
    """验证数组产物封存与加载往返一致。"""
    got = _loaded(seal(np.array([1.0, 2.0, 3.0])))
    assert list(got) == [1.0, 2.0, 3.0]


def test_a_tampered_payload_is_refused() -> None:
    """验证被篡改的产物字节在加载时被拒绝。"""
    sealed = seal(np.array([1.0]))
    with pytest.raises(ArtifactRejected, match="摘要不符"):
        load(
            sealed.payload + b"x",
            digest=sealed.digest,
            format_version=sealed.format_version,
            runtime=sealed.runtime,
        )


def test_an_older_format_is_refused() -> None:
    """验证旧格式版本号产物在加载时被拒绝。"""
    with pytest.raises(ArtifactRejected, match="不被当前代码"):
        _loaded(
            seal(np.array([1.0])),
            format_version=ARTIFACT_FORMAT_VERSION - 1,
        )


def test_a_different_library_version_is_refused() -> None:
    """验证运行库主次版本不一致的产物在加载时被拒绝。"""
    drifted = {**runtime_versions(), "sklearn": "0.1.0"}
    with pytest.raises(ArtifactRejected, match="跨版本加载不可信"):
        _loaded(seal(np.array([1.0])), runtime=drifted)


def test_a_patch_version_difference_is_fine() -> None:
    """验证运行库仅补丁版本不同时可正常加载。"""
    patched = {
        name: f"{version.rsplit('.', 1)[0]}.999"
        for name, version in runtime_versions().items()
    }
    assert _loaded(seal(np.array([1.0])), runtime=patched) is not None


def test_something_outside_the_whitelist_is_refused() -> None:
    """验证白名单外的类在反序列化时被拒绝。"""
    payload = pickle.dumps(Estimator(1.0))
    with pytest.raises(ArtifactRejected, match="名单外"):
        _loading(payload)


def test_a_command_execution_payload_never_runs() -> None:
    """验证包含危险调用的字节在反序列化前被拒绝。"""
    payload = pickle.dumps(Runner())
    with pytest.raises(ArtifactRejected, match="名单外"):
        _loading(payload)


def test_the_object_keys_are_built_by_the_server() -> None:
    """验证产物对象键与前缀按固定格式生成。"""
    assert run_key("r1", "n1") == "modeling/runs/r1/n1.pkl"
    assert run_prefix("r1") == "modeling/runs/r1/"
    assert model_key("v1") == "modeling/models/v1/model.pkl"
