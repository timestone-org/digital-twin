"""知识库能力面装配，汇总当前实际可用的能力与状态。"""

from dataclasses import dataclass

from knowledge_server.apps.knowledge.models.knowledge_base import STRATEGIES
from knowledge_server.apps.knowledge.schemas import (
    CapabilityOut,
    IndexCapabilityOut,
    ParsingCapabilityOut,
    RerankCapabilityOut,
)
from knowledge_server.apps.knowledge.services.indexing import (
    MILVUS,
    PGVECTOR,
    TRGM,
)
from knowledge_server.apps.knowledge.services.parsing import (
    PARSERS,
    DocumentParser,
    ExternalParserBackend,
    accepted_suffixes,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalStrategy,
)
from knowledge_server.apps.knowledge.services.sources import (
    KnowledgeSource,
    source_kinds,
)
from knowledge_server.settings import Settings
from lib.db import MILVUS_CAPABILITIES

EXTERNAL_PARSER_ABSENT = (  # 外部解析服务未启用提示
    "这套部署没接外部解析服务（MinerU / PP-Structure 这一类）"
)


def index_capability_of(
    column_dimensions: int,
    model_dimensions: int = 0,
    *,
    supported_dimensions: frozenset[int] = frozenset(),
    vector_engine: str = PGVECTOR,
    max_dimensions: int = 0,
) -> IndexCapabilityOut:
    """生成检索索引能力及维度一致性状态（ADR-0045）。

    Args: column_dimensions, model_dimensions, supported_dimensions,
        vector_engine, max_dimensions。
    """
    return IndexCapabilityOut(
        vector=vector_engine,
        keyword=TRGM,
        reason=_dimension_gap(
            column_dimensions,
            model_dimensions,
            supported_dimensions,
            vector_engine=vector_engine,
            max_dimensions=max_dimensions,
        ),
    )


def _dimension_gap(
    column: int,
    model: int,
    supported: frozenset[int] = frozenset(),
    *,
    vector_engine: str = PGVECTOR,
    max_dimensions: int = 0,
) -> str:
    """返回向量维度不匹配提示信息，匹配或未启用时为空串。

    Args: column, model, supported, vector_engine, max_dimensions。
    """
    if vector_engine == MILVUS:
        upper = max_dimensions or MILVUS_CAPABILITIES.max_dimensions
        if model == 0 or 1 <= model <= upper:
            return ""
        return (
            f"当前 Milvus 向量库仅支持 1..{upper} 维，"
            f"而模型管理页上分配的嵌入模型算出来的是 {model} 维："
            "这样的文档一份都摄取不进来"
        )
    allowed = supported or frozenset({column})
    if model == 0 or model in allowed:
        return ""
    columns = "/".join(str(item) for item in sorted(allowed))
    return (
        f"这套部署的向量列是 {columns} 维，而模型管理页上分配的嵌入模型算出来的"
        f"是 {model} 维：这样的文档一份都摄取不进来。把 "
        "KNOWLEDGE_EMBEDDING_DIMENSIONS 改成模型的维数，重建向量表后重新解析"
    )


def parsing_capability_of(
    external: tuple[ExternalParserBackend, ...],
    parsers: tuple[DocumentParser, ...] = PARSERS,
) -> ParsingCapabilityOut:
    """生成文档解析能力及可用状态。

    Args: external, parsers。
    """
    return ParsingCapabilityOut(
        local_backends=[one.name for one in parsers],
        external_backends=[one.name for one in external],
        reason="" if external else EXTERNAL_PARSER_ABSENT,
    )


def ready_strategies(
    strategies: tuple[RetrievalStrategy, ...], *, is_model_enabled: bool
) -> list[str]:
    """筛选当前条件下可直接使用的检索策略名称（ADR-0035）。

    Args: strategies, is_model_enabled（对话模型是否启用）。
    """
    return [
        one.name
        for one in strategies
        if is_model_enabled or not one.is_llm_backed
    ]


RERANK_FAILING_REASON = (  # 重排服务连续失败提示
    "重排这一路接着，但连着几次没排成，已暂时短路——检索照常返回融合名次。"
    "去看一眼那个重排端点应不应答"
)

NO_RERANK_REASON = (  # 重排模型未分配提示
    "模型管理页上还没给「知识库重排」分配模型，本部署按融合名次给出结果"
)


@dataclass(frozen=True)
class ModelLanes:
    """各模型通道的当前启用状态与元信息（ADR-0039）。"""

    is_embedding_enabled: bool
    is_model_enabled: bool
    embedding_dimensions: int = 0  # 当前嵌入模型输出维度
    is_rerank_enabled: bool = False
    is_rerank_failing: bool = False  # 重排服务是否处于异常短路状态
    rerank_model: str = ""
    is_asr_enabled: bool = False


def rerank_capability_of(lanes: ModelLanes) -> RerankCapabilityOut:
    """生成重排能力及当前健康状态。

    Args: lanes。
    """
    if not lanes.is_rerank_enabled:
        return RerankCapabilityOut(is_enabled=False, reason=NO_RERANK_REASON)
    return RerankCapabilityOut(
        is_enabled=True,
        model=lanes.rerank_model,
        reason=RERANK_FAILING_REASON if lanes.is_rerank_failing else "",
    )


@dataclass(frozen=True)
class Installed:
    """当前部署已注册的来源、策略与外部解析后端集合。"""

    sources: tuple[KnowledgeSource, ...] = ()
    strategies: tuple[RetrievalStrategy, ...] = ()
    external_parsers: tuple[ExternalParserBackend, ...] = ()


def capability_of(
    settings: Settings,
    column_dimensions: int = 0,
    installed: Installed | None = None,
    lanes: ModelLanes | None = None,
    *,
    supported_dimensions: frozenset[int] = frozenset(),
    max_dimensions: int = 0,
) -> CapabilityOut:
    """汇总当前部署的知识库能力面响应。

    Args: settings, column_dimensions, installed, lanes, supported_dimensions,
        max_dimensions。
    """
    installed = installed or Installed()
    if lanes is None:
        lanes = ModelLanes(
            is_embedding_enabled=settings.embedding_enabled,
            is_model_enabled=settings.model_enabled,
            is_asr_enabled=settings.asr_enabled,
        )
    return CapabilityOut(
        is_embedding_enabled=lanes.is_embedding_enabled,
        is_model_enabled=lanes.is_model_enabled,
        is_asr_enabled=lanes.is_asr_enabled,
        chat_max_active_live_cards=settings.chat_max_active_live_cards,
        strategies=list(STRATEGIES),
        ready_strategies=ready_strategies(
            installed.strategies, is_model_enabled=lanes.is_model_enabled
        ),
        source_kinds=list(source_kinds(installed.sources)),
        accepted_suffixes=list(accepted_suffixes(installed.external_parsers)),
        parsing=parsing_capability_of(installed.external_parsers),
        index=index_capability_of(
            column_dimensions or settings.embedding_dimensions,
            lanes.embedding_dimensions,
            supported_dimensions=supported_dimensions,
            vector_engine=getattr(settings, "vector_engine", PGVECTOR),
            max_dimensions=max_dimensions,
        ),
        rerank=rerank_capability_of(lanes),
    )
