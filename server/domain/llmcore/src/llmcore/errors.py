"""定义模型调用链路异常类型与错误分类辅助函数。"""

from typing import cast

from openai import (
    APIConnectionError,
    APIStatusError,
    AuthenticationError,
    BadRequestError,
    NotFoundError,
    OpenAIError,
    PermissionDeniedError,
    UnprocessableEntityError,
)

from lib.errors import AppError

OUR_FAULT = (  # 调用方配置或请求错误异常类型
    AuthenticationError,
    PermissionDeniedError,
    BadRequestError,
    NotFoundError,
    UnprocessableEntityError,
)


class ModelDisabled(AppError):
    """当前部署未启用模型能力。"""

    code = 52201
    http_status = 503


class ModelUnavailable(AppError):
    """模型端点暂时不可用。"""

    code = 52202
    http_status = 503
    is_retryable = True


class ModelRejected(AppError):
    """模型端点拒绝当前请求或凭据无效。"""

    code = 52203
    http_status = 502


class TurnStepLimitReached(AppError):
    """单轮交互达到步数上限仍未完成响应。"""

    code = 52208
    http_status = 422


def is_our_fault(error: OpenAIError) -> bool:
    """判断上游异常是否属于调用方配置或请求错误。

    Args: error。
    """
    return isinstance(error, OUR_FAULT)


# 允许记录的上游错误详情字段
_SAFE_DETAIL_KEYS = ("type", "code", "param", "n_prompt_tokens", "n_ctx")
_CONTEXT_OVERFLOW_CODES = frozenset(  # 上下文超长错误码
    {"exceed_context_size_error", "context_length_exceeded"}
)


def detail_of(error: OpenAIError) -> dict[str, str]:
    """提取上游异常中可安全记录的机器可读详情字段。

    Args: error。
    """
    body: object = getattr(error, "body", None)
    if not isinstance(body, dict):
        return {}
    outer = cast("dict[str, object]", body)
    inner = outer.get("error")
    payload = (
        cast("dict[str, object]", inner) if isinstance(inner, dict) else outer
    )
    found: dict[str, str] = {}
    for key in _SAFE_DETAIL_KEYS:
        value = payload.get(key)
        if isinstance(value, str | int) and not isinstance(value, bool):
            found[key] = str(value)
    return found


def reason_of(error: OpenAIError) -> str:
    """根据上游异常返回面向用户的失败原因文案。

    Args: error。
    """
    if isinstance(error, APIConnectionError):
        return "连不上模型端点"
    if isinstance(error, AuthenticationError):
        return "模型端点拒绝了凭据"
    if isinstance(error, PermissionDeniedError):
        return "模型端点拒绝了这次调用"
    if isinstance(error, BadRequestError):
        details = detail_of(error)
        is_context_overflow = (
            details.get("type") in _CONTEXT_OVERFLOW_CODES
            or details.get("code") in _CONTEXT_OVERFLOW_CODES
        )
        return (
            "模型上下文长度不足，请缩短输入或检查上下文窗口配置"
            if is_context_overflow
            else "模型端点认为请求不合法"
        )
    if isinstance(error, APIStatusError):
        return (
            reason_of_status(error.status_code)
            if isinstance(error, (NotFoundError, UnprocessableEntityError))
            else f"模型端点回了 {error.status_code}"
        )
    return "模型端点未响应"


# 调用方错误状态码
OUR_FAULT_STATUS: tuple[int, ...] = (400, 401, 403, 404, 422)

_STATUS_REASONS: dict[int, str] = {  # 状态码对应错误提示
    400: "模型端点认为请求不合法",
    401: "模型端点拒绝了凭据",
    403: "模型端点拒绝了这次调用",
    404: "模型端点上没有这个模型",
    422: "模型端点认为请求不合法",
    429: "模型端点在限流",
}


def is_our_fault_status(status: int) -> bool:
    """判断 HTTP 状态码是否属于调用方请求错误。

    Args: status。
    """
    return status in OUR_FAULT_STATUS


def reason_of_status(status: int) -> str:
    """根据 HTTP 状态码返回面向用户的失败原因文案。

    Args: status。
    """
    return _STATUS_REASONS.get(status, f"模型端点回了 {status}")


def classified_status(status: int) -> AppError:
    """将 HTTP 状态码映射为对应的模型异常。

    Args: status。
    """
    if is_our_fault_status(status):
        return ModelRejected(reason_of_status(status))
    return ModelUnavailable(reason_of_status(status))


def classified(error: OpenAIError) -> AppError:
    """将上游异常映射为对应的模型异常。

    Args: error。
    """
    if is_our_fault(error):
        return ModelRejected(reason_of(error))
    return ModelUnavailable(reason_of(error))
