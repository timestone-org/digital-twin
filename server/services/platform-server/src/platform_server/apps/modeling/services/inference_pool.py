"""提供模型推理与规则计算的隔离执行及超时控制能力。"""

import asyncio
import multiprocessing
from collections.abc import AsyncGenerator, Callable
from concurrent.futures import BrokenExecutor, ProcessPoolExecutor
from contextlib import asynccontextmanager
from functools import partial

from lib.errors import AppError, DependencyUnavailable
from lib.objectstore import ObjectStore
from platform_server.apps.modeling.services import artifact_io
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
)
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
    ArtifactLoadRejected,
    Prediction,
    RequiredArtifact,
    ScoreRows,
    score,
    verify_artifact,
)
from platform_server.apps.modeling.services.run_pool import NodePool

INFERENCE_TIMEOUT_S = 20.0  # 单次推理与规则计算超时秒数


@asynccontextmanager
async def _budget() -> AsyncGenerator[None]:
    """为单次推理或制品校验施加统一超时约束。"""
    try:
        async with asyncio.timeout(INFERENCE_TIMEOUT_S):
            yield
    except (TimeoutError, BrokenExecutor) as error:
        raise DependencyUnavailable("模型推理暂时不可用，请稍后重试") from error


class InferencePool:
    """管理隔离的模型推理执行器生命周期。"""

    def __init__(self) -> None:
        """初始化推理执行器状态与并发控制。"""
        self._pool: NodePool | None = None
        self._closed = False
        self._download = asyncio.Semaphore(1)

    async def _run[Result](
        self, work: Callable[[], Result | AppError]
    ) -> Result:
        """提交任务至隔离执行器并返回结果。Args: work。"""
        if self._closed:
            raise DependencyUnavailable("模型推理进程正在停止")
        if self._pool is None:
            self._pool = NodePool(
                lambda: ProcessPoolExecutor(
                    max_workers=1,
                    mp_context=multiprocessing.get_context("spawn"),
                )
            )
        result = await self._pool.run(work)
        if isinstance(result, AppError):
            raise result
        return result

    async def calculate[Result](
        self, work: Callable[[], Result | AppError]
    ) -> Result:
        """执行冻结的规则计算任务。Args: work。"""
        async with _budget():
            return await self._run(work)

    async def ensure_artifact(
        self,
        identity: ArtifactIdentity,
        store: ObjectStore,
    ) -> None:
        """校验并预加载指定模型制品。Args: identity, store。"""
        async with _budget():
            result = await self._run(partial(verify_artifact, identity))
            if isinstance(result, RequiredArtifact):
                async with self._download:
                    payload = await artifact_io.read_bytes(store, identity.key)
                    result = await self._run(
                        partial(verify_artifact, identity, payload)
                    )
            if isinstance(result, ArtifactLoadRejected):
                raise ArtifactRejected(result.reason)
            if isinstance(result, RequiredArtifact):
                raise RuntimeError("提供制品后仍无法加载模型制品")

    async def predict(
        self,
        rows: ScoreRows,
        identity: ArtifactIdentity | None,
        store: ObjectStore | None,
    ) -> Prediction:
        """执行批量模型预测并按需加载制品。Args: rows, identity, store。"""
        async with _budget():
            result = await self._run(partial(score, rows, identity))
            if not isinstance(result, RequiredArtifact):
                return result
            if identity is None or store is None:
                raise RuntimeError("模型工作进程请求了未绑定的制品")
            async with self._download:
                payload = await artifact_io.read_bytes(store, identity.key)
                result = await self._run(
                    partial(score, rows, identity, payload)
                )
                if isinstance(result, RequiredArtifact):
                    raise RuntimeError("提供制品后仍无法运行模型")
                return result

    async def close(self) -> None:
        """关闭推理执行器并释放关联资源。"""
        self._closed = True
        if self._pool is not None:
            self._pool.shutdown()
            self._pool = None
