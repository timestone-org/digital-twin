"""提供模型对外调用的部署校验、账号配额与计算记录能力；见 ADR-0062。"""

import math
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.cache import Cache
from lib.errors import AppError, RateLimited
from lib.logging import get_logger
from lib.logging.context import current_log_context
from lib.objectstore import ObjectStore
from lib.ratelimit import FixedWindowLimiter
from lib.utils.timeutils import to_utc
from platform_server.apps.modeling.command_errors import ModelingRateLimited
from platform_server.apps.modeling.crud import (
    call_log_crud,
    deployment_crud,
    model_artifact_crud,
)
from platform_server.apps.modeling.errors import (
    DeploymentDisabled,
    DeploymentNotFound,
    DeploymentUnservable,
    PredictRequestInvalid,
)
from platform_server.apps.modeling.models import (
    ModelingCallLog,
    ModelingDeployment,
    ModelVersion,
)
from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_STRING,
)
from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas import (
    OpenModelInfoOut,
    OpenModelPredictIn,
    OpenModelPredictOut,
    OpenModelRow,
    OpenModelWarningOut,
)
from platform_server.apps.modeling.schemas.signature import (
    OpenModelSignatureOut,
)
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
)
from platform_server.apps.modeling.services.deployment_version_change import (
    require_deployment_version,
)
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
    ScoreRows,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_list
from platform_server.apps.modeling.services.serving import (
    PredictionRow,
    PredictionValue,
)
from platform_server.apps.modeling.services.serving_contract import invoke_url
from platform_server.apps.modeling.services.sessions import Sessions

_logger = get_logger("platform.modeling.open")

TIMESTAMP_KEY = "__ts__"  # 请求行时间戳保留键
RATE_NAMESPACE = "open_model_account"  # 调用配额命名空间
RATE_WINDOW_S = 60  # 调用配额统计窗口秒数
HTTP_OK = 200  # 调用成功状态码
OUT_OF_RANGE = "out_of_training_range"  # 超出训练区间告警类型


@dataclass(frozen=True)
class ResolvedCall:
    """封装已通过鉴权的模型部署调用上下文。"""

    deployment: ModelingDeployment
    version: ModelVersion
    user_id: uuid.UUID
    #: 本次调用包含的输入行数
    row_count: int = 0
    external_operator_id: str | None = None


@dataclass(frozen=True)
class OpenModelDeps:
    """封装对外预测服务所需的外部依赖。"""

    cache: Cache
    #: 独立会话工厂
    sessions: Sessions
    inference: InferencePool
    store: ObjectStore | None = None


async def resolve_call(
    session: AsyncSession, *, code: str, user_id: uuid.UUID
) -> ResolvedCall:
    """为已认证账号解析可用部署。Args: session, code, user_id。"""
    deployment = await deployment_crud.get_by_code(session, code)
    if deployment is None:
        raise DeploymentNotFound("这个模型服务不存在")
    if not deployment.is_enabled:
        raise DeploymentDisabled("这个模型服务已停用")
    version = await require_deployment_version(session, deployment)
    if not version.servable:
        raise DeploymentUnservable(
            version.unservable_reason or "这个模型版本不可上线"
        )
    return ResolvedCall(deployment=deployment, version=version, user_id=user_id)


async def guard_rate(
    deps: OpenModelDeps, resolved: ResolvedCall
) -> ResolvedCall:
    """按部署与账号计配额。Args: deps, resolved。"""
    limiter = FixedWindowLimiter(
        cache=deps.cache,
        namespace=RATE_NAMESPACE,
        limit=resolved.deployment.rate_limit_per_minute,
        window_s=RATE_WINDOW_S,
        message="调用过于频繁，请稍后再试",
    )
    try:
        await limiter.hit(f"{resolved.deployment.id}:{resolved.user_id}")
    except RateLimited as error:
        raise ModelingRateLimited(error.message, RATE_WINDOW_S) from error
    return resolved


async def invoke_and_record[T](
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    row_count: int,
    action: Callable[[ResolvedCall], Awaitable[T]],
) -> T:
    """执行模型调用并在无论成败时记录调用日志。

    Args: deps, resolved, row_count, action。
    """
    started = time.monotonic()
    counted = replace(resolved, row_count=row_count)
    try:
        answer = await action(counted)
    except AppError as error:
        await record_call(deps, counted, started, error.http_status, error.code)
        raise
    await record_call(deps, counted, started, HTTP_OK, None)
    return answer


async def predict_and_record(
    *,
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    payload: OpenModelPredictIn,
) -> OpenModelPredictOut:
    """执行批量预测并在无论成败时记录调用日志。

    Args: deps, resolved, payload。
    """
    return await invoke_and_record(
        deps,
        resolved,
        len(payload.rows),
        lambda counted: predict(deps=deps, resolved=counted, payload=payload),
    )


async def record_call(
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    started: float,
    status: int,
    error_code: int | None,
) -> None:
    """记录对外模型调用的结果与耗时。

    Args: deps, resolved, started, status, error_code。
    """
    duration_ms = int((time.monotonic() - started) * 1000)
    try:
        async with deps.sessions.session() as session:
            call_log_crud.add(
                session,
                ModelingCallLog(
                    deployment_id=resolved.deployment.id,
                    api_key_id=None,
                    account_user_id=resolved.user_id,
                    external_operator_id=resolved.external_operator_id,
                    trace_id=current_log_context().trace_id or "",
                    row_count=resolved.row_count,
                    duration_ms=duration_ms,
                    status=status,
                    error_code=error_code,
                ),
            )
    except Exception as error:
        _logger.warning(
            "modeling_call_log_failed",
            "对外调用记录没写上",
            deployment_id=str(resolved.deployment.id),
            error=error,
        )


async def predict(
    *,
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    payload: OpenModelPredictIn,
) -> OpenModelPredictOut:
    """校验输入并执行模型批量预测。Args: deps, resolved, payload。"""
    if resolved.version.task == "rule_calculation":
        raise PredictRequestInvalid(
            "规则模型返回结构化结果，请通过 :calculate 接口调用"
        )
    _require_row_limit(resolved, len(payload.rows))
    entry = entry_of(resolved.version)
    rows = [
        _as_args(row, entry, index) for index, row in enumerate(payload.rows)
    ]
    return await score_rows(
        deps=deps,
        resolved=resolved,
        entry=entry,
        raw_rows=payload.rows,
        parsed_rows=rows,
    )


async def score_rows(
    *,
    deps: OpenModelDeps,
    resolved: ResolvedCall,
    entry: list[dict[str, object]],
    raw_rows: Sequence[Mapping[str, object]],
    parsed_rows: list[PredictionRow],
) -> OpenModelPredictOut:
    """执行已解析输入行的模型推理、有限性校验与训练区间告警汇总。

    Args: deps, resolved, entry, raw_rows, parsed_rows。
    """
    _require_row_limit(resolved, len(raw_rows))
    try:
        identity = await _artifact_identity(deps, resolved.version)
        predictions = await deps.inference.predict(
            ScoreRows(dict(resolved.version.serving_json), parsed_rows),
            identity,
            deps.store,
        )
    except ArtifactRejected as error:
        raise DeploymentUnservable(str(error)) from error
    _require_finite(predictions)
    return OpenModelPredictOut(
        model=OpenModelInfoOut(
            code=resolved.deployment.code, version=resolved.version.version
        ),
        predictions=predictions,
        warnings=_warnings_of(raw_rows, resolved.version, entry),
    )


def _require_row_limit(resolved: ResolvedCall, row_count: int) -> None:
    """校验单次调用行数未超出部署配额上限。Args: resolved, row_count。"""
    if row_count > resolved.deployment.max_rows_per_call:
        raise PredictRequestInvalid(
            f"一次最多算 {resolved.deployment.max_rows_per_call} 行，"
            f"这次给了 {row_count} 行"
        )


def _require_finite(predictions: list[float | None]) -> None:
    """校验全部预测结果均为有限数值。Args: predictions。"""
    for index, value in enumerate(predictions):
        if value is not None and not math.isfinite(value):
            raise PredictRequestInvalid(
                f"第 {index + 1} 行算出的结果超出了数值范围"
            )


async def _artifact_identity(
    deps: OpenModelDeps, version: ModelVersion
) -> ArtifactIdentity | None:
    """读取不可变模型版本对应的产物引用。Args: deps, version。"""
    if version.serving_channel != CHANNEL_BINARY:
        return None
    if deps.store is None:
        raise ArtifactRejected("本部署没有配对象存储，这个模型用不了")
    async with deps.sessions.session() as session:
        row = await model_artifact_crud.get_by_version(session, version.id)
        if row is None:
            raise ArtifactRejected("这个模型版本没有留下模型产物")
        return ArtifactIdentity(
            key=row.object_key,
            digest=row.digest,
            version=row.format_version,
            runtime={
                key: str(value) for key, value in row.runtime_json.items()
            },
        )


def entry_of(version: ModelVersion) -> list[dict[str, object]]:
    """读取模型版本签名中的入口列定义。Args: version。"""
    return [
        as_dict(item)
        for item in as_list(dict(version.signature_json).get("inputs"))
    ]


def _as_args(
    row: OpenModelRow,
    entry: list[dict[str, object]],
    index: int,
) -> PredictionRow:
    """将单行请求转换为按契约排序的参数列表与时间戳。

    Args: row, entry, index。
    """
    args: list[PredictionValue] = []
    for column in entry:
        key = str(column.get("key") or "")
        if key not in row and column.get("is_required"):
            raise PredictRequestInvalid(f"第 {index + 1} 行缺少「{key}」")
        value = row.get(key)
        dtype = column.get("dtype")
        if dtype == DTYPE_STRING and isinstance(value, str):
            args.append(value)
        elif dtype == DTYPE_BOOLEAN:
            args.append(_as_bool(value, key, index))
        else:
            args.append(_as_number(value, key, index))
    return args, row_moment(row, index)


def _as_bool(value: object, key: str, index: int) -> bool | None:
    """校验并将单格输入解析为布尔值或空值。Args: value, key, index。"""
    if value is None:
        return None
    if not isinstance(value, bool):
        raise PredictRequestInvalid(f"第 {index + 1} 行的「{key}」需要布尔值")
    return value


def _as_number(value: object, key: str, index: int) -> float | None:
    """校验并将单格输入解析为有限浮点数或空值。Args: value, key, index。"""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PredictRequestInvalid(f"第 {index + 1} 行的「{key}」不是一个数")
    try:
        number = float(value)
    except OverflowError:
        number = math.inf
    if not math.isfinite(number):
        raise PredictRequestInvalid(
            f"第 {index + 1} 行的「{key}」不是一个有限的数"
        )
    return number


def row_moment(row: Mapping[str, object], index: int) -> datetime | None:
    """解析单行请求中的可选带时区时间戳。Args: row, index。"""
    raw = row.get(TIMESTAMP_KEY)
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise PredictRequestInvalid(
            f"第 {index + 1} 行的「{TIMESTAMP_KEY}」要一个 RFC3339 时刻"
        )
    try:
        moment = datetime.fromisoformat(raw)
    except ValueError as error:
        raise PredictRequestInvalid(
            f"第 {index + 1} 行的「{TIMESTAMP_KEY}」不是一个 RFC3339 时刻"
        ) from error
    if moment.tzinfo is None or moment.utcoffset() is None:
        raise PredictRequestInvalid(
            f"第 {index + 1} 行的「{TIMESTAMP_KEY}」必须是带时区的 RFC3339 时刻"
        )
    return to_utc(moment)


def _numeric_bounds(bounds: dict[str, object]) -> tuple[float, float] | None:
    """提取训练统计字典中的数值上下界。Args: bounds。"""
    low = bounds.get("min")
    high = bounds.get("max")
    if (
        isinstance(low, bool)
        or isinstance(high, bool)
        or not isinstance(low, (int, float))
        or not isinstance(high, (int, float))
    ):
        return None
    return float(low), float(high)


def _is_outside_range(value: object, low: float, high: float) -> bool:
    """判断数值是否超出指定上下界。Args: value, low, high。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return value < low or value > high


def _training_bounds(
    entry: list[dict[str, object]],
) -> list[tuple[str, float, float]]:
    """提取入口列中已配置有效数值上下界的列区间。

    Args: entry。
    """
    bounds: list[tuple[str, float, float]] = []
    for column in entry:
        limits = _numeric_bounds(as_dict(column.get("training_stats")))
        if limits is not None:
            bounds.append((str(column.get("key") or ""), limits[0], limits[1]))
    return bounds


def _warnings_of(
    rows: Sequence[Mapping[str, object]],
    version: ModelVersion,
    entry: list[dict[str, object]] | None = None,
) -> list[OpenModelWarningOut]:
    """检查输入行是否超出训练区间并返回告警列表。

    Args: rows, version, entry。
    """
    bounds = _training_bounds(entry_of(version) if entry is None else entry)
    if not bounds:
        return []
    found: list[OpenModelWarningOut] = []
    for index, row in enumerate(rows):
        for key, low, high in bounds:
            if _is_outside_range(row.get(key), low, high):
                found.append(
                    OpenModelWarningOut(
                        row=index,
                        column=key,
                        kind=OUT_OF_RANGE,
                        message="这一路输入超出训练区间，属于外推",
                    )
                )
    return found


def public_signature(
    version: ModelVersion, *, code: str
) -> OpenModelSignatureOut:
    """返回剥离训练统计信息后的公开模型签名。Args: version, code。"""
    signature = dict(version.signature_json)
    signature.setdefault("data_period", None)
    signature["inputs"] = [
        {
            key: value
            for key, value in as_dict(item).items()
            if key != "training_stats"
        }
        for item in as_list(signature.get("inputs"))
    ]
    task = cast("ModelTask", version.task)
    signature["task"] = task
    signature["invoke_url"] = invoke_url(code, task)
    signature["timestamp_key"] = (
        TIMESTAMP_KEY if signature.get("requires_timestamp") else None
    )
    signature["output"] = {**as_dict(signature.get("output")), "task": task}
    return OpenModelSignatureOut.model_validate(signature)
