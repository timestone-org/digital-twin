"""使用业务只读证据和固定技能生成工作流建议。"""

import asyncio
import json
from collections.abc import AsyncGenerator
from contextlib import aclosing
from pathlib import Path
from typing import Literal, cast

from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import JsonValue, ValidationError

from ai_assistant.apps.workflow.catalog import (
    OPERATORS,
    OperatorSpec,
    graph_is_supported,
    prompt_catalog,
)
from ai_assistant.apps.workflow.errors import (
    WorkflowEvidenceNotFound,
    WorkflowPromptTooLarge,
    WorkflowProposalTimedOut,
    WorkflowProposalUnavailable,
)
from ai_assistant.apps.workflow.feedback import (
    read_feedback_context,
    reraise_evidence,
    saved_compute_key,
)
from ai_assistant.apps.workflow.schemas import (
    WorkflowProposal,
    WorkflowProposalIn,
    WorkflowProposalOut,
)
from ai_assistant.container import Container
from ai_assistant.upstream.platform import PlatformClient, PlatformUnavailable
from llmcore import ModelChoice
from llmcore.deltas import text_of
from llmcore.skills.loader import read_resource, read_skill

_PROPOSAL_BUDGET_S = 140  # 建议生成超时秒数
_MAX_REQUEST_CHARS = 36_000  # 请求上下文字符上限
_MAX_REPLY_CHARS = 100_000  # 模型回复字符上限
_MAX_DIALOGUE_CHARS = 3200  # 纯文本回复字符上限
_MODEL_CONTEXT_BOUND = 100_000  # 模型上下文字符上限
_MAX_CATALOG_CHARS = 28_000  # 算子目录字符上限
_CONTEXT_FIELD_MARGIN = 64  # 上下文结构预留字符数
_REPLY_BUDGET_TOKENS = 3500  # 回复预留令牌数
_CONTEXT_RESERVE_RATIO = 5  # 上下文预留分母
_CHARS_PER_MODEL_TOKEN = 2.5  # 令牌字符换算系数
_PRIVATE_KEYS = frozenset(  # 脱敏过滤的敏感键
    {
        "password",
        "apikey",
        "accesskey",
        "secret",
        "secretkey",
        "token",
        "accesstoken",
        "refreshtoken",
        "authorization",
        "cookie",
        "credentials",
    }
)
_SKILL_DIR = Path(__file__).parent / "skills" / "analysis-workflow"  # 技能目录
_PATTERNS = "references/analysis-patterns.md"  # 参考模式相对路径

WorkflowPhase = Literal["reading_context", "waiting_for_model", "validating"]


class _ModelReply(WorkflowProposalOut):
    """模型可在纯对话时省略提案。"""

    proposal: WorkflowProposal | None = None


def load_instructions() -> str:
    """启动时验证工作流技能和参考指引。"""
    skill = read_skill(_SKILL_DIR, None)
    patterns = read_resource(skill, _PATTERNS)
    return f"{skill.instructions()}\n\n{patterns}"


def _public_configuration(given: JsonValue) -> JsonValue:
    """过滤配置中的敏感字段。Args: given。"""
    if isinstance(given, list):
        return [_public_configuration(item) for item in given]
    if isinstance(given, dict):
        return {
            key: _public_configuration(value)
            for key, value in given.items()
            if "".join(char for char in key.lower() if char.isalnum())
            not in _PRIVATE_KEYS
        }
    return given


def _draft_context(request: WorkflowProposalIn) -> dict[str, object]:
    """生成去除敏感配置后的草稿上下文。Args: request。"""
    raw = request.graph.model_dump(mode="json")
    nodes = [
        {
            "id": item.id,
            "operator": item.operator,
            "alias": item.alias,
            "config": _public_configuration(item.config),
        }
        for item in request.graph.nodes
    ]
    return {"nodes": nodes, "edges": raw["edges"]}


def _json(data: object) -> str:
    """将数据编码为紧凑文本。Args: data。"""
    return json.dumps(
        data, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    )


def _parse_reply(text: str) -> WorkflowProposalOut:
    """解析并校验模型回复。Args: text。"""
    body = text.strip()
    if len(body) > _MAX_REPLY_CHARS:
        raise WorkflowProposalUnavailable("模型给出的候选方案过长，请缩小范围")
    if body.startswith("<think>"):
        _, _, body = body.partition("</think>")
        body = body.strip()
    if not body or "<think>" in body or "</think>" in body:
        raise WorkflowProposalUnavailable("模型未返回可显示的工作流回复")
    if body.startswith(("```", "{", "[")):
        return _parse_structured_reply(body)
    if len(body) > _MAX_DIALOGUE_CHARS:
        raise WorkflowProposalUnavailable("模型给出的回复过长，请缩小范围")
    return WorkflowProposalOut(reply=body, proposal=None)


def _parse_structured_reply(body: str) -> WorkflowProposalOut:
    """解析并校验结构化工作流回复。Args: body。"""
    if body.startswith("```"):
        language, _, content = body[:-3].partition("\n")
        if not body.endswith("```") or language.casefold() not in {
            "```",
            "```json",
        }:
            raise WorkflowProposalUnavailable("模型未返回可校验的工作流建议")
        body = content
    try:
        return _ModelReply.model_validate_json(body)
    except ValidationError as error:
        raise WorkflowProposalUnavailable(
            "模型未返回可校验的工作流建议"
        ) from error


def _dialogue_text(context: dict[str, object]) -> str:
    """提取当前问题与历史对话文本。Args: context。"""
    parts: list[str] = []
    question = context.get("question")
    if isinstance(question, str):
        parts.append(question)
    history = context.get("history")
    if isinstance(history, list):
        for raw_item in cast("list[object]", history):
            if isinstance(raw_item, dict):
                text = cast("dict[str, object]", raw_item).get("text")
                if isinstance(text, str):
                    parts.append(text)
    return "\n".join(parts)


def _model_prompt(
    context: dict[str, object],
    operators: list[OperatorSpec],
    instructions: str,
    context_tokens: int,
    relevant: tuple[str, ...],
) -> str:
    """按上下文预算构造模型提示。

    Args: context, operators, instructions, context_tokens, relevant。
    """
    reply_budget = min(
        _REPLY_BUDGET_TOKENS, context_tokens // _CONTEXT_RESERVE_RATIO
    )
    max_chars = min(
        _MODEL_CONTEXT_BOUND,
        int((context_tokens - reply_budget) * _CHARS_PER_MODEL_TOKEN),
    )
    raw = _json(context)
    budget = min(
        _MAX_CATALOG_CHARS,
        max_chars - len(raw) - len(instructions) - _CONTEXT_FIELD_MARGIN,
    )
    catalog = prompt_catalog(
        operators, relevant, _dialogue_text(context), budget
    )
    if catalog is None:
        raise WorkflowPromptTooLarge(
            "当前模型上下文不足，请缩小草稿范围或分配支持更长上下文的模型"
        )
    return _json({**context, "operator_catalog": catalog})


async def _read_catalog(
    platform: PlatformClient,
    headers: dict[str, str],
    request: WorkflowProposalIn,
) -> tuple[list[OperatorSpec], str | None]:
    """读取工作流算子目录与草稿计算标识。

    Args: platform, headers, request。
    """
    try:
        pipeline = await platform.workflow_pipeline(
            headers, request.pipeline_id
        )
        raw_catalog = await platform.workflow_operators(headers)
    except PlatformUnavailable as error:
        reraise_evidence(error)
    if pipeline is None:
        raise WorkflowEvidenceNotFound("工作流不存在")
    try:
        return OPERATORS.validate_python(raw_catalog), saved_compute_key(
            pipeline, request.graph
        )
    except ValidationError as error:
        raise PlatformUnavailable("平台算子目录无法识别") from error


async def _read_prompt(
    container: Container,
    headers: dict[str, str],
    request: WorkflowProposalIn,
    instructions: str,
) -> tuple[str, list[OperatorSpec]]:
    """汇总草稿与运行证据并生成模型提示。

    Args: container, headers, request, instructions。
    """
    context: dict[str, object] = {
        "graph": _draft_context(request),
        "history": [
            message.model_dump(mode="json") for message in request.history
        ],
        "question": request.prompt,
    }
    if len(_json(context)) > _MAX_REQUEST_CHARS:
        raise WorkflowPromptTooLarge("草稿和对话内容过长，请缩小本次建议的范围")
    operators, draft_key = await _read_catalog(
        container.platform, headers, request
    )
    evidence, evidence_codes = await read_feedback_context(
        container.platform, headers, request, draft_key
    )
    context.update(evidence)
    relevant = (
        *(node.operator for node in request.graph.nodes),
        *evidence_codes,
    )
    prompt = _model_prompt(
        context,
        operators,
        instructions,
        container.settings.model_context_tokens,
        relevant,
    )
    return prompt, operators


def _checked_reply(
    text: str, operators: list[OperatorSpec]
) -> WorkflowProposalOut:
    """解析回复并校验候选图的合法性。Args: text, operators。"""
    result = _parse_reply(text)
    if result.proposal is not None and not graph_is_supported(
        result.proposal, operators
    ):
        raise WorkflowProposalUnavailable(
            "候选图引用了未知算子或端口，或包含无效连线"
        )
    return result


async def generate_proposal(
    container: Container,
    headers: dict[str, str],
    request: WorkflowProposalIn,
    instructions: str,
) -> WorkflowProposalOut:
    """在固定预算内生成建议。

    Args: container, headers, request, instructions。
    """
    async with aclosing(
        proposal_updates(container, headers, request, instructions)
    ) as updates:
        async for update in updates:
            if isinstance(update, WorkflowProposalOut):
                return update
    raise WorkflowProposalUnavailable("模型未返回工作流回复")


async def proposal_updates(
    container: Container,
    headers: dict[str, str],
    request: WorkflowProposalIn,
    instructions: str,
) -> AsyncGenerator[WorkflowPhase | WorkflowProposalOut, None]:
    """报告生成建议的阶段并交回校验后的结果。

    Args: container, headers, request, instructions。
    """
    try:
        async with asyncio.timeout(_PROPOSAL_BUDGET_S):
            yield "reading_context"
            prompt, operators = await _read_prompt(
                container, headers, request, instructions
            )
            yield "waiting_for_model"
            answer = await container.workflow_model.respond(
                choice=ModelChoice(),
                messages=[SystemMessage(instructions), HumanMessage(prompt)],
                tools=(),
            )
            yield "validating"
            result = _checked_reply(text_of(answer), operators)
    except TimeoutError as error:
        raise WorkflowProposalTimedOut(
            "生成工作流建议超时，请稍后再试"
        ) from error
    yield result
