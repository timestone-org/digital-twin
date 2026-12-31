"""提供 OPC UA 地址空间节点的增删改查、值读写与运行态同步服务。"""

import uuid
from contextlib import nullcontext

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.db import Database, commit_before_receipt
from lib.errors import Conflict, ValidationFailed
from lib.logging import get_logger
from lib.web import PageParams
from opcua_server.apps.instance.crud import instance_crud, node_crud
from opcua_server.apps.instance.errors import (
    InstanceNotFound,
    InstanceNotRunning,
    NodeIdentifierTaken,
    NodeNotFound,
)
from opcua_server.apps.instance.models import Instance, Node
from opcua_server.apps.instance.runtime.addressspace import (
    NodeDefinition,
    format_node_id,
    validate_initial_value,
)
from opcua_server.apps.instance.runtime.datatypes import (
    json_safe_value,
    require_finite_json,
)
from opcua_server.apps.instance.runtime.instance import RunningInstance
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    NodeCreateIn,
    NodeMutationOut,
    NodeOut,
    NodePageOut,
    NodeUpdateIn,
    NodeValueOut,
    NodeWriteOut,
)
from opcua_server.apps.instance.services.integrity import flush_or_conflict
from opcua_server.apps.instance.services.presenter import (
    ACCESS_LEVEL_WRITE,
    definition_of,
    definitions_of,
    node_id_of,
    to_node_out,
    unwrap_value,
    wrap_value,
)

_logger = get_logger("opcua.nodes")

_NODE_CONFLICTS = {  # 节点唯一约束对应的冲突异常映射
    "uq_opcua_nodes_instance_id_identifier": lambda: NodeIdentifierTaken(
        "该标识在本实例已被占用"
    ),
}

# 需重启生效的节点字段
RESTART_FIELDS = frozenset({"browse_name", "data_type", "initial_value"})
HOT_FIELD_ACCESS_LEVEL = "access_level"  # 可实时生效的访问级别字段
NODE_CLASS_METHOD = "method"  # 不受支持的方法节点类别标识


class NodeService:
    """提供实例节点的管理与实时值读写服务。"""

    def __init__(
        self,
        *,
        database: Database,
        supervisor: InstanceSupervisor,
    ) -> None:
        """初始化节点服务。Args: database, supervisor。"""
        self._database = database
        self._supervisor = supervisor
        self._sync = NodeRuntimeSync(database=database, supervisor=supervisor)

    async def list_nodes(
        self,
        instance_id: uuid.UUID,
        *,
        keyword: str | None,
        page: PageParams,
    ) -> NodePageOut:
        """分页查询指定实例下的节点列表。Args: instance_id, keyword, page。"""
        async with self._database.session() as session:
            await session.connection(
                execution_options={"isolation_level": "REPEATABLE READ"}
            )
            instance = await self._require_instance(session, instance_id)
            revision = instance.updated_at.isoformat(timespec="microseconds")
            rows, total = await node_crud.list_page(
                session,
                statement=node_crud.build_query(
                    instance_id=instance_id, keyword=keyword
                ).order_by(Node.browse_name.asc(), Node.id.asc()),
                offset=page.offset,
                limit=page.size,
            )
            items = [to_node_out(row) for row in rows]
        return NodePageOut(
            revision=revision,
            items=items,
            page=page.page,
            size=page.size,
            total=total,
        )

    async def get_node(
        self, instance_id: uuid.UUID, node_id: uuid.UUID
    ) -> NodeOut:
        """查询指定节点的定义信息。Args: instance_id, node_id。"""
        async with self._database.session() as session:
            return to_node_out(
                await self._require_node(session, instance_id, node_id)
            )

    async def create_node(
        self, instance_id: uuid.UUID, payload: NodeCreateIn
    ) -> NodeMutationOut:
        """创建节点并在实例运行时将其加入地址空间。

        Args: instance_id, payload。
        """
        _validate_node_create(payload)
        async with self._supervisor.operation_lock(instance_id):
            async with self._database.session() as session:
                await self._require_instance(
                    session, instance_id, should_lock=True
                )
                await self._guard_identifier(
                    session,
                    instance_id,
                    payload.identifier,
                    payload.identifier_kind,
                )
                parent = await self._parent_identifier(
                    session, instance_id, payload.parent_id
                )
                await self._guard_property_browse_name(
                    session,
                    instance_id=instance_id,
                    parent_id=payload.parent_id,
                    browse_name=payload.browse_name,
                    node_class=payload.node_class,
                )
                row = Node(
                    instance_id=instance_id,
                    parent_id=payload.parent_id,
                    browse_name=payload.browse_name,
                    node_class=payload.node_class,
                    identifier=payload.identifier,
                    identifier_kind=payload.identifier_kind,
                    data_type=payload.data_type,
                    value_rank=payload.value_rank,
                    array_dimensions=payload.array_dimensions,
                    access_level=payload.access_level,
                    initial_value=wrap_value(payload.initial_value),
                    description=payload.description,
                )
                node_crud.add(session, row)
                await flush_or_conflict(session, _NODE_CONFLICTS)
                await instance_crud.touch_address_space(session, instance_id)
                await session.refresh(row)
                created, node_id = to_node_out(row), row.id
                definition = definition_of(row, parent)
                await commit_before_receipt(session)
            await self._sync.activate(instance_id, node_id, definition)
            return NodeMutationOut(node=created, pending_fields=[])

    async def update_node(
        self,
        instance_id: uuid.UUID,
        node_id: uuid.UUID,
        payload: NodeUpdateIn,
    ) -> NodeMutationOut:
        """更新节点定义并同步可热生效字段。

        Args: instance_id, node_id, payload。
        """
        lock = (
            self._supervisor.operation_lock(instance_id)
            if payload.access_level is not None
            else nullcontext()
        )
        async with lock:
            async with self._database.session() as session:
                instance = await self._require_instance(
                    session, instance_id, should_lock=True
                )
                row = await self._require_node(session, instance_id, node_id)
                if payload.browse_name is not None:
                    await self._guard_property_browse_name(
                        session,
                        instance_id=instance_id,
                        parent_id=row.parent_id,
                        browse_name=payload.browse_name,
                        node_class=row.node_class,
                        exclude_id=row.id,
                    )
                changed = _apply_node_update(row, payload)
                should_defer_reconcile = HOT_FIELD_ACCESS_LEVEL in changed or (
                    payload.access_level is not None
                    and instance.has_pending_restart
                )
                pending = await self._restart_fields(
                    session,
                    instance,
                    row,
                    changed,
                    should_defer_reconcile=should_defer_reconcile,
                )
                if changed:
                    await instance_crud.touch_address_space(
                        session, instance_id
                    )
                await session.flush()
                await session.refresh(row)
                updated = to_node_out(row)
                identifier = row.identifier
                is_writable = bool(row.access_level & ACCESS_LEVEL_WRITE)
                was_pending_restart = instance.has_pending_restart
            should_rewrite_access = HOT_FIELD_ACCESS_LEVEL in changed or (
                payload.access_level is not None and was_pending_restart
            )
            if should_rewrite_access:
                applied = await self._sync.rewrite_access(
                    instance_id, identifier, is_writable=is_writable
                )
                if not applied:
                    pending = sorted({*pending, HOT_FIELD_ACCESS_LEVEL})
                elif was_pending_restart and not pending:
                    await self._reconcile_after_hot_update(instance_id)
            return NodeMutationOut(node=updated, pending_fields=pending)

    async def _reconcile_after_hot_update(self, instance_id: uuid.UUID) -> None:
        """在热变更同步后更新实例待重启状态。Args: instance_id。"""
        async with self._database.session() as session:
            instance = await instance_crud.get(
                session, instance_id, should_lock=True
            )
            if instance is not None and instance.has_pending_restart:
                await reconcile_node_state(
                    session, instance, self._supervisor.find(instance_id)
                )

    async def delete_node(
        self, instance_id: uuid.UUID, node_id: uuid.UUID
    ) -> None:
        """删除节点并在实例运行时将其从地址空间移除。

        Args: instance_id, node_id。
        """
        async with self._supervisor.operation_lock(instance_id):
            async with self._database.session() as session:
                instance = await self._require_instance(
                    session, instance_id, should_lock=True
                )
                row = await self._require_node(session, instance_id, node_id)
                identifier = row.identifier
                was_pending_restart = instance.has_pending_restart
                await node_crud.delete(session, row)
                await instance_crud.touch_address_space(session, instance_id)
            removed = await self._sync.deactivate(instance_id, identifier)
            if removed and was_pending_restart:
                await self._reconcile_after_hot_update(instance_id)

    async def read_value(
        self, instance_id: uuid.UUID, node_id: uuid.UUID
    ) -> NodeValueOut:
        """读取节点当前实时值或未运行时的配置初值。

        Args: instance_id, node_id。
        """
        async with self._database.session() as session:
            row = await self._require_node(session, instance_id, node_id)
            identifier, data_type = row.identifier, row.data_type
            node_id_text = node_id_of(row)
            fallback = unwrap_value(row.initial_value)
        running = self._supervisor.find(instance_id)
        if running is None:
            return NodeValueOut(
                identifier=identifier,
                node_id=node_id_text,
                value=fallback,
                data_type=data_type,
                is_live=False,
            )
        live_value, live_type = await running.read_value_with_type(identifier)
        require_finite_json(live_value)
        return NodeValueOut(
            identifier=identifier,
            node_id=node_id_text,
            value=json_safe_value(live_value),
            data_type=live_type,
            is_live=True,
        )

    async def write_value(
        self, instance_id: uuid.UUID, node_id: uuid.UUID, value: object
    ) -> NodeWriteOut:
        """向运行中的实例节点写入新值。Args: instance_id, node_id, value。"""
        async with self._database.session() as session:
            row = await self._require_node(session, instance_id, node_id)
            identifier, node_id_text = row.identifier, node_id_of(row)
        running = self._supervisor.find(instance_id)
        if running is None:
            raise InstanceNotRunning("实例未运行，无法写值")
        written = await running.write_value(identifier, value)
        return NodeWriteOut(
            identifier=identifier,
            node_id=node_id_text,
            value=json_safe_value(written),
        )

    async def _restart_fields(
        self,
        session: AsyncSession,
        instance: Instance,
        row: Node,
        changed: frozenset[str],
        *,
        should_defer_reconcile: bool = False,
    ) -> list[str]:
        """计算本次节点变更中尚未在运行态生效的字段。

        Args: session, instance, row, changed, should_defer_reconcile。
        """
        fields = changed & RESTART_FIELDS
        running = self._supervisor.find(instance.id)
        if not fields or running is None:
            return []
        saved = definition_of(row, None)
        active = running.node_definition(row.identifier)
        pending = sorted(
            fields if active is None else fields & saved.pending_fields(active)
        )
        if pending:
            instance.has_pending_restart = True
        elif instance.has_pending_restart and not should_defer_reconcile:
            await reconcile_node_state(session, instance, running)
        return pending

    @staticmethod
    async def _parent_identifier(
        session: AsyncSession,
        instance_id: uuid.UUID,
        parent_id: uuid.UUID | None,
    ) -> str | None:
        """查询父节点标识并校验其归属当前实例。

        Args: session, instance_id, parent_id。
        """
        if parent_id is None:
            return None
        parent = await node_crud.get(session, parent_id)
        if parent is None or parent.instance_id != instance_id:
            raise NodeNotFound("父节点不存在于该实例")
        return parent.identifier

    @staticmethod
    async def _guard_identifier(
        session: AsyncSession,
        instance_id: uuid.UUID,
        identifier: str,
        identifier_kind: str,
    ) -> None:
        """校验节点标识在实例内未重复。

        Args: session, instance_id, identifier, identifier_kind。
        """
        existing = await node_crud.get_by_identifier(
            session, instance_id=instance_id, identifier=identifier
        )
        if existing is not None:
            raise NodeIdentifierTaken(f"标识 {identifier} 在本实例已被占用")
        if identifier_kind == "numeric" and await node_crud.has_numeric_alias(
            session,
            instance_id=instance_id,
            canonical_identifier=identifier.lstrip("0") or "0",
        ):
            raise NodeIdentifierTaken("该 numeric NodeId 在本实例已被占用")

    @staticmethod
    async def _guard_property_browse_name(
        session: AsyncSession,
        *,
        instance_id: uuid.UUID,
        parent_id: uuid.UUID | None,
        browse_name: str,
        node_class: str,
        exclude_id: uuid.UUID | None = None,
    ) -> None:
        """校验同级属性节点浏览名不冲突。

        Args: session, instance_id, parent_id, browse_name, node_class,
            exclude_id。
        """
        if await node_crud.has_property_browse_name_conflict(
            session,
            instance_id=instance_id,
            parent_id=parent_id,
            browse_name=browse_name,
            node_class=node_class,
            exclude_id=exclude_id,
        ):
            raise Conflict("同一父节点下属性节点的浏览名不能与同级节点重复")

    @staticmethod
    async def _require_instance(
        session: AsyncSession,
        instance_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> Instance:
        """获取指定实例记录，不存在时抛出异常。

        Args: session, instance_id, should_lock。
        """
        row = await instance_crud.get(
            session, instance_id, should_lock=should_lock
        )
        if row is None:
            raise InstanceNotFound("实例不存在")
        return row

    @staticmethod
    async def _require_node(
        session: AsyncSession, instance_id: uuid.UUID, node_id: uuid.UUID
    ) -> Node:
        """获取归属指定实例的节点记录，不存在时抛出异常。

        Args: session, instance_id, node_id。
        """
        row = await node_crud.get(session, node_id)
        if row is None or row.instance_id != instance_id:
            raise NodeNotFound("节点不存在于该实例")
        return row


async def reconcile_node_state(
    session: AsyncSession, instance: Instance, running: RunningInstance | None
) -> None:
    """核对实例已保存节点与运行态地址空间是否一致。

    Args: session, instance, running。
    """
    if running is None:
        return
    await session.flush()
    nodes = await node_crud.list_of_instance(session, instance.id)
    instance.has_pending_restart = not running.matches_nodes(
        definitions_of(list(nodes))
    )


def _apply_node_update(row: Node, payload: NodeUpdateIn) -> frozenset[str]:
    """校验并应用节点更新字段，返回实际变更字段名。Args: row, payload。"""
    previous_initial = unwrap_value(row.initial_value)
    initial = payload.initial_value
    validate_initial_value(
        previous_initial if initial is None else initial,
        payload.data_type or row.data_type,
        row.node_class,
    )
    changed: set[str] = set()
    if initial is not None and (
        initial != previous_initial
        or type(initial) is not type(previous_initial)
    ):
        row.initial_value = wrap_value(initial)
        flag_modified(row, "initial_value")
        changed.add("initial_value")
    fields = payload.model_dump(
        exclude_unset=True, exclude={"initial_value", "description"}
    )
    for name, value in fields.items():
        if value is not None and getattr(row, name) != value:
            setattr(row, name, value)
            changed.add(name)
    if (
        "description" in payload.model_fields_set
        and row.description != payload.description
    ):
        row.description = payload.description
        changed.add("description")
    return frozenset(changed)


def _validate_node_create(payload: NodeCreateIn) -> None:
    """校验节点创建请求的类别、标识与初值。Args: payload。"""
    if payload.node_class == NODE_CLASS_METHOD:
        raise ValidationFailed(
            "方法节点需要绑定服务端回调，本服务不提供可绑定的用户代码，"
            "因此不支持 node_class=method"
        )
    format_node_id(payload.identifier, payload.identifier_kind)
    validate_initial_value(
        payload.initial_value, payload.data_type, payload.node_class
    )


class NodeRuntimeSync:
    """负责将节点变更同步至运行中的实例地址空间。"""

    def __init__(
        self, *, database: Database, supervisor: InstanceSupervisor
    ) -> None:
        """初始化节点运行态同步器。Args: database, supervisor。"""
        self._database = database
        self._supervisor = supervisor

    async def activate(
        self,
        instance_id: uuid.UUID,
        node_id: uuid.UUID,
        definition: NodeDefinition,
    ) -> None:
        """将新增节点同步至运行态地址空间。

        Args: instance_id, node_id, definition。
        """
        running = self._supervisor.find(instance_id)
        if running is None:
            return
        try:
            await running.add_node(definition)
        except Exception:
            await self.discard(node_id)
            raise

    async def discard(self, node_id: uuid.UUID) -> None:
        """移除未能同步至运行态的节点记录。Args: node_id。"""
        try:
            async with self._database.session() as session:
                row = await node_crud.get(session, node_id)
                if row is not None:
                    await node_crud.delete(session, row)
                    await instance_crud.touch_address_space(
                        session, row.instance_id
                    )
        except Exception as error:
            _logger.error(
                "opcua_node_compensation_failed",
                "热加节点失败后未能回滚落库，重启后该节点会出现",
                node_id=str(node_id),
                reason=type(error).__name__,
            )

    async def deactivate(self, instance_id: uuid.UUID, identifier: str) -> bool:
        """将节点从运行态地址空间中移除。Args: instance_id, identifier。"""
        running = self._supervisor.find(instance_id)
        if running is None:
            return True
        try:
            await running.remove_node(identifier)
        except NodeNotFound:
            _logger.warning(
                "opcua_node_absent_in_runtime",
                "库里有而地址空间没有，按已删除继续",
                instance_id=str(instance_id),
                identifier=identifier,
            )
            return True
        except Exception as error:
            _logger.warning(
                "opcua_node_deactivate_degraded",
                "热删节点失败，已转待重启生效",
                instance_id=str(instance_id),
                identifier=identifier,
                reason=type(error).__name__,
            )
            await self._flag_restart(instance_id)
            return False
        return True

    async def rewrite_access(
        self, instance_id: uuid.UUID, identifier: str, *, is_writable: bool
    ) -> bool:
        """同步更新运行态节点的可写访问权限。

        Args: instance_id, identifier, is_writable。
        """
        running = self._supervisor.find(instance_id)
        if running is None:
            return True
        try:
            await running.set_node_writable(identifier, is_writable=is_writable)
        except Exception as error:
            _logger.warning(
                "opcua_access_rewrite_degraded",
                "热改可写位失败，已转待重启生效",
                instance_id=str(instance_id),
                identifier=identifier,
                reason=type(error).__name__,
            )
            await self._flag_restart(instance_id)
            return False
        return True

    async def _flag_restart(self, instance_id: uuid.UUID) -> None:
        """将指定实例标记为存在待重启生效变更。Args: instance_id。"""
        async with self._database.session() as session:
            row = await instance_crud.get(session, instance_id)
            if row is not None:
                row.has_pending_restart = True
