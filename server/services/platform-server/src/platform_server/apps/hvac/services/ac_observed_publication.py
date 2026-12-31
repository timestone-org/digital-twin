"""按现用房间模型发布有观测证据的额外组合 P50。"""

import asyncio
from collections import Counter
from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import text

from lib.db import dialect_name_of
from lib.errors import AppError
from lib.utils.ids import uuid7
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    ac_model_set_binding_crud,
)
from platform_server.apps.hvac.models import AcModel, AcModelSetBinding
from platform_server.apps.hvac.publications import NO_PREDICTION
from platform_server.apps.hvac.schemas import PredictIn
from platform_server.apps.hvac.schemas.ac_observed_publication import (
    ObservedNode,
    ObservedReceipt,
    ObservedRoom,
)
from platform_server.apps.hvac.services.ac_live_readings import read_live
from platform_server.apps.hvac.services.ac_model_predictor import (
    predict_with_workflow,
)
from platform_server.apps.hvac.services.ac_observed_coverage import (
    ObservedCoverage,
)
from platform_server.apps.hvac.services.ac_publication_service import (
    PublicationView,
    get_view,
)
from platform_server.apps.hvac.services.ac_publish_service import (
    live_conditions,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.opcua import NodeWrite, NodeWriter, OpcuaCallFailed


def _extra_nodes(
    view: PublicationView, spec: ObservedRoom
) -> tuple[ObservedNode, ...]:
    """正式点位及服务组合由房间推荐发布器独占。Args: view, spec。"""
    if (
        view.room_id != spec.room
        or not view.publication.is_enabled
        or view.publication.opcua_instance_id != spec.instance
    ):
        return ()
    reserved = {row.node_id for row in view.bindings}
    if view.shutdown_binding:
        reserved.add(view.shutdown_binding.node_id)
    return tuple(
        n
        for n in spec.nodes
        if n.group not in view.serving_keys
        and n.id not in reserved
        and n.id != view.publication.recommendation_node_id
    )


# 额外组合发布所需的最少观测事件
MIN_SAMPLES = 30


@dataclass
class _Forecast:
    """单轮额外组合预测的结果与错误状态。"""

    minutes: dict[str, float] = field(default_factory=dict[str, float])
    as_of: str | None = None
    error: str | None = None


@dataclass
class ObservedPublisher:
    """按房间模型发布有观测证据的额外组合预测点位。"""

    database: Sessions
    reader: AcSourceReader
    nodes: NodeWriter
    inference: WorkflowInference
    coverage: ObservedCoverage = field(
        default_factory=ObservedCoverage, init=False
    )

    async def publish_room(self, spec: ObservedRoom) -> ObservedReceipt:
        """发布一个房间中独立映射的额外点位。Args: spec。"""
        forecast = _Forecast()
        async with self.database.session() as session:
            if dialect_name_of(session) == "postgresql":
                await session.execute(
                    text(
                        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, "
                        "READ ONLY"
                    )
                )
            targets = _extra_nodes(await get_view(session, spec.model), spec)
            if not targets:
                return ObservedReceipt(
                    spec.name, str(spec.model), is_paused=True
                )
            model = await session.get(AcModel, spec.model)
            if model is None:
                raise TrainingRejected("房间预测模型不存在")
            try:
                counts = await self.coverage.counts(
                    session, model, self.reader.timezone
                )
            except (TrainingRejected, AppError) as error:
                counts = Counter[str]()
                forecast.error = type(error).__name__
        if not forecast.error:
            try:
                await self._predict(spec, targets, counts, forecast)
            except AppError as error:
                forecast.error = type(error).__name__
        return await self._publish_available(spec, targets, forecast)

    async def _publish_available(
        self,
        spec: ObservedRoom,
        targets: tuple[ObservedNode, ...],
        forecast: _Forecast,
    ) -> ObservedReceipt:
        """占用目标点位并写入本轮可发布的预测结果。

        Args: spec, targets, forecast。
        """
        claims: dict[UUID, UUID] = {}
        should_release = False
        try:
            async with asyncio.timeout(15):
                claims = await self._claim(spec, targets)
                allowed = tuple(n for n in targets if n.id in claims)
                if not allowed:
                    return ObservedReceipt(
                        spec.name,
                        str(spec.model),
                        error="point_reserved",
                        is_paused=True,
                    )
                if len(allowed) != len(targets):
                    forecast.error = "point_reserved"
                receipt = await self._write(spec, allowed, forecast)
                should_release = True
                return receipt
        except OpcuaCallFailed:
            should_release = True
            raise
        finally:
            if claims and should_release:
                async with self.database.session() as session:
                    await ac_model_set_binding_crud.release(
                        session, list(claims.values())
                    )

    async def _claim(
        self, spec: ObservedRoom, targets: tuple[ObservedNode, ...]
    ) -> dict[UUID, UUID]:
        """核对并占用本轮允许写入的额外点位。Args: spec, targets。"""
        async with self.database.session() as session:
            if await ac_model_crud.lock(session, spec.model) is None:
                return {}
            current = _extra_nodes(await get_view(session, spec.model), spec)
            return await ac_model_set_binding_crud.claim(
                session,
                [
                    AcModelSetBinding(
                        model_id=spec.model,
                        opcua_instance_id=spec.instance,
                        node_id=n.id,
                        identifier=n.identifier,
                        set_key=f"observed:{uuid7()}",
                    )
                    for n in current
                    if n in targets
                ],
            )

    async def _write(
        self,
        spec: ObservedRoom,
        targets: tuple[ObservedNode, ...],
        forecast: _Forecast,
    ) -> ObservedReceipt:
        """核对这一轮全部额外点位的写入回执。Args: spec, targets, forecast。"""
        values = {
            n.group: forecast.minutes.get(n.group, NO_PREDICTION)
            for n in targets
        }
        items = [NodeWrite(id=n.id, value=values[n.group]) for n in targets]
        result = await self.nodes.write(
            instance_id=spec.instance,
            items=items,
            idempotency_key=f"hvac-observed-{uuid7()}",
        )
        if len(result) != len(items) or {
            r.id for r in result if r.is_written
        } != {n.id for n in targets}:
            raise OpcuaCallFailed("额外组合点位写入不完整")
        return ObservedReceipt(
            spec.name,
            str(spec.model),
            values,
            sum(n.group in forecast.minutes for n in targets),
            len(result),
            forecast.error,
            forecast.as_of,
        )

    async def _predict(
        self,
        spec: ObservedRoom,
        targets: tuple[ObservedNode, ...],
        counts: Counter[str],
        forecast: _Forecast,
    ) -> None:
        """基于实时读数计算各额外目标组合的预测时长。

        Args: spec, targets, counts, forecast。
        """
        live = await read_live(self.database, self.reader, room_id=spec.room)
        conditions = live_conditions(live)
        if conditions is None or any(
            u.readings.workshop_temp_avg is None
            or u.readings.workshop_humidity_avg is None
            for u in live.units
        ):
            forecast.error = "missing_readings"
            return
        forecast.as_of = (conditions.at or live.as_of).isoformat()
        for target in targets:
            if counts[target.group] < MIN_SAMPLES:
                continue
            query = PredictIn(
                running_set=target.group.split("+"),
                readings=conditions.readings,
                at=conditions.at,
                idle_minutes=conditions.idle_minutes,
            )
            try:
                prediction = await predict_with_workflow(
                    self.database,
                    spec.model,
                    query,
                    timezone=self.reader.timezone,
                    inference=self.inference,
                )
            except AppError as error:
                forecast.error = type(error).__name__
            else:
                if (
                    prediction.training_coverage is None
                    or prediction.training_coverage >= MIN_SAMPLES
                ):
                    forecast.minutes[target.group] = prediction.p50
