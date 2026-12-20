"""采集可核验的监督评估样本指纹。"""

import hashlib
import json
import math
import struct
from collections.abc import Sequence
from itertools import pairwise

from platform_server.apps.modeling.operators.frame import (
    EvaluationIdentity,
    Frame,
)

_ROW = struct.Struct(">qd")  # 样本时间戳与目标值编码结构
_MIN_TS = -(2**63)  # 时间戳最小值
_MAX_TS = 2**63 - 1  # 时间戳最大值


def _time_index(frame: Frame) -> tuple[int, ...] | None:
    """校验并返回严格递增的时间索引序列。Args: frame。"""
    index = frame.index
    if not index or len(index) != frame.row_count:
        return None
    if any(
        type(value) is not int or not _MIN_TS <= value <= _MAX_TS
        for value in index
    ):
        return None
    return (
        index if all(left < right for left, right in pairwise(index)) else None
    )


def _sample_digest(
    frame: Frame, truth: Sequence[float], target_key: str, target_unit: str
) -> str | None:
    """计算评估样本集合的摘要指纹。

    Args: frame, truth, target_key, target_unit。
    """
    index = _time_index(frame)
    if (
        index is None
        or frame.provenance.is_truncated
        or len(index) != len(truth)
    ):
        return None
    header = (
        frame.index_name,
        frame.provenance.table_codes,
        target_key,
        target_unit,
    )
    digest = hashlib.sha256(json.dumps(header, separators=(",", ":")).encode())
    for stamp, target in zip(index, truth, strict=True):
        if not math.isfinite(target):
            return None
        digest.update(_ROW.pack(stamp, 0.0 if target == 0 else target))
    return digest.hexdigest()


def identify_holdout(
    train: Frame,
    test: Frame,
    target_key: str,
    truth: Sequence[float],
    task: str,
) -> EvaluationIdentity | None:
    """生成留出测试集的评估身份凭据。

    Args: train, test, target_key, truth, task。
    """
    train_index, test_index = _time_index(train), _time_index(test)
    if (
        train_index is None
        or test_index is None
        or train.provenance.is_truncated
        or train.index_name != test.index_name
        or train.provenance.table_codes != test.provenance.table_codes
        or train_index[-1] >= test_index[0]
    ):
        return None
    unit = test.column_of(target_key).unit
    if train.column_of(target_key).unit != unit:
        return None
    digest = _sample_digest(test, truth, target_key, unit)
    return (
        None
        if digest is None
        else EvaluationIdentity(target_key, unit, task, digest)
    )


def evaluation_sample_key(
    scored: Frame,
    truth: Sequence[float],
    task: str,
    method: tuple[str | float | None, ...] = (),
) -> str | None:
    """核验评估样本并生成绑定计算口径的样本标识。

    Args: scored, truth, task, method。
    """
    proof = scored.evaluation_identity
    if proof is None or proof.task != task:
        return None
    digest = _sample_digest(scored, truth, proof.target_key, proof.target_unit)
    if digest != proof.sample_digest:
        return None
    packed = json.dumps((task, method, digest), separators=(",", ":"))
    return hashlib.sha256(packed.encode()).hexdigest()
