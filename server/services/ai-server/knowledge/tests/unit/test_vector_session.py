"""知识库轻量向量会话路由键与判定辅助单元测试。"""

from types import SimpleNamespace
from typing import cast
from unittest.mock import MagicMock

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server import vector_session
from knowledge_server.apps.knowledge.crud import session_route
from lib.db import AsyncMilvusClient


def _session_with_info(info: object) -> AsyncSession:
    """构造仅暴露指定 info 属性的模拟异步会话。Args: info。"""
    return cast("AsyncSession", SimpleNamespace(info=info))


def test_vector_session_of_returns_bound_session_or_falls_back() -> None:
    """验证向量会话解析在绑定、未绑定及非映射上下文下的返回行为。"""
    plain = _session_with_info(None)
    assert vector_session.vector_session_of(plain) is plain

    wrong_type = _session_with_info({vector_session.VECTOR_SESSION_KEY: "bad"})
    assert vector_session.vector_session_of(wrong_type) is wrong_type

    dedicated = MagicMock(spec=AsyncSession)
    bound = _session_with_info({vector_session.VECTOR_SESSION_KEY: dedicated})
    assert vector_session.vector_session_of(bound) is dedicated


def test_milvus_client_of_and_is_milvus_vector_detect_binding() -> None:
    """验证 Milvus 客户端提取与判定函数对绑定与非映射状态的识别。"""
    no_mapping = _session_with_info("not-a-mapping")
    assert vector_session.milvus_client_of(no_mapping) is None
    assert vector_session.is_milvus_vector(no_mapping) is False

    wrong_type = _session_with_info(
        {vector_session.MILVUS_CLIENT_KEY: object()}
    )
    assert vector_session.milvus_client_of(wrong_type) is None
    assert vector_session.is_milvus_vector(wrong_type) is False

    client = MagicMock(spec=AsyncMilvusClient)
    bound = _session_with_info({vector_session.MILVUS_CLIENT_KEY: client})
    assert vector_session.milvus_client_of(bound) is client
    assert vector_session.is_milvus_vector(bound) is True


def test_is_split_vector_covers_colocated_pgvector_and_milvus() -> None:
    """验证分库判定覆盖同库复用、独立关系向量会话与 Milvus 三种形态。"""
    colocated = _session_with_info({})
    assert vector_session.is_split_vector(colocated) is False

    dedicated = MagicMock(spec=AsyncSession)
    split_pg = _session_with_info(
        {vector_session.VECTOR_SESSION_KEY: dedicated}
    )
    assert vector_session.is_split_vector(split_pg) is True

    client = MagicMock(spec=AsyncMilvusClient)
    split_milvus = _session_with_info(
        {vector_session.MILVUS_CLIENT_KEY: client}
    )
    assert vector_session.is_split_vector(split_milvus) is True


def test_session_route_reexports_lightweight_vector_session_helpers() -> None:
    """验证 crud.session_route 向后兼容重导出全部轻量会话路由符号。"""
    assert session_route.VECTOR_SESSION_KEY == vector_session.VECTOR_SESSION_KEY
    assert session_route.MILVUS_CLIENT_KEY == vector_session.MILVUS_CLIENT_KEY
    assert session_route.vector_session_of is vector_session.vector_session_of
    assert session_route.milvus_client_of is vector_session.milvus_client_of
    assert session_route.is_milvus_vector is vector_session.is_milvus_vector
    assert session_route.is_split_vector is vector_session.is_split_vector
