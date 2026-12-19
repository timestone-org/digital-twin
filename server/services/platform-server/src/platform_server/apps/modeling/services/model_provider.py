"""台账那个抽象的建模实现：按公式标识把模型版本编译成可调用对象。

⚠ 依赖方向：本模块编译期认识 `apps/dataset`，反过来永远不认识。装配点在
`app.py` 与 `worker.py` **两处**——注册表是进程内的，而重算可能落到任意 API
副本、也可能跑在 worker 上（docs/MODELING_DESIGN.md §3.2）。
⚠ 查库与下载分两段：库在一个会话里查完就关，对象存储的下载与反序列化在会话
之外做——在会话里下载会把池连接一直占到下载完（事务内禁外部 IO）。
"""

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

PROVIDER_CODE = "modeling"


@dataclass(frozen=True)
class _FormulaModel:
    """公式求值边界：透传类型与批量能力，将 OperatorError 转为 FormulaError。"""

    compiled: CompiledModel

    @property
    def should_batch(self) -> bool:
        return self.compiled.should_batch

    @property
    def entry_dtypes(self) -> tuple[str, ...]:
        return self.compiled.entry_dtypes

    def predict(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        try:
            return self.compiled.predict(args, at)
        except OperatorError as error:
            raise FormulaError(str(error)) from error

    def predict_many(
        self, rows: Sequence[tuple[Sequence[PredictArg], datetime | None]]
    ) -> list[float | None]:
        try:
            return self.compiled.predict_many(rows)
        except OperatorError as error:
            raise FormulaError(str(error)) from error


@dataclass(frozen=True)
class _AsyncFormulaModel:
    """通道 B 二进制模型的公式适配器：全部反序列化与推理在进程池内完成。"""

    serving: dict[str, Any]
    identity: ArtifactIdentity
    store: ObjectStore
    inference: InferencePool
    entry_dtypes: tuple[str, ...]

    @property
    def should_batch(self) -> bool:
        return True

    def predict(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        del args, at
        raise FormulaError("二进制模型需在异步求值路径中运行")

    async def predict_async(
        self, args: Sequence[PredictArg], at: datetime | None = None
    ) -> float | None:
        answers = await self.predict_many_async([(args, at)])
        return answers[0]

    async def predict_many_async(
        self, rows: Sequence[tuple[Sequence[PredictArg], datetime | None]]
    ) -> list[float | None]:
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
    """会话里查好的一个版本：可服务表示，外加通道 B 要下载的产物元信息。"""

    serving: dict[str, Any]
    #: 通道 A 为 None
    artifact: dict[str, Any] | None


@dataclass(frozen=True)
class ModelingAnalysisProvider(AnalysisProvider):
    """把公式库条目标识翻成一个能算数的模型。

    ⚠ 装配点给不给 `store` 决定通道 B 的模型能不能用：给不了的时候那些绑定
    一律给一句「没配对象存储」，而不是悄悄算不出数。
    """

    store: ObjectStore | None = None
    #: 进程内的模型本体缓存。⚠ 挂在实例上而不是模块上：模块级可变状态会让
    #: 两次测试之间互相看见对方装过的模型
    cache: artifact_io.ArtifactCache = field(
        default_factory=artifact_io.ArtifactCache
    )
    #: 通道 B 推理进程池；传入后反序列化与推理均离开事件循环（ADR-0048）
    inference: InferencePool | None = None

    @property
    def code(self) -> str:
        """提供者标识。"""
        return PROVIDER_CODE

    async def load(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """一次装一批。先在一个会话里查完库，关掉会话再下载与编译。

        Args: sessions, codes。
        """
        return await self._load(sessions, codes, is_preview=False)

    async def load_preview(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """只编译 JSON 模型，不读取或解码二进制产物。Args: sessions, codes。"""
        return await self._load(sessions, codes, is_preview=True)

    async def _load(
        self, sessions: Sessions, codes: frozenset[str], *, is_preview: bool
    ) -> LoadedModels:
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
        """一条绑定在库里查得到的全部东西，或一句用不了的原因。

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
        """编译一个版本。通道 B 在独立工作进程校验与推理，避免阻塞事件循环。

        ⚠ 加载放在**取数相位**：编译出来的东西在求值期不碰对象存储（D20）。
        Args: plan。
        """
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
        """把通道 B 模型的校验与预测委托给进程池。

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
        """通道 B 要下载的产物元信息；通道 A 给 `None`。

        Args: session, version。
        """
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
    """从产物元信息构造工作进程校验所需的制品标识。Args: meta。"""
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
    """这个版本用不了的原因；用得了给 None。

    Args: version, is_preview。
    """
    if not version.servable:
        return AnalysisUnavailable(
            reason=version.unservable_reason or "这个模型版本不可上线"
        )
    if is_preview and version.serving_channel != CHANNEL_JSON:
        return AnalysisUnavailable(
            reason="二进制模型请通过台账重算查看结果，公式预览暂不支持"
        )
    return None
