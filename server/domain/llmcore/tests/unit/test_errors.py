"""验证模型错误分档、安全提示语、诊断明细提取与错误码唯一性契约。"""

import httpx
import pytest
from openai import (
    APIConnectionError,
    APIStatusError,
    AuthenticationError,
    BadRequestError,
    NotFoundError,
    OpenAIError,
    PermissionDeniedError,
    RateLimitError,
    UnprocessableEntityError,
)

import llmcore
from lib.errors import AppError
from llmcore.errors import (
    ModelRejected,
    ModelUnavailable,
    classified,
    classified_status,
    detail_of,
    is_our_fault,
    is_our_fault_status,
    reason_of,
    reason_of_status,
)

# 测试用占位请求对象
_REQUEST = httpx.Request("POST", "http://model-endpoint/v1/chat/completions")


def _status(code: int) -> httpx.Response:
    """构造指定状态码的模拟 HTTP 响应。

    Args: code。
    """
    return httpx.Response(code, request=_REQUEST)


def _auth() -> AuthenticationError:
    """构造模拟认证失败异常。"""
    return AuthenticationError("", response=_status(401), body=None)


def _forbidden() -> PermissionDeniedError:
    """构造模拟权限拒绝异常。"""
    return PermissionDeniedError("", response=_status(403), body=None)


def _bad_request(body: object = None) -> BadRequestError:
    """构造模拟请求非法异常。

    Args: body。
    """
    return BadRequestError("", response=_status(400), body=body)


def _rate_limited() -> RateLimitError:
    """构造模拟限流异常。"""
    return RateLimitError("", response=_status(429), body=None)


@pytest.mark.parametrize(
    "error", [_auth(), _forbidden(), _bad_request()], ids=["401", "403", "400"]
)
def test_our_own_mistakes_never_open_the_breaker(error: OpenAIError) -> None:
    """验证客户端自身请求错误被判为不可重试拒绝。

    Args: error。
    """
    assert is_our_fault(error) is True
    assert isinstance(classified(error), ModelRejected)


@pytest.mark.parametrize(
    "error",
    [
        _rate_limited(),
        APIConnectionError(request=_REQUEST),
        APIStatusError("", response=_status(503), body=None),
        OpenAIError("说不清"),
    ],
    ids=["429", "连不上", "503", "认不出"],
)
def test_downstream_trouble_is_retryable(error: OpenAIError) -> None:
    """验证下游限流、连接故障与服务端错误被判为可重试不可用。

    Args: error。
    """
    assert is_our_fault(error) is False
    made = classified(error)
    assert isinstance(made, ModelUnavailable)
    assert made.is_retryable is True


def test_an_unclassified_failure_still_reads_as_unavailable() -> None:
    """验证未分类异常默认归入下游不可用。"""
    assert isinstance(classified(OpenAIError("说不清")), ModelUnavailable)


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (APIConnectionError(request=_REQUEST), "连不上模型端点"),
        (_auth(), "模型端点拒绝了凭据"),
        (_forbidden(), "模型端点拒绝了这次调用"),
        (_bad_request(), "模型端点认为请求不合法"),
        (APIStatusError("", response=_status(503), body=None), "回了 503"),
        (OpenAIError("说不清"), "模型端点未响应"),
    ],
    ids=["连不上", "401", "403", "400", "503", "认不出"],
)
def test_the_reason_is_specific_enough_to_act_on(
    error: OpenAIError, expected: str
) -> None:
    """验证不同失败类别生成对应的可读原因描述。

    Args: error, expected。
    """
    assert expected in reason_of(error)


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (400, _bad_request()),
        (401, _auth()),
        (403, _forbidden()),
        (404, NotFoundError("", response=_status(404), body=None)),
        (422, UnprocessableEntityError("", response=_status(422), body=None)),
    ],
)
def test_the_status_bucket_agrees_with_the_exception_bucket(
    status: int, error: OpenAIError
) -> None:
    """验证 HTTP 状态码分档与异常分档结果一致。

    Args: status, error。
    """
    assert is_our_fault_status(status)
    assert is_our_fault(error)
    sdk = classified(error)
    http = classified_status(status)
    assert isinstance(sdk, ModelRejected)
    assert (sdk.code, sdk.is_retryable, sdk.message) == (
        http.code,
        http.is_retryable,
        http.message,
    )


@pytest.mark.parametrize("status", [429, 500, 502, 503])
def test_downstream_status_codes_are_the_retryable_bucket(status: int) -> None:
    """验证下游限流与服务端状态码归入可重试档位。

    Args: status。
    """
    assert is_our_fault_status(status) is False
    assert classified_status(status).is_retryable is True


def test_an_unnamed_status_still_says_which_one_it_was() -> None:
    """验证未具名状态码在提示语中保留状态码数值。"""
    assert "418" in reason_of_status(418)


def test_the_reason_never_leaks_the_endpoint() -> None:
    """验证失败提示语不泄漏上游端点地址。"""
    error = APIStatusError("", response=_status(500), body=None)
    assert "model-endpoint" not in reason_of(error)
    assert "http" not in reason_of(error)


@pytest.mark.parametrize("detail_key", ["type", "code"], ids=["type", "code"])
@pytest.mark.parametrize(
    "error_code", ["exceed_context_size_error", "context_length_exceeded"]
)
@pytest.mark.parametrize("is_nested", [True, False], ids=["nested", "flat"])
def test_context_overflow_has_an_actionable_safe_reason(
    detail_key: str, error_code: str, is_nested: bool
) -> None:
    """验证上下文超限错误生成安全且可操作的提示语。

    Args: detail_key, error_code, is_nested。
    """
    payload: dict[str, object] = {
        detail_key: error_code,
        "message": "request to http://private-model with key hunter2",
        "n_prompt_tokens": 7998,
        "n_ctx": 6656,
    }
    error = _bad_request({"error": payload} if is_nested else payload)

    reason = reason_of(error)

    assert reason == "模型上下文长度不足，请缩短输入或检查上下文窗口配置"
    made = classified(error)
    assert isinstance(made, ModelRejected)
    assert made.is_retryable is False
    assert str(made) == reason
    assert "private-model" not in reason
    assert "hunter2" not in reason


@pytest.mark.parametrize(
    "body",
    [
        {"error": {"type": "invalid_request_error"}},
        {"code": "invalid_parameter"},
        {"message": "context_length_exceeded"},
        {"error": {"message": "exceed_context_size_error"}},
    ],
    ids=["unknown-type", "unknown-code", "message-only", "nested-message"],
)
def test_unknown_bad_requests_keep_the_generic_reason(body: object) -> None:
    """验证未识别的请求错误保留通用原因提示。

    Args: body。
    """
    error = _bad_request(body)

    assert reason_of(error) == "模型端点认为请求不合法"


def test_the_machine_readable_detail_is_kept_for_the_log() -> None:
    """验证诊断明细提取保留结构化错误字段。"""
    error = BadRequestError(
        "",
        response=_status(400),
        body={
            "error": {
                "code": 400,
                "message": "request (9010 tokens) exceeds the available "
                "context size (6656 tokens), try increasing it",
                "type": "exceed_context_size_error",
                "n_prompt_tokens": 9010,
                "n_ctx": 6656,
            }
        },
    )

    made = detail_of(error)

    assert made["type"] == "exceed_context_size_error"
    assert made["n_prompt_tokens"] == "9010"
    assert made["n_ctx"] == "6656"


def test_the_free_text_message_never_reaches_the_log() -> None:
    """验证诊断明细过滤上游自由文本消息字段。"""
    error = BadRequestError(
        "",
        response=_status(400),
        body={"error": {"type": "x", "message": "你的点位密码是 hunter2"}},
    )

    assert "message" not in detail_of(error)


def test_a_body_less_rejection_yields_nothing_rather_than_blowing_up() -> None:
    """验证无响应体的拒绝错误返回空诊断字典。"""
    assert detail_of(_bad_request()) == {}


def _own_codes() -> dict[str, list[int]]:
    """收集领域包内各应用错误子类声明的错误码。"""
    found: dict[str, list[int]] = {}
    pending: list[type[AppError]] = [AppError]
    while pending:
        cls = pending.pop()
        pending.extend(cls.__subclasses__())
        if cls.__module__.startswith("llmcore") and "code" in vars(cls):
            found.setdefault(cls.__qualname__, []).append(int(cls.code))
    return found


def test_every_llmcore_error_code_is_unique() -> None:
    """验证领域包内声明的所有错误码互不重复。"""
    assert llmcore.RerankUnavailable is not None
    codes = [code for many in _own_codes().values() for code in many]
    assert codes
    assert len(codes) == len(set(codes))
