"""第三方设备检测，复用账号鉴权、部署配额、推理与调用记录。"""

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
from platform_server.apps.modeling.schemas.detection import (
    AnomalyDecisionOut,
    OpenModelDetectIn,
    OpenModelDetectOut,
)
from platform_server.apps.modeling.services import open_model_service
from platform_server.apps.modeling.services.open_model_service import (
    TIMESTAMP_KEY,
    OpenModelDeps,
    ResolvedCall,
)
from platform_server.apps.modeling.services.serving import (
    PredictionRow,
    PredictionValue,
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
    return await open_model_service.invoke_and_record(
        deps,
        resolved,
        len(payload.rows),
        lambda counted: _detected(deps, counted, payload),
    )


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
    entry, parsed_rows = _prepare_rows(payload, resolved)
    answer = await open_model_service.score_rows(
        deps=deps,
        resolved=resolved,
        entry=entry,
        raw_rows=payload.rows,
        parsed_rows=parsed_rows,
    )
    return OpenModelDetectOut(
        model=answer.model,
        results=[
            _decision(seat, score)
            for seat, score in enumerate(answer.predictions)
        ],
        warnings=answer.warnings,
    )


def _prepare_rows(
    payload: OpenModelDetectIn, resolved: ResolvedCall
) -> tuple[list[dict[str, object]], list[PredictionRow]]:
    """校验待检测输入行并按入口签名顺序转换为推理参数。

    Args: payload, resolved。
    """
    entry = open_model_service.entry_of(resolved.version)
    columns = [
        (str(column["key"]), str(column.get("dtype") or DTYPE_NUMBER))
        for column in entry
    ]
    if not columns:
        raise DeploymentUnservable("异常检测模型缺少输入签名，请重新发布")
    allowed = {key for key, _ in columns} | {TIMESTAMP_KEY}
    parsed: list[PredictionRow] = []
    for seat, row in enumerate(payload.rows):
        if set(row) - allowed:
            raise PredictRequestInvalid(
                f"第 {seat + 1} 行包含模型签名之外的字段"
            )
        args = [
            _validate_cell(seat, key, dtype, row.get(key))
            for key, dtype in columns
        ]
        parsed.append((args, open_model_service.row_moment(row, seat)))
    return entry, parsed


def _validate_cell(
    seat: int, key: str, dtype: str, value: object
) -> PredictionValue:
    """校验单个输入单元格的数据类型与取值范围。

    Args: seat, key, dtype, value。
    """
    if dtype == DTYPE_STRING:
        if not isinstance(value, str):
            raise PredictRequestInvalid(
                f"第 {seat + 1} 行的「{key}」必须提供文本，不能缺失或为空"
            )
        return value
    if dtype == DTYPE_BOOLEAN:
        if not isinstance(value, bool):
            raise PredictRequestInvalid(
                f"第 {seat + 1} 行的「{key}」必须提供布尔值，不能缺失或为空"
            )
        return value
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PredictRequestInvalid(
            f"第 {seat + 1} 行的「{key}」必须提供数值，不能缺失或为空"
        )
    if abs(value) > MAX_VALUE:
        raise PredictRequestInvalid(
            f"第 {seat + 1} 行的「{key}」不是受支持的有限数值"
        )
    return float(value)


def _decision(row: int, score: float | None) -> AnomalyDecisionOut:
    """根据异常分数生成单行检测判定结果。Args: row, score。"""
    if score is None:
        raise DeploymentUnservable("模型未产生有效异常分数，无法判断本次输入")
    return AnomalyDecisionOut(
        row=row,
        is_anomaly=score > ANOMALY_THRESHOLD,
        score=score,
        threshold=ANOMALY_THRESHOLD,
    )
