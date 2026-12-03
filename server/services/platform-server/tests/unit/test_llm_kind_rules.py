"""接入形态与用途配不配得上，一处判定。

守的是那条**静默**的错配：把知识库的用途指给一路只有助手接得了的供应商时，
分配写得进去、界面上显示配好了，而知识库那一侧永远沿用环境变量那一档——
两边代码单看都对，只有这条闸看得见。
"""

from dataclasses import replace

import pytest

from platform_server.apps.llm_providers.enums import (
    DEFAULT_RERANK_DIALECT,
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_FUNASR,
    PROVIDER_KIND_MINERU,
    PROVIDER_KIND_OPENAI_COMPAT,
    ProviderKindSpec,
    PurposeSpec,
    provider_kind_of,
    purpose_of,
)
from platform_server.apps.llm_providers.rules import (
    allowed_options,
    default_effort_of,
    options_mismatch,
    purpose_mismatch,
    rerank_dialect_of,
)


def _kind(code: str) -> ProviderKindSpec:
    found = provider_kind_of(code)
    assert found is not None
    return found


def _purpose(code: str) -> PurposeSpec:
    found = purpose_of(code)
    assert found is not None
    return found


@pytest.mark.parametrize(
    "purpose",
    ["assistant.chat", "assistant.summary", "knowledge.chat"],
)
def test_the_endpoint_kind_serves_every_consumer(purpose: str) -> None:
    assert (
        purpose_mismatch(
            _kind(PROVIDER_KIND_OPENAI_COMPAT),
            _purpose(purpose),
        )
        is None
    )


def test_the_login_kind_serves_both_consumers() -> None:
    """⚠ 加一个消费方的前提是**它真接得了**（ADR-0041）：光在这里放行只会让
    界面上分配得上、那一侧永远沿用环境变量那一档，而两边代码单看都对。
    知识库那一侧接得了它，由 `llm_adapters.KIND_BUILDERS` 与那组用例证明。"""
    for purpose in ("assistant.chat", "knowledge.chat"):
        assert (
            purpose_mismatch(
                _kind(PROVIDER_KIND_CODEX_OAUTH), _purpose(purpose)
            )
            is None
        )


def test_workflow_chat_requires_an_explicit_assignment() -> None:
    spec = _purpose("assistant.workflow")
    assert spec.kind == "chat"
    assert spec.consumer == "assistant"
    assert not spec.is_vision_required
    assert not spec.has_env_default
    for kind in (PROVIDER_KIND_OPENAI_COMPAT, PROVIDER_KIND_CODEX_OAUTH):
        assert purpose_mismatch(_kind(kind), spec) is None
    for kind in (PROVIDER_KIND_MINERU, PROVIDER_KIND_FUNASR):
        assert purpose_mismatch(_kind(kind), spec) is not None


def test_the_login_kind_is_rejected_for_embeddings() -> None:
    rejected = purpose_mismatch(
        _kind(PROVIDER_KIND_CODEX_OAUTH),
        _purpose("assistant.embedding"),
    )
    assert rejected is not None
    assert "embedding" in rejected


def test_the_login_kind_serves_chat() -> None:
    assert (
        purpose_mismatch(
            _kind(PROVIDER_KIND_CODEX_OAUTH),
            _purpose("assistant.chat"),
        )
        is None
    )


@pytest.mark.parametrize(
    ("options", "expected"),
    [
        (None, None),
        ({}, None),
        ({"default_effort": "high"}, "high"),
        # ⚠ 非字符串一律当没配：这一格要原样进请求体，塞个数字进去是一条 400
        ({"default_effort": 3}, None),
    ],
)
def test_the_configured_effort_is_read_defensively(
    options: dict[str, object] | None, expected: str | None
) -> None:
    assert default_effort_of(options) == expected


def test_the_endpoint_kind_serves_the_rerank_purpose() -> None:
    assert (
        purpose_mismatch(
            _kind(PROVIDER_KIND_OPENAI_COMPAT), _purpose("knowledge.rerank")
        )
        is None
    )


def test_the_login_kind_is_rejected_for_rerank() -> None:
    """⚠ 钉的是**它到底为什么被拒**，不是「被拒了就行」。

    `purpose_mismatch` 有两条理由择一返回，而 Codex 那一路的 `consumers` 是
    全集、`model_kinds` 只有 chat——所以拦截落在「没有这一档模型」上。
    只钉「被拒了」的用例，在两条理由互换时既不红也没发现口径变了。
    """
    rejected = purpose_mismatch(
        _kind(PROVIDER_KIND_CODEX_OAUTH), _purpose("knowledge.rerank")
    )
    assert rejected is not None
    assert "Codex 订阅" in rejected
    assert "rerank" in rejected


def test_a_kind_that_a_consumer_cannot_take_is_rejected_by_consumer() -> None:
    """另一条理由：消费方那一侧接不了这一形态。

    ⚠ 现有两种形态的 `consumers` 都是全集，所以这条分支**没有任何真实形态
    触发得到**——它是给「将来加一路只服务助手的形态」留的。不拿构造出来的
    形态钉住它，它就是一条没人验过的路：改坏了照样全绿。
    """
    only_assistant = replace(
        _kind(PROVIDER_KIND_OPENAI_COMPAT), consumers=("assistant",)
    )
    rejected = purpose_mismatch(only_assistant, _purpose("knowledge.rerank"))
    assert rejected is not None
    assert "knowledge" in rejected


@pytest.mark.parametrize(
    ("options", "expected"),
    [
        (None, DEFAULT_RERANK_DIALECT),
        ({}, DEFAULT_RERANK_DIALECT),
        # ⚠ 没配这一格的存量供应商打的正是默认那一套线形
        ({"default_effort": "high"}, DEFAULT_RERANK_DIALECT),
        ({"rerank_dialect": "dashscope"}, "dashscope"),
        ({"rerank_dialect": 7}, DEFAULT_RERANK_DIALECT),
        ({"rerank_dialect": ""}, DEFAULT_RERANK_DIALECT),
    ],
)
def test_the_configured_dialect_falls_back_to_the_default(
    options: dict[str, object] | None, expected: str
) -> None:
    assert rerank_dialect_of(options) == expected


def test_only_the_endpoint_kind_offers_a_rerank_dialect() -> None:
    """⚠ 形态之间的键不通用：混着存等于让一个形态读到另一个形态的取值。"""
    assert "rerank_dialect" in allowed_options(
        _kind(PROVIDER_KIND_OPENAI_COMPAT)
    )
    assert "rerank_dialect" not in allowed_options(
        _kind(PROVIDER_KIND_CODEX_OAUTH)
    )


@pytest.mark.parametrize("source", [4096, True, "4096", 0])
def test_mrl_source_dimension_requires_positive_json_integer(
    source: object,
) -> None:
    rejected = options_mismatch(
        _kind(PROVIDER_KIND_OPENAI_COMPAT),
        {"mrl_source_dimensions": source},
    )
    assert (rejected is None) == (source == 4096)
