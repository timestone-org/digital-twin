"""提供建模领域对应的台账分析模型加载与编译能力。"""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError, DependencyUnavailable
from lib.objectstore import ObjectStore
from platform_server.apps.dataset.services import (
    AnalysisModel,
    AnalysisProvider,
    AnalysisUnavailable,
    FormulaError,
    LoadedModels,
    PredictArg,
    Sessions,
)
from platform_server.apps.modeling.crud import (
    binding_crud,
    model_artifact_crud,
    model_version_crud,
)
from platform_server.apps.modeling.errors import (
    DeploymentUnservable,
    PredictRequestInvalid,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelVersion,
)
from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
    CHANNEL_JSON,
    OperatorError,
)
from platform_server.apps.modeling.services import artifact_io
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
)
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
    ScoreRows,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_text
from platform_server.apps.modeling.services.serving import (
    CompiledModel,
    PredictionRow,
    compile_model,
    validate_serving_shape,
)

PROVIDER_CODE = "modeling"  # 建模分析提供者标识


@dataclass(frozen=True)
class _FormulaModel:
    """适配同步编译模型至台账公式求值接口。"""

    compiled: CompiledModel

    @property
    def should_batch(self) -> bool:
        """指示模型是否支持批量求值。"""
        return self.compiled.should_batch

    @property
    def entry_dtypes(self) -> tuple[str, ...]:
        """返回模型入口列的数据类型序列。"""
        return self.compiled.entry_dtypes

    def predict(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        """执行单行公式求值。Args: args, at。"""
        try:
            return self.compiled.predict(args, at)
        except OperatorError as error:
            raise FormulaError(str(error)) from error

    def predict_many(
        self, rows: Sequence[tuple[Sequence[PredictArg], datetime | None]]
    ) -> list[float | None]:
        """执行多行批量公式求值。Args: rows。"""
        try:
            return self.compiled.predict_many(rows)
        except OperatorError as error:
            raise FormulaError(str(error)) from error


@dataclass(frozen=True)
class _AsyncFormulaModel:
    """适配二进制模型至台账异步公式求值接口。"""

    serving: dict[str, Any]
    identity: ArtifactIdentity
    store: ObjectStore
    inference: InferencePool
    entry_dtypes: tuple[str, ...]

    @property
    def should_batch(self) -> bool:
        """指示模型是否支持批量求值。"""
        return True

    def predict(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        """拒绝同步求值调用，要求使用异步求值路径。Args: args, at。"""
        del args, at
        raise FormulaError("二进制模型需在异步求值路径中运行")

    async def predict_async(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        """执行单行异步公式求值。Args: args, at。"""
        answers = await self.predict_many_async([(args, at)])
        return answers[0]

    async def predict_many_async(
        self, rows: Sequence[tuple[Sequence[PredictArg], datetime | None]]
    ) -> list[float | None]:
        """执行多行异步批量公式求值。Args: rows。"""
        score_rows: list[PredictionRow] = [
            (list(args), at) for args, at in rows
        ]
        try:
            return await self.inference.predict(
                ScoreRows(self.serving, score_rows), self.identity, self.store
            )
        except (
            DeploymentUnservable,
            PredictRequestInvalid,
            DependencyUnavailable,
        ) as error:
            raise FormulaError(error.message) from error
        except OperatorError as error:
            raise FormulaError(str(error)) from error


def compile_for_formula(
    serving: dict[str, Any], *, estimator: object | None = None
) -> AnalysisModel:
    """编译面向台账公式求值的模型适配器。Args: serving, estimator。"""
    return _FormulaModel(compile_model(serving, estimator=estimator))


@dataclass(frozen=True)
class _Plan:
    """描述单个模型版本加载所需的服务定义与产物元信息。"""

    serving: dict[str, Any]
    #: 可选的二进制产物元信息
    artifact: dict[str, Any] | None


@dataclass(frozen=True)
class ModelingAnalysisProvider(AnalysisProvider):
    """将公式库条目标识解析为可执行的分析模型。"""

    store: ObjectStore | None = None
    #: 已加载模型产物缓存
    cache: artifact_io.ArtifactCache = field(
        default_factory=artifact_io.ArtifactCache
    )
    #: 二进制模型推理执行器
    inference: InferencePool | None = None

    @property
    def code(self) -> str:
        """返回提供者标识。"""
        return PROVIDER_CODE

    async def load(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """批量加载并编译指定公式标识对应的模型。Args: sessions, codes。"""
        return await self._load(sessions, codes, is_preview=False)

    async def load_preview(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """批量加载仅用于预览的 JSON 模型。Args: sessions, codes。"""
        return await self._load(sessions, codes, is_preview=True)

    async def _load(
        self, sessions: Sessions, codes: frozenset[str], *, is_preview: bool
    ) -> LoadedModels:
        """按指定模式批量查询并编译模型。

        Args: sessions, codes, is_preview。
        """
        planned: dict[str, _Plan | AnalysisUnavailable] = {}
        async with sessions.session() as session:
            bindings = await binding_crud.list_by_codes(
                session, tuple(sorted(codes))
            )
            found = {binding.fx_code: binding for binding in bindings}
            for code in codes:
                planned[code] = await self._plan(
                    session, found.get(code), is_preview=is_preview
                )
        loaded: dict[str, AnalysisModel | AnalysisUnavailable] = {}
        for code, plan in planned.items():
            loaded[code] = (
                await self._compiled(plan) if isinstance(plan, _Plan) else plan
            )
        return loaded

    async def _plan(
        self,
        session: AsyncSession,
        binding: ModelingBinding | None,
        *,
        is_preview: bool,
    ) -> _Plan | AnalysisUnavailable:
        """解析单条公式绑定对应的版本配置或不可用原因。

        Args: session, binding, is_preview。
        """
        if binding is None:
            return AnalysisUnavailable(reason="模型未绑定")
        if not binding.is_enabled:
            return AnalysisUnavailable(reason="模型绑定已停用")
        version = await model_version_crud.get(
            session, binding.model_version_id
        )
        if version is None:
            return AnalysisUnavailable(reason="绑定指向的模型版本已不存在")
        refusal = _refusal_of(version, is_preview=is_preview)
        if refusal is not None:
            return refusal
        try:
            artifact = (
                None if is_preview else await self._artifact(session, version)
            )
        except ArtifactRejected as error:
            return AnalysisUnavailable(reason=str(error))
        return _Plan(serving=dict(version.serving_json), artifact=artifact)

    async def _compiled(
        self, plan: _Plan
    ) -> AnalysisModel | AnalysisUnavailable:
        """编译单个已解析的模型版本计划。Args: plan。"""
        if (
            plan.artifact is not None
            and self.store is not None
            and self.inference is not None
        ):
            return await self._compiled_async(
                plan.serving, plan.artifact, self.store, self.inference
            )
        try:
            estimator = (
                None
                if plan.artifact is None or self.store is None
                else await artifact_io.fetch(
                    self.store, plan.artifact, self.cache
                )
            )
            return compile_for_formula(plan.serving, estimator=estimator)
        except ArtifactRejected as error:
            return AnalysisUnavailable(reason=str(error))
        except OperatorError as error:
            return AnalysisUnavailable(reason=str(error))

    async def _compiled_async(
        self,
        serving: dict[str, Any],
        artifact: dict[str, Any],
        store: ObjectStore,
        inference: InferencePool,
    ) -> AnalysisModel | AnalysisUnavailable:
        """构造二进制模型对应的异步公式适配器。

        Args: serving, artifact, store, inference。
        """
        identity = _identity_of(artifact)
        try:
            entry_dtypes = validate_serving_shape(serving)
            await inference.ensure_artifact(identity, store)
        except (ArtifactRejected, OperatorError) as error:
            return AnalysisUnavailable(reason=str(error))
        except AppError as error:
            return AnalysisUnavailable(reason=error.message)
        return _AsyncFormulaModel(
            serving=serving,
            identity=identity,
            store=store,
            inference=inference,
            entry_dtypes=entry_dtypes,
        )

    async def _artifact(
        self, session: AsyncSession, version: ModelVersion
    ) -> dict[str, Any] | None:
        """读取二进制模型版本对应的产物元信息。Args: session, version。"""
        if version.serving_channel != CHANNEL_BINARY:
            return None
        if self.store is None:
            raise ArtifactRejected("本部署没有配对象存储，这个模型用不了")
        row = await model_artifact_crud.get_by_version(session, version.id)
        if row is None:
            raise ArtifactRejected("这个模型版本没有留下模型产物，请重新发布")
        return {
            "object_key": row.object_key,
            "digest": row.digest,
            "format_version": row.format_version,
            "runtime": dict(row.runtime_json),
        }


def _identity_of(meta: dict[str, Any]) -> ArtifactIdentity:
    """从产物元信息构造制品标识。Args: meta。"""
    raw_version = meta.get("format_version")
    version = (
        raw_version
        if isinstance(raw_version, int) and not isinstance(raw_version, bool)
        else 0
    )
    return ArtifactIdentity(
        key=as_text(meta.get("object_key")),
        digest=as_text(meta.get("digest")),
        version=version,
        runtime={
            key: str(value)
            for key, value in as_dict(meta.get("runtime")).items()
        },
    )


def _refusal_of(
    version: ModelVersion, *, is_preview: bool
) -> AnalysisUnavailable | None:
    """判断模型版本是否不可用并返回原因。Args: version, is_preview。"""
    if not version.servable:
        return AnalysisUnavailable(
            reason=version.unservable_reason or "这个模型版本不可上线"
        )
    if is_preview and version.serving_channel != CHANNEL_JSON:
        return AnalysisUnavailable(
            reason="二进制模型请通过台账重算查看结果，公式预览暂不支持"
        )
    return None
