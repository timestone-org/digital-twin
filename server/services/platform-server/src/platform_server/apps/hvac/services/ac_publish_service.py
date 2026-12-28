"""单次预测结果下发服务：读取实时条件、计算预测、写入点位并记录结果。

口径见 docs/AC_PUBLISH_DESIGN.md §4.3。
"""

import asyncio
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from lib.errors import AppError
from lib.logging import get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    ac_model_publication_crud,
)
from platform_server.apps.hvac.errors import (
    PublicationBindingInvalid,
    PublicationNotFound,
)
from platform_server.apps.hvac.models import AcModelPublication
from platform_server.apps.hvac.prediction_modes import PredictionMode
from platform_server.apps.hvac.publications import (
    NO_PREDICTION,
    NO_PREDICTION_PREFIX,
    PUBLISH_STATUS_DEGRADED,
    PUBLISH_STATUS_FAILED,
    PUBLISH_STATUS_OK,
)
from platform_server.apps.hvac.schemas import (
    LiveReadingsOut,
    PredictReadingsIn,
    RecommendIn,
)
from platform_server.apps.hvac.services import (
    ac_model_service,
    ac_publication_service,
    ac_shutdown_loss,
)
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_model_predictor import (
    RecommendResult,
    recommend_with_targets,
)
from platform_server.apps.hvac.services.ac_publication_service import (
    PublicationView,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
    load_targets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.opcua import (
    NodeWrite,
    NodeWriter,
    OpcuaCallFailed,
    WriteResult,
)

_logger = get_logger("platform.hvac.ac_publish")


# `last_error` 会显示在页面上，太长的原因把整行撑爆
_MAX_ERROR = 500


@dataclass(frozen=True)
class PlanItem:
    """一次下发里的一个点位。"""

    # 空组合键为全停失标，None 为区域推荐
    set_key: str | None
    node_id: uuid.UUID
    identifier: str
    value: str | float


@dataclass(frozen=True)
class PublishedItem:
    """一个点位的去向。"""

    set_key: str | None
    identifier: str
    value: str | float | None
    is_written: bool
    error: str | None


@dataclass(frozen=True)
class PublishOutcome:
    """一次下发的结果。"""

    model_id: uuid.UUID
    status: str
    published_at: datetime
    items: tuple[PublishedItem, ...]
    error: str | None

    @property
    def written_count(self) -> int:
        """写进去了几个点位。"""
        return sum(1 for item in self.items if item.is_written)


@dataclass(frozen=True)
class _PublishContext:
    """单次发布前置短事务加载的发布视图、房间配置与工作流目标。"""

    view: PublicationView
    serving_sets: tuple[tuple[str, ...], ...]
    prediction_mode: PredictionMode | None
    configuration: RoomConfiguration
    targets: WorkflowTargets | None


async def _load_context(
    database: Sessions,
    model_id: uuid.UUID,
    timezone: str,
) -> _PublishContext:
    """在单个短事务中加载发布视图、房间配置与工作流目标。

    Args: database, model_id, timezone。
    """
    async with database.session() as session:
        model = await ac_model_service.get_model(session, model_id)
        view = await ac_publication_service.get_view(
            session, model_id, model=model
        )
        _require_fully_bound(view)
        configuration = await load_configuration(
            session,
            view.room_id,
            timezone=timezone,
            rules=ExtractionRules(),
        )
        targets = await load_targets(
            session,
            model_id,
            timezone,
            model=model,
            configuration=configuration,
        )
        serving_sets = tuple(tuple(group) for group in model.serving_sets)
        prediction_mode = model.prediction_mode
    return _PublishContext(
        view=view,
        serving_sets=serving_sets,
        prediction_mode=prediction_mode,
        configuration=configuration,
        targets=targets,
    )


async def publish_once(
    database: Sessions,
    reader: AcSourceReader,
    nodes: NodeWriter,
    *,
    model_id: uuid.UUID,
    inference: WorkflowInference | None = None,
) -> PublishOutcome:
    """执行一次完整的预测结果下发流程。

    Args: database, reader, nodes, model_id, inference。
    """
    context = await _load_context(database, model_id, reader.timezone)
    view = context.view
    plan = await _plan(database, reader, context=context, inference=inference)
    async with asyncio.timeout(15):
        claim = await _claim_current(database, view)
        if claim is None:
            return _all_failed(
                model_id, utcnow(), plan, "发布配置已变化或正在写入"
            )
        return await _write(database, nodes, view=view, plan=plan, claim=claim)


def _binding_identity(view: PublicationView) -> tuple[object, ...]:
    """提取发布配置绑定的身份摘要用于一致性核对。Args: view。"""
    row = view.publication
    return (
        row.opcua_instance_id,
        row.is_enabled,
        row.recommendation_node_id,
        view.serving_keys,
        tuple((b.set_key, b.node_id) for b in view.bindings),
        view.shutdown_binding.node_id if view.shutdown_binding else None,
    )


async def _claim_current(
    database: Sessions, view: PublicationView
) -> datetime | None:
    """核对当前绑定未变化并登记短期写入占用。Args: database, view。"""
    model_id = view.publication.model_id
    async with database.session() as session:
        if await ac_model_crud.lock(session, model_id) is None:
            return None
        try:
            current = await ac_publication_service.get_view(session, model_id)
        except PublicationNotFound:
            return None
        if _binding_identity(current) != _binding_identity(view):
            return None
        return await ac_model_publication_crud.claim_write(session, model_id)


def _require_fully_bound(view: PublicationView) -> None:
    """校验发布配置所需的全部点位均已绑定。Args: view。"""
    if view.is_fully_bound:
        return
    if view.publication.recommendation_node_id is None:
        raise PublicationBindingInvalid("区域推荐点位还没绑，无法下发")
    if not view.serving_keys:
        raise PublicationBindingInvalid("这个模型没有服务组合，没有可下发的数")
    missing = "、".join(view.unbound_set_keys)
    raise PublicationBindingInvalid(f"这些组合还没绑点位：{missing}")


async def _plan(
    database: Sessions,
    reader: AcSourceReader,
    *,
    context: _PublishContext,
    inference: WorkflowInference | None,
) -> tuple[PlanItem, ...]:
    """计算本次下发的各点位目标值计划。

    Args: database, reader, context, inference。
    """
    view = context.view
    try:
        live = await fetch_live(reader, context.configuration.units)
    except AppError as error:
        return _degraded(view, reason=str(error)) + _loss_item(view, None)
    startup = await _startup_plan(context, live, reader.timezone, inference)
    if view.shutdown_binding is None:
        return startup
    if context.targets is None:
        return startup + _loss_item(view, None)
    try:
        loss = await ac_shutdown_loss.predict_live(
            database,
            view.publication.model_id,
            live,
            reader=reader,
            inference=inference,
            targets=context.targets,
        )
    except AppError:
        loss = None
    return startup + _loss_item(view, loss)


def _loss_item(
    view: PublicationView, value: float | None
) -> tuple[PlanItem, ...]:
    """生成可选的全停至首次失标点位。Args: view, value。"""
    binding = view.shutdown_binding
    if binding is None:
        return ()
    return (
        PlanItem(
            set_key=binding.set_key,
            node_id=binding.node_id,
            identifier=binding.identifier,
            value=NO_PREDICTION if value is None else value,
        ),
    )


async def _startup_plan(
    context: _PublishContext,
    live: LiveReadingsOut,
    timezone: str,
    inference: WorkflowInference | None,
) -> tuple[PlanItem, ...]:
    """计算开机推荐与组合时长。

    Args: context, live, timezone, inference。
    """
    view = context.view
    if view.shutdown_only:
        return ()
    conditions = live_conditions(live)
    if conditions is None:
        return _degraded(view, reason="回看窗没有房间温湿度实测")
    try:
        result = await recommend_with_targets(
            context.targets,
            context.serving_sets,
            context.prediction_mode,
            conditions,
            timezone=timezone,
            inference=inference,
        )
    except AppError as error:
        return _degraded(view, reason=str(error))
    return _normal(view, result)


def live_conditions(live: LiveReadingsOut) -> RecommendIn | None:
    """将房间实时读数转换为推荐输入条件，缺少温湿度时返回空值。

    Args: live。
    """
    readings: dict[str, PredictReadingsIn] = {}
    for unit in live.units:
        values = unit.readings.model_dump(exclude_none=True)
        if values:
            readings[unit.serial] = PredictReadingsIn.model_validate(
                {
                    **values,
                    "sampled_at": unit.sampled_at,
                    "raw_values": (
                        unit.raw_values.model_dump()
                        if unit.raw_values
                        else None
                    ),
                    "raw_sampled_at": unit.raw_sampled_at,
                }
            )
    if not any(
        reading.workshop_temp_avg is not None
        or reading.workshop_humidity_avg is not None
        for reading in readings.values()
    ):
        return None
    return RecommendIn(
        readings=readings,
        at=live.prediction_at or live.as_of,
        idle_minutes=live.idle_minutes,
    )


def _normal(
    view: PublicationView, result: RecommendResult
) -> tuple[PlanItem, ...]:
    """按正常预测结果生成区域推荐及各组合点位写入计划。

    Args: view, result。
    """
    by_key = {entry.set_key: entry for entry in result.entries}
    top = next(
        (entry for entry in result.entries if entry.is_recommended), None
    )
    region = (
        top.set_key if top is not None else _no_prediction("没有可比的组合")
    )
    serving = set(view.serving_keys)
    items = [_region_item(view, region)]
    items.extend(
        PlanItem(
            set_key=binding.set_key,
            node_id=binding.node_id,
            identifier=binding.identifier,
            value=(
                by_key[binding.set_key].p50
                if binding.set_key in by_key
                else NO_PREDICTION
            ),
        )
        for binding in view.bindings
        if binding.set_key in serving
    )
    return tuple(items)


def _degraded(view: PublicationView, *, reason: str) -> tuple[PlanItem, ...]:
    """算不出数的一拍：区域点位写原因，全部组合点位写哨兵值。

    Args: view, reason。
    """
    if view.shutdown_only:
        return ()
    serving = set(view.serving_keys)
    items = [_region_item(view, _no_prediction(reason))]
    items.extend(
        PlanItem(
            set_key=binding.set_key,
            node_id=binding.node_id,
            identifier=binding.identifier,
            value=NO_PREDICTION,
        )
        for binding in view.bindings
        if binding.set_key in serving
    )
    return tuple(items)


def _region_item(view: PublicationView, value: str) -> PlanItem:
    """区域推荐点位那一项。

    Args: view, value。
    """
    row = view.publication
    if row.recommendation_node_id is None:
        raise PublicationBindingInvalid("区域推荐点位还没绑，无法下发")
    return PlanItem(
        set_key=None,
        node_id=row.recommendation_node_id,
        identifier=row.recommendation_identifier or "",
        value=value,
    )


def _no_prediction(reason: str) -> str:
    """降级时写进字符串点位的那句话。

    Args: reason。
    """
    return f"{NO_PREDICTION_PREFIX}{reason}"


async def _write(
    database: Sessions,
    nodes: NodeWriter,
    *,
    view: PublicationView,
    plan: Sequence[PlanItem],
    claim: datetime,
) -> PublishOutcome:
    """执行点位写入并记录本轮发布结果。

    Args: database, nodes, view, plan, claim。
    """
    published_at = utcnow()
    row = view.publication
    try:
        written = await nodes.write(
            instance_id=row.opcua_instance_id,
            items=[
                NodeWrite(id=item.node_id, value=item.value) for item in plan
            ],
            idempotency_key=f"ac-publish:{row.model_id}:{uuid7()}",
        )
    except OpcuaCallFailed as error:
        outcome = _all_failed(row.model_id, published_at, plan, str(error))
        await _remember(database, outcome, claim)
        return outcome
    outcome = _outcome(row.model_id, published_at, plan, written)
    await _remember(database, outcome, claim)
    return outcome


def _outcome(
    model_id: uuid.UUID,
    published_at: datetime,
    plan: Sequence[PlanItem],
    written: Sequence[WriteResult],
) -> PublishOutcome:
    """结合写入计划与回执汇总本次发布结论。

    Args: model_id, published_at, plan, written。
    """
    by_id = {result.id: result for result in written}
    items = tuple(_item(entry, by_id.get(entry.node_id)) for entry in plan)
    failures = [item for item in items if not item.is_written]
    if failures:
        return PublishOutcome(
            model_id=model_id,
            status=PUBLISH_STATUS_FAILED,
            published_at=published_at,
            items=items,
            error=_failure_reason(failures),
        )
    status = (
        PUBLISH_STATUS_DEGRADED
        if any(item.value == NO_PREDICTION for item in items)
        else PUBLISH_STATUS_OK
    )
    return PublishOutcome(
        model_id=model_id,
        status=status,
        published_at=published_at,
        items=items,
        error=None,
    )


def _item(entry: PlanItem, result: WriteResult | None) -> PublishedItem:
    """一项的计划 + 回执 → 对外形态。

    Args: entry, result。
    """
    if result is None:
        return PublishedItem(
            set_key=entry.set_key,
            identifier=entry.identifier,
            value=None,
            is_written=False,
            error="下发回执里没有这个点位",
        )
    return PublishedItem(
        set_key=entry.set_key,
        identifier=result.identifier or entry.identifier,
        value=entry.value if result.is_written else None,
        is_written=result.is_written,
        error=result.error,
    )


def _failure_reason(failures: Sequence[PublishedItem]) -> str:
    """把失败项收成一句人话，落在 `last_error` 与接口上。

    Args: failures。
    """
    named = "、".join(
        f"{item.identifier}（{item.error or '未说明原因'}）"
        for item in failures
    )
    return f"{len(failures)} 个点位没写进去：{named}"[:_MAX_ERROR]


def _all_failed(
    model_id: uuid.UUID,
    published_at: datetime,
    plan: Sequence[PlanItem],
    reason: str,
) -> PublishOutcome:
    """整条打不通：每一项都没写进去。

    Args: model_id, published_at, plan, reason。
    """
    return PublishOutcome(
        model_id=model_id,
        status=PUBLISH_STATUS_FAILED,
        published_at=published_at,
        items=tuple(
            PublishedItem(
                set_key=entry.set_key,
                identifier=entry.identifier,
                value=None,
                is_written=False,
                error=reason,
            )
            for entry in plan
        ),
        error=reason[:_MAX_ERROR],
    )


async def _remember(
    database: Sessions, outcome: PublishOutcome, claim: datetime
) -> None:
    """将本次下发结论写回发布配置记录。Args: database, outcome, claim。"""
    try:
        async with database.session() as session:
            row = await ac_model_publication_crud.find(
                session, outcome.model_id
            )
            if row is None or row.writing_until != claim:
                return
            row.writing_until = None
            _apply(row, outcome)
    except Exception as error:  # pragma: no cover - 依赖库同时不可用
        _logger.error(
            "ac_publish_heartbeat_unrecorded",
            "下发结果未能写回，页面上的心跳会停在上一拍",
            model_id=str(outcome.model_id),
            error=error,
        )


def _apply(row: AcModelPublication, outcome: PublishOutcome) -> None:
    """把结论写到发布配置行上。

    Args: row, outcome。
    """
    row.last_published_at = outcome.published_at
    row.last_status = outcome.status
    row.last_error = outcome.error
