"""提供当前用户权限内的点位混合搜索能力，语义能力不可用时退回关键词搜索。"""

import uuid
from contextlib import AsyncExitStack
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient
from lib.logging import get_logger
from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.errors import PointSearchTimedOut
from platform_server.apps.collect.schemas.point_search import (
    PointMatchesOut,
    PointMatchOut,
)
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
    PointSessions,
    embed_texts,
    load_profile,
)
from platform_server.apps.collect.services.point_embedding_state import (
    resolve_runtime_state,
)

_logger = get_logger("platform.collect.search")


@dataclass(frozen=True)
class PointSearch:
    """提供点位混合搜索与关键词降级查询能力。"""

    database: PointSessions
    ai: AiClient | None
    vector_database: PointSessions | None = None
    vector_client: AsyncMilvusClient | None = None

    @property
    def _has_split_vector(self) -> bool:
        """判断是否配置了独立于关系主库的向量存储连接池或客户端。"""
        return self.vector_client is not None or (
            self.vector_database is not None
            and self.vector_database is not self.database
        )

    async def _open_sessions(
        self, stack: AsyncExitStack
    ) -> tuple[AsyncSession, AsyncSession]:
        """按是否分库打开关系库与向量库会话。Args: stack。"""
        session = await stack.enter_async_context(self.database.session())
        if (
            self.vector_client is not None
            or self.vector_database is None
            or self.vector_database is self.database
        ):
            return session, session
        vector_session = await stack.enter_async_context(
            self.vector_database.session()
        )
        return session, vector_session

    async def search(
        self, query: str, source_id: uuid.UUID | None, limit: int
    ) -> PointMatchesOut:
        """检索匹配点位并返回模式与说明。Args: query, source_id, limit。"""
        signature, probe, note = await self._prepare_probe(query)
        parameters: point_semantic.PointSearchParameters = {
            "query": query,
            "source_id": source_id,
            "limit": limit,
            "signature": signature,
            "probe": probe,
        }
        rows, pending_count, degraded_note = await self._search(parameters)
        degraded = degraded_note is not None
        if degraded_note is not None:
            note = degraded_note
        if note is None and pending_count:
            note = (
                f"有 {pending_count} 个点位正在等待语义索引，仍参与关键词匹配"
            )
        return PointMatchesOut(
            items=[PointMatchOut.model_validate(row) for row in rows],
            mode="hybrid" if probe is not None and not degraded else "keyword",
            pending_count=pending_count,
            note=note,
        )

    async def _prepare_probe(
        self, query: str
    ) -> tuple[str | None, list[float] | None, str | None]:
        """准备查询所需的语义向量与状态说明。Args: query。"""
        try:
            profile = await load_profile(self.ai)
        except Exception as error:
            _logger.warning(
                "point_search_embedding_failed",
                "语义搜索暂不可用",
                error_type=type(error).__name__,
            )
            return None, None, "语义检索暂不可用，本次仅按关键词查找"
        if profile is None:
            note = (
                "未分配智能搜索嵌入模型，本次仅按关键词查找"
                if self.ai is not None
                else None
            )
            return None, None, note
        return await self._probe_for_profile(profile, query)

    async def _probe_for_profile(
        self, profile: PointEmbeddingProfile, query: str
    ) -> tuple[str | None, list[float] | None, str | None]:
        """按当前嵌入配置生成查询向量或降级说明。Args: profile, query。"""
        try:
            async with AsyncExitStack() as stack:
                session, vector_session = await self._open_sessions(stack)
                if self.vector_client is not None:
                    runtime = await resolve_runtime_state(
                        session,
                        profile,
                        should_bootstrap=False,
                        vector_client=self.vector_client,
                    )
                else:
                    runtime = await resolve_runtime_state(
                        session,
                        profile,
                        should_bootstrap=False,
                        vector_session=vector_session,
                    )
        except Exception as error:
            if not self._has_split_vector:
                raise
            _logger.warning(
                "point_search_vector_store_unavailable",
                "独立向量库暂不可用，已降级为关键词检索",
                error_type=type(error).__name__,
            )
            return None, None, "语义检索暂不可用，本次仅按关键词查找"
        if runtime.is_rebuild_required:
            return (
                profile.signature,
                None,
                "智能搜索嵌入模型已更改，待重新生成向量后生效，本次仅按关键词查找",
            )
        storage_signature = runtime.storage_signature or profile.signature
        try:
            probe = (await embed_texts(profile, [query]))[0]
        except Exception as error:
            _logger.warning(
                "point_search_embedding_failed",
                "语义搜索暂不可用",
                error_type=type(error).__name__,
            )
            return (
                storage_signature,
                None,
                "语义检索暂不可用，本次仅按关键词查找",
            )
        return storage_signature, probe, None

    async def _search(
        self, parameters: point_semantic.PointSearchParameters
    ) -> tuple[list[dict[str, object]], int, str | None]:
        """执行点位检索并在超时或独立向量库不可达时退回关键词模式。

        Args: parameters。
        """
        try:
            rows, pending = await self._query(parameters)
            return rows, pending, None
        except PointSearchTimedOut:
            if self.vector_client is not None:
                if (
                    parameters["probe"] is None
                    and parameters["signature"] is None
                ):
                    raise
                _logger.warning(
                    "point_search_query_timed_out",
                    "语义检索超时，转为关键词检索",
                )
                rows, pending = await self._query(
                    {**parameters, "probe": None, "signature": None}
                )
                return rows, pending, "语义检索超时，本次仅按关键词查找"
            if parameters["probe"] is None:
                raise
            _logger.warning(
                "point_search_query_timed_out",
                "语义检索超时，转为关键词检索",
            )
            rows, pending = await self._query({**parameters, "probe": None})
            return rows, pending, "语义检索超时，本次仅按关键词查找"
        except Exception as error:
            if not self._has_split_vector or (
                parameters["probe"] is None and parameters["signature"] is None
            ):
                raise
            _logger.warning(
                "point_search_vector_failed",
                "语义检索链路异常，降级为纯关键词检索",
                error_type=type(error).__name__,
            )
            rows, pending = await self._query(
                {**parameters, "probe": None, "signature": None}
            )
            return rows, pending, "语义检索暂不可用，本次仅按关键词查找"

    async def _query(
        self, parameters: point_semantic.PointSearchParameters
    ) -> tuple[list[dict[str, object]], int]:
        """执行单次点位检索查询。Args: parameters。"""
        async with AsyncExitStack() as stack:
            if parameters["signature"] is None and parameters["probe"] is None:
                session = await stack.enter_async_context(
                    self.database.session()
                )
                return await point_semantic.search(
                    session, parameters, vector_session=session
                )
            session, vector_session = await self._open_sessions(stack)
            if self.vector_client is not None:
                return await point_semantic.search(
                    session, parameters, vector_client=self.vector_client
                )
            return await point_semantic.search(
                session, parameters, vector_session=vector_session
            )
