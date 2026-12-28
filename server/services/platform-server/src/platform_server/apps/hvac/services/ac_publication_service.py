"""发布配置服务：提供点位绑定、解绑与发布状态查询能力。

口径见 docs/AC_PUBLISH_DESIGN.md §3、§8。
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.logging import get_logger
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    ac_model_publication_crud,
    ac_model_set_binding_crud,
)
from platform_server.apps.hvac.errors import (
    ModelNotFound,
    OpcuaUnavailable,
    PublicationBindingInvalid,
    PublicationNodeTaken,
    PublicationNotFound,
)
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcModelSetBinding,
)
from platform_server.apps.hvac.prediction_modes import (
    require_shutdown,
    require_startup,
)
from platform_server.apps.hvac.publications import (
    ALL_STOPPED_SET,
    DURATION_DATA_TYPES,
    RECOMMENDATION_DATA_TYPE,
)
from platform_server.apps.hvac.schemas import PublicationPutIn, SetBindingIn
from platform_server.apps.hvac.services import (
    ac_model_service,
    ac_room_model_timeline,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.opcua import NodeWriter, OpcuaCallFailed, ResolvedNode

_logger = get_logger("platform.hvac.ac_publication")


@dataclass(frozen=True)
class PublicationView:
    """模型的发布配置及绑定完整性视图。"""

    publication: AcModelPublication
    bindings: list[AcModelSetBinding]
    serving_keys: tuple[str, ...]
    room_id: uuid.UUID
    shutdown_binding: AcModelSetBinding | None = None

    @property
    def bound_keys(self) -> frozenset[str]:
        """已经绑了点位的那些组合。"""
        return frozenset(binding.set_key for binding in self.bindings)

    @property
    def unbound_set_keys(self) -> list[str]:
        """服务组合里还没绑点位的那些，升序。"""
        if self.shutdown_only:
            return []
        return sorted(set(self.serving_keys) - self.bound_keys)

    @property
    def shutdown_only(self) -> bool:
        """只启用失标点位的发布配置。"""
        return (
            self.shutdown_binding is not None
            and not self.bindings
            and self.publication.recommendation_node_id is None
        )

    @property
    def is_fully_bound(self) -> bool:
        """判断当前发布配置所需的点位是否已全部绑定。"""
        return self.shutdown_only or (
            self.publication.recommendation_node_id is not None
            and bool(self.serving_keys)
            and not self.unbound_set_keys
        )


async def get_view(
    session: AsyncSession,
    model_id: uuid.UUID,
    *,
    model: AcModel | None = None,
) -> PublicationView:
    """取一个模型的发布配置；没配过就抛。

    Args: session, model_id, model。
    """
    resolved = (
        model
        if model is not None
        else await ac_model_service.get_model(session, model_id)
    )
    found = await ac_model_publication_crud.find(session, model_id)
    if found is None:
        raise PublicationNotFound("这个模型还没有配过预测下发")
    rows = await ac_model_set_binding_crud.list_of_model(session, model_id)
    return PublicationView(
        publication=found,
        bindings=[row for row in rows if row.set_key != ALL_STOPPED_SET],
        shutdown_binding=next(
            (row for row in rows if row.set_key == ALL_STOPPED_SET), None
        ),
        serving_keys=serving_keys_of(resolved),
        room_id=resolved.room_id,
    )


def serving_keys_of(model: AcModel) -> tuple[str, ...]:
    """模型的服务组合的 `set_key`，升序去重。

    Args: model。
    """
    return tuple(sorted({set_key(serving) for serving in model.serving_sets}))


@dataclass(frozen=True)
class SkippedModel:
    """已启用但发不出去的一个模型，连同为什么。"""

    model_id: uuid.UUID
    reason: str


@dataclass(frozen=True)
class DueModels:
    """单轮调度中待发布与需跳过的模型集合。"""

    ready: tuple[uuid.UUID, ...]
    skipped: tuple[SkippedModel, ...]


async def due_models(session: AsyncSession) -> DueModels:
    """查询本轮已启用发布配置中待发布及被跳过的模型。Args: session。"""
    rows = await ac_model_publication_crud.list_enabled(session)
    model_ids = [row.model_id for row in rows]
    keys = {
        model.id: serving_keys_of(model)
        for model in await ac_model_crud.list_by_ids(session, model_ids)
    }
    bindings = await ac_model_set_binding_crud.list_of_models(
        session, model_ids
    )
    bound: dict[uuid.UUID, set[str]] = {}
    for binding in bindings:
        bound.setdefault(binding.model_id, set()).add(binding.set_key)
    ready: list[uuid.UUID] = []
    skipped: list[SkippedModel] = []
    for row in rows:
        reason = _skip_reason(row, keys.get(row.model_id), bound)
        if reason is None:
            ready.append(row.model_id)
        else:
            skipped.append(SkippedModel(model_id=row.model_id, reason=reason))
    return DueModels(ready=tuple(ready), skipped=tuple(skipped))


def _skip_reason(
    row: AcModelPublication,
    serving: tuple[str, ...] | None,
    bound: dict[uuid.UUID, set[str]],
) -> str | None:
    """这个模型这一拍发不出去的原因；发得出去给 None。

    Args: row, serving, bound。
    """
    if serving is None:
        return "模型已不存在"
    if row.recommendation_node_id is None:
        if bound.get(row.model_id) == {ALL_STOPPED_SET}:
            return None
        return "区域推荐点位还没绑"
    if not serving:
        return "模型没有服务组合"
    missing = sorted(set(serving) - bound.get(row.model_id, set()))
    if missing:
        return f"这些组合还没绑点位：{'、'.join(missing)}"
    return None


async def put_publication(
    sessions: Sessions,
    nodes: NodeWriter,
    *,
    model_id: uuid.UUID,
    payload: PublicationPutIn,
    actor: str = "system",
    timezone: str | None = None,
) -> PublicationView:
    """整体保存模型的发布配置及点位绑定。

    Args: sessions, nodes, model_id, payload, actor, timezone。
    """
    async with sessions.session() as read:
        model = await ac_model_service.get_model(read, model_id)
        _require_publication_scope(model, payload)
    _require_distinct_nodes(payload)
    found = await _require_bindable(nodes, payload=payload)
    async with sessions.session() as write:
        current = await ac_model_crud.lock(write, model_id)
        if current is None:
            raise ModelNotFound("模型不存在")
        _require_publication_scope(current, payload)
        return await _save(
            write,
            model=current,
            payload=payload,
            found=found,
            actor=actor,
            timezone=timezone,
        )


def _require_publication_scope(
    model: AcModel, payload: PublicationPutIn
) -> None:
    """按用途核对要写入的点位和组合。Args: model, payload。"""
    if payload.shutdown_loss_node_id is not None:
        require_shutdown(model.prediction_mode)
    if payload.recommendation_node_id is not None or payload.set_bindings:
        require_startup(model.prediction_mode)
    _require_known_sets(payload.set_bindings, serving_keys_of(model))


def _require_known_sets(
    bindings: Sequence[SetBindingIn], keys: tuple[str, ...]
) -> None:
    """校验待绑定组合属于模型服务组合且不重复。Args: bindings, keys。"""
    asked = [binding.set_key for binding in bindings]
    if len(asked) != len(set(asked)):
        raise PublicationBindingInvalid("同一个组合绑了不止一个点位")
    unknown = sorted(set(asked) - set(keys))
    if unknown:
        raise PublicationBindingInvalid(
            f"这些组合不在模型的服务组合里：{'、'.join(unknown)}"
        )


def _require_distinct_nodes(payload: PublicationPutIn) -> None:
    """校验单份发布配置内无重复绑定的点位。Args: payload。"""
    asked = [binding.node_id for binding in payload.set_bindings]
    if payload.recommendation_node_id is not None:
        asked.append(payload.recommendation_node_id)
    if payload.shutdown_loss_node_id is not None:
        asked.append(payload.shutdown_loss_node_id)
    if len(asked) != len(set(asked)):
        raise PublicationBindingInvalid("同一个点位被绑给了不止一处")


async def _require_bindable(
    nodes: NodeWriter, *, payload: PublicationPutIn
) -> dict[uuid.UUID, ResolvedNode]:
    """校验待绑定节点存在、类型匹配且可写，并返回节点解析结果。

    Args: nodes, payload。
    """
    wanted = [binding.node_id for binding in payload.set_bindings]
    if payload.recommendation_node_id is not None:
        wanted.append(payload.recommendation_node_id)
    if payload.shutdown_loss_node_id is not None:
        wanted.append(payload.shutdown_loss_node_id)
    if not wanted:
        return {}
    found = await _resolve(
        nodes, instance_id=payload.opcua_instance_id, node_ids=wanted
    )
    for binding in payload.set_bindings:
        _require_type(
            found.get(binding.node_id),
            allowed=DURATION_DATA_TYPES,
            what=f"组合 {binding.set_key} 的预测时间点位",
        )
    if payload.recommendation_node_id is not None:
        _require_type(
            found.get(payload.recommendation_node_id),
            allowed=frozenset({RECOMMENDATION_DATA_TYPE}),
            what="区域推荐点位",
        )
    if payload.shutdown_loss_node_id is not None:
        _require_type(
            found.get(payload.shutdown_loss_node_id),
            allowed=DURATION_DATA_TYPES,
            what="关机至首次失标点位",
        )
    return found


async def _resolve(
    nodes: NodeWriter,
    *,
    instance_id: uuid.UUID,
    node_ids: Sequence[uuid.UUID],
) -> dict[uuid.UUID, ResolvedNode]:
    """解析指定实例上的一批节点元数据。

    Args: nodes, instance_id, node_ids。
    """
    try:
        resolved = await nodes.resolve(
            instance_id=instance_id, node_ids=node_ids
        )
    except OpcuaCallFailed as error:
        raise OpcuaUnavailable(f"校验点位时{error}，请稍后重试") from error
    return {item.id: item for item in resolved}


def _require_type(
    found: ResolvedNode | None, *, allowed: frozenset[str], what: str
) -> None:
    """一个节点必须存在、类型在允许集合里、且可写。

    Args: found, allowed, what。
    """
    if found is None or not found.is_found:
        raise PublicationBindingInvalid(f"{what}在这台实例上不存在")
    if found.data_type not in allowed:
        expected = "、".join(sorted(allowed))
        raise PublicationBindingInvalid(
            f"{what}的数据类型是 {found.data_type}，只能绑 {expected}"
        )
    if not found.is_writable:
        raise PublicationBindingInvalid(f"{what}的访问级别不允许写入")


async def _save(
    session: AsyncSession,
    *,
    model: AcModel,
    payload: PublicationPutIn,
    found: dict[uuid.UUID, ResolvedNode],
    actor: str,
    timezone: str | None = None,
) -> PublicationView:
    """保存发布配置并替换组合绑定关系。

    Args: session, model, payload, found, actor, timezone。
    """
    await ac_model_service.require_no_active_write(session, model.id)
    await ac_model_set_binding_crud.expire_claims(session)
    shutdown = await _shutdown_binding(session, model.id, payload, found)
    await ac_model_set_binding_crud.clear(session, model.id)
    publication = await _upsert(
        session, model_id=model.id, payload=payload, found=found
    )
    await _flush(session)
    bindings = sorted(
        (
            AcModelSetBinding(
                model_id=model.id,
                opcua_instance_id=payload.opcua_instance_id,
                set_key=binding.set_key,
                node_id=binding.node_id,
                identifier=_identifier_of(found, binding.node_id),
            )
            for binding in payload.set_bindings
        ),
        key=lambda row: row.set_key,
    )
    await ac_model_set_binding_crud.add_all(
        session,
        [*bindings, *([shutdown] if shutdown is not None else [])],
    )
    await _flush(session)
    await ac_room_model_timeline.sync_all_room_model_histories(
        session, model.room_id, actor=actor, timezone=timezone
    )
    view = PublicationView(
        publication=publication,
        bindings=bindings,
        shutdown_binding=shutdown,
        serving_keys=serving_keys_of(model),
        room_id=model.room_id,
    )
    await commit_before_receipt(session)
    _logger.info(
        "ac_publication_saved",
        "预测下发配置已保存",
        model_id=str(model.id),
        opcua_instance_id=str(payload.opcua_instance_id),
        set_binding_count=len(payload.set_bindings),
        is_enabled=payload.is_enabled,
    )
    return view


async def _shutdown_binding(
    session: AsyncSession,
    model_id: uuid.UUID,
    payload: PublicationPutIn,
    found: dict[uuid.UUID, ResolvedNode],
) -> AcModelSetBinding | None:
    """生成或保留全停失标点位的绑定记录。

    Args: session, model_id, payload, found。
    """
    node_id = payload.shutdown_loss_node_id
    if node_id is not None:
        identifier = _identifier_of(found, node_id)
    elif "shutdown_loss_node_id" in payload.model_fields_set:
        return None
    else:
        rows = await ac_model_set_binding_crud.list_of_model(session, model_id)
        old = next(
            (
                row
                for row in rows
                if row.set_key == ALL_STOPPED_SET
                and row.opcua_instance_id == payload.opcua_instance_id
            ),
            None,
        )
        if old is None:
            return None
        node_id, identifier = old.node_id, old.identifier
        if node_id == payload.recommendation_node_id or any(
            binding.node_id == node_id for binding in payload.set_bindings
        ):
            raise PublicationBindingInvalid("同一个点位被绑给了不止一处")
    return AcModelSetBinding(
        model_id=model_id,
        opcua_instance_id=payload.opcua_instance_id,
        set_key=ALL_STOPPED_SET,
        node_id=node_id,
        identifier=identifier,
    )


def _identifier_of(
    found: dict[uuid.UUID, ResolvedNode], node_id: uuid.UUID
) -> str:
    """提取节点的标识快照字符串。Args: found, node_id。"""
    resolved = found.get(node_id)
    return (resolved.identifier or "") if resolved is not None else ""


async def _upsert(
    session: AsyncSession,
    *,
    model_id: uuid.UUID,
    payload: PublicationPutIn,
    found: dict[uuid.UUID, ResolvedNode],
) -> AcModelPublication:
    """建或改发布配置行。心跳字段（上次发布）不动。

    Args: session, model_id, payload, found。
    """
    row = await ac_model_publication_crud.find(session, model_id)
    if row is None:
        row = AcModelPublication(model_id=model_id)
        session.add(row)
    row.opcua_instance_id = payload.opcua_instance_id
    row.recommendation_node_id = payload.recommendation_node_id
    row.recommendation_identifier = (
        None
        if payload.recommendation_node_id is None
        else _identifier_of(found, payload.recommendation_node_id)
    )
    row.is_enabled = payload.is_enabled
    return row


async def _flush(session: AsyncSession) -> None:
    """落一次盘；撞上唯一约束就是别的模型已经绑走了这个点位。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        raise PublicationNodeTaken(
            "这些点位里有已经被别的模型绑走的，一个点位只能有一个来源"
        ) from error


async def delete_publication(
    session: AsyncSession,
    model_id: uuid.UUID,
    *,
    actor: str = "system",
    timezone: str | None = None,
) -> None:
    """删除模型的发布配置且保留目标点位当前值。

    Args: session, model_id, actor, timezone。
    """
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    await ac_model_service.require_no_active_write(session, model_id)
    removed = await ac_model_publication_crud.delete_by_model(session, model_id)
    if removed:
        await ac_room_model_timeline.sync_all_room_model_histories(
            session, model.room_id, actor=actor, timezone=timezone
        )
    await commit_before_receipt(session)
    if removed:
        _logger.info(
            "ac_publication_cleared",
            "预测下发配置已解绑",
            model_id=str(model_id),
        )
