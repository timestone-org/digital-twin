"""第三方设备检测，复用账号鉴权、部署配额、推理与调用记录。"""

import math
import time
from dataclasses import replace

from lib.errors import AppError
from platform_server.apps.modeling.errors import (
    DeploymentUnservable,
    PredictRequestInvalid,
)
from platform_server.apps.modeling.operators.anomaly import (
    ANOMALY_THRESHOLD,
    TASK_ANOMALY,
)
from platform_server.apps.modeling.operators.anomaly_stats import MAX_VALUE
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_NUMBER,
    DTYPE_STRING,
)
from platform_server.apps.modeling.schemas import OpenModelPredictIn
from platform_server.apps.modeling.schemas.detection import (
    AnomalyDecisionOut,
    OpenModelDetectIn,
    OpenModelDetectOut,
)
from platform_server.apps.modeling.services import open_model_service
from platform_server.apps.modeling.services.jsonshape import as_dict, as_list
from platform_server.apps.modeling.services.open_model_service import (
    HTTP_OK,
    TIMESTAMP_KEY,
    OpenModelDeps,
    ResolvedCall,
)


async def detect(
    *,
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    payload: OpenModelDetectIn,
) -> OpenModelDetectOut:
    """校验请求、执行异常检测并记录调用状态。

    Args: deps, resolved, payload。
    """
    started = time.monotonic()
    counted = replace(resolved, row_count=len(payload.rows))
    try:
        answer = await _detected(deps, counted, payload)
    except AppError as error:
        await open_model_service.record_call(
            deps, counted, started, error.http_status, error.code
        )
        raise
    await open_model_service.record_call(deps, counted, started, HTTP_OK, None)
    return answer


async def _detected(
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    payload: OpenModelDetectIn,
) -> OpenModelDetectOut:
    """校验异常检测模型请求并生成判定结果。Args: deps, resolved, payload。"""
    if resolved.version.task != TASK_ANOMALY:
        raise PredictRequestInvalid(
            "这个模型不是异常检测模型，请选择异常检测版本"
        )
    _validate_rows(payload, resolved)
    answer = await open_model_service.predict(
        deps=deps,
        resolved=resolved,
        payload=OpenModelPredictIn.model_validate(payload.model_dump()),
    )
    return OpenModelDetectOut(
        model=answer.model,
        results=[
            _decision(seat, score)
            for seat, score in enumerate(answer.predictions)
        ],
        warnings=answer.warnings,
    )


def _validate_rows(payload: OpenModelDetectIn, resolved: ResolvedCall) -> None:
    """校验待检测输入行的字段集合与单元格取值。Args: payload, resolved。"""
    inputs = [
        as_dict(item)
        for item in as_list(resolved.version.signature_json.get("inputs"))
    ]
    dtypes = {
        str(column["key"]): str(column.get("dtype") or DTYPE_NUMBER)
        for column in inputs
    }
    if not dtypes:
        raise DeploymentUnservable("异常检测模型缺少输入签名，请重新发布")
    for seat, row in enumerate(payload.rows):
        if set(row) - set(dtypes) - {TIMESTAMP_KEY}:
            raise PredictRequestInvalid(
                f"第 {seat + 1} 行包含模型签名之外的字段"
            )
        for key, dtype in dtypes.items():
            _validate_cell(seat, key, dtype, row.get(key))


def _validate_cell(seat: int, key: str, dtype: str, value: object) -> None:
    """校验单个输入单元格的数据类型与取值范围。

    Args: seat, key, dtype, value。
    """
    if dtype == DTYPE_STRING:
        if not isinstance(value, str):
            raise PredictRequestInvalid(
                f"第 {seat + 1} 行的「{key}」必须提供文本，不能缺失或为空"
            )
        return
    if dtype == DTYPE_BOOLEAN:
        if not isinstance(value, bool):
            raise PredictRequestInvalid(
                f"第 {seat + 1} 行的「{key}」必须提供布尔值，不能缺失或为空"
            )
        return
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PredictRequestInvalid(
            f"第 {seat + 1} 行的「{key}」必须提供数值，不能缺失或为空"
        )
    if abs(value) > MAX_VALUE or not math.isfinite(value):
        raise PredictRequestInvalid(
            f"第 {seat + 1} 行的「{key}」不是受支持的有限数值"
        )


def _decision(row: int, score: float | None) -> AnomalyDecisionOut:
    """根据异常分数生成单行检测判定结果。Args: row, score。"""
    if score is None or not math.isfinite(score):
        raise DeploymentUnservable("模型未产生有效异常分数，无法判断本次输入")
    return AnomalyDecisionOut(
        row=row,
        is_anomaly=score > ANOMALY_THRESHOLD,
        score=score,
        threshold=ANOMALY_THRESHOLD,
    )
