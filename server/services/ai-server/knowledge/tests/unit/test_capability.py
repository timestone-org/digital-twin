"""验证知识库能力面报告的索引、解析、重排与配置上限契约。"""

from dataclasses import dataclass

import pytest
from pydantic import SecretStr

from knowledge_server.apps.knowledge.services.capability import (
    EXTERNAL_PARSER_ABSENT,
    NO_RERANK_REASON,
    RERANK_FAILING_REASON,
    ModelLanes,
    capability_of,
    index_capability_of,
    parsing_capability_of,
    rerank_capability_of,
)
from knowledge_server.apps.knowledge.services.indexing import PGVECTOR, TRGM
from knowledge_server.apps.knowledge.services.parsing import (
    ParsedDocument,
    RawItem,
)
from knowledge_server.apps.knowledge.services.reranking import NullReranker
from knowledge_server.settings import Settings

PLACEHOLDER = "knowledge-test"  # 测试占位配置值
COLUMN_DIMENSIONS = 1536  # 测试向量列维度


@dataclass(frozen=True)
class _FakeRemote:
    """提供固定元数据的模拟外部解析后端。"""

    name: str = "fake-remote"
    suffixes: tuple[str, ...] = (".pdf",)
    media_types: tuple[str, ...] = ("application/pdf",)

    async def parse_remote(
        self, raw: RawItem, timeout_s: float
    ) -> ParsedDocument:
        """占位实现，当前测试不会执行远程解析。

        Args: raw, timeout_s。
        """
        raise NotImplementedError


@pytest.fixture
def settings() -> Settings:
    """提供能力面单元测试所需的最小配置实例。"""
    return Settings(  # pyright: ignore[reportArgumentType]
        postgres_host=PLACEHOLDER,
        postgres_user=PLACEHOLDER,
        postgres_password=SecretStr(PLACEHOLDER),
        postgres_db=PLACEHOLDER,
        redis_host=PLACEHOLDER,
        objectstore_endpoint="http://knowledge-test:9000",
        objectstore_bucket=PLACEHOLDER,
        objectstore_access_key=SecretStr(PLACEHOLDER),
        objectstore_secret_key=SecretStr("s" * 16),
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
    )


def test_both_lanes_are_reported_by_name() -> None:
    """验证索引能力面同时报告向量与关键词检索通道名称。"""
    out = index_capability_of(COLUMN_DIMENSIONS)
    assert (out.vector, out.keyword) == (PGVECTOR, TRGM)
    assert out.reason == ""


def test_a_dimension_gap_is_reported_before_any_upload() -> None:
    """验证向量列维度与模型维度不一致时报告具体原因与配置项。"""
    out = index_capability_of(COLUMN_DIMENSIONS, model_dimensions=1024)
    assert "1536" in out.reason
    assert "1024" in out.reason
    assert "KNOWLEDGE_EMBEDDING_DIMENSIONS" in out.reason


def test_no_embedding_lane_reports_no_dimension_gap() -> None:
    """验证未配置嵌入模型时不误报向量维度不匹配。"""
    assert (
        index_capability_of(COLUMN_DIMENSIONS, model_dimensions=0).reason == ""
    )


def test_the_local_parser_lane_is_reported_by_name() -> None:
    """验证解析能力面报告内置本地解析后端名称。"""
    made = parsing_capability_of(())
    assert "docx" in made.local_backends
    assert "text" in made.local_backends


def test_an_absent_external_parser_lane_says_why() -> None:
    """验证未接入外部解析后端时给出缺失原因。"""
    made = parsing_capability_of(())
    assert made.external_backends == []
    assert made.reason == EXTERNAL_PARSER_ABSENT


def test_a_connected_external_parser_lane_reports_no_reason() -> None:
    """验证已接入外部解析后端时返回其名称且无异常原因。"""
    made = parsing_capability_of((_FakeRemote(),), ())
    assert made.external_backends == ["fake-remote"]
    assert made.reason == ""


def test_an_absent_rerank_lane_says_why(settings: Settings) -> None:
    """验证未接入重排通道时能力面标明禁用及原因。

    Args: settings。
    """
    out = capability_of(settings)
    assert out.rerank.is_enabled is False
    assert out.rerank.model == ""
    assert "知识库重排" in out.rerank.reason


def test_a_connected_rerank_lane_names_its_model(settings: Settings) -> None:
    """验证已接入重排通道时报告启用状态与模型名。

    Args: settings。
    """
    out = capability_of(
        settings,
        lanes=ModelLanes(
            is_embedding_enabled=True,
            is_model_enabled=True,
            is_rerank_enabled=True,
            rerank_model="gte-rerank-v2",
        ),
    )
    assert out.rerank.is_enabled is True
    assert out.rerank.model == "gte-rerank-v2"
    assert out.rerank.reason == ""


def test_a_rerank_lane_that_is_connected_and_healthy_says_nothing() -> None:
    """验证健康可用的重排通道不返回异常原因。"""
    made = rerank_capability_of(
        ModelLanes(
            is_embedding_enabled=True,
            is_model_enabled=True,
            is_rerank_enabled=True,
            rerank_model="bge-reranker",
        )
    )
    assert made.is_enabled is True
    assert made.reason == ""


def test_a_rerank_lane_that_is_never_connected_says_so() -> None:
    """验证未接入重排通道时返回未配置原因。"""
    made = rerank_capability_of(
        ModelLanes(is_embedding_enabled=True, is_model_enabled=True)
    )
    assert made.is_enabled is False
    assert made.reason == NO_RERANK_REASON


def test_a_connected_lane_that_keeps_failing_stops_claiming_it_is_fine() -> (
    None
):
    """验证持续失败的重排通道报告故障原因而非健康状态。"""
    made = rerank_capability_of(
        ModelLanes(
            is_embedding_enabled=True,
            is_model_enabled=True,
            is_rerank_enabled=True,
            is_rerank_failing=True,
            rerank_model="bge-reranker",
        )
    )
    assert made.is_enabled is True
    assert made.reason == RERANK_FAILING_REASON
    assert "端点" in made.reason


def test_the_null_lane_is_not_reported_as_failing() -> None:
    """验证空重排占位实现不会标记为失败状态。"""
    assert NullReranker().is_failing is False


def test_live_card_limit_follows_deployment(settings: Settings) -> None:
    """验证能力面返回的实时卡片上限跟随部署配置。

    Args: settings。
    """
    configured = settings.model_copy(update={"chat_max_active_live_cards": 37})
    assert capability_of(configured).chat_max_active_live_cards == 37
