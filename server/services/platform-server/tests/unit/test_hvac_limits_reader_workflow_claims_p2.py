"""HVAC 达标范围精度、外库大小写兼容、双用途工作流与额外发布租约测试。"""

import uuid
from collections import Counter
from collections.abc import AsyncGenerator, Mapping, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from platform_server.apps.hvac.errors import ModelConfigInvalid
from platform_server.apps.hvac.models import AcModel, AcModelPublication
from platform_server.apps.hvac.schemas.ac_data import (
    MetricLimitIn,
    MetricLimitsPutIn,
    TimeWindow,
)
from platform_server.apps.hvac.schemas.ac_model import AcModelCreateIn
from platform_server.apps.hvac.schemas.ac_observed_publication import (
    ObservedNode,
    ObservedRoom,
)
from platform_server.apps.hvac.services import (
    ac_data_service,
)
from platform_server.apps.hvac.services import (
    ac_observed_publication as observed,
)
from platform_server.apps.hvac.services import (
    ac_workflow_adoption as adoption,
)
from platform_server.apps.hvac.services.ac_publication_service import (
    PublicationView,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.opcua import OpcuaCallFailed
from unit.opcua_fakes import FakeNodeWriter


@pytest.mark.parametrize(
    "bad_value",
    ["1000000", "-1000000", "1e100", "999999.999", "20.1234"],
)
def test_metric_limit_schema_rejects_overflow_and_extra_decimals(
    bad_value: str,
) -> None:
    """验证指标上下限校验拒绝越界及超小数位输入。Args: bad_value。"""
    raw = (
        '{"items":[{"metric":"workshop_temp_avg","lower_limit":"'
        + bad_value
        + '"}]}'
    )
    with pytest.raises(ValidationError, match="最多六位整数、两位小数"):
        MetricLimitsPutIn.model_validate_json(raw)


async def test_metric_limit_service_accepts_bounds_and_rejects_raw_overflow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证指标上下限服务接受边界值并拒绝越界输入。Args: monkeypatch。"""
    unit_id = uuid.uuid4()
    valid = MetricLimitsPutIn.model_validate(
        {
            "items": [
                {
                    "metric": "workshop_temp_avg",
                    "lower_limit": "-999999.99",
                    "upper_limit": "999999.99",
                }
            ]
        }
    )
    assert valid.items[0].lower_limit == Decimal("-999999.99")
    assert valid.items[0].upper_limit == Decimal("999999.99")

    monkeypatch.setattr(ac_data_service, "lock_unit", AsyncMock())
    raw_bad = MetricLimitIn.model_construct(
        metric="workshop_temp_avg",
        lower_limit=Decimal("1000000"),
        upper_limit=None,
    )
    payload = MetricLimitsPutIn.model_construct(items=[raw_bad])
    async with AsyncSession() as session:
        with pytest.raises(ValidationFailed, match="最多六位整数、两位小数"):
            await ac_data_service.replace_metric_limits(
                session, ac_unit_id=unit_id, payload=payload
            )


class _MixedCaseSqlSource:
    """返回混合大小写列名的只读外库测试桩。"""

    def __init__(self, rows: list[dict[str, object]]) -> None:
        """初始化测试桩并保存预设行数据。Args: rows。"""
        self._rows = rows

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """返回预设查询结果列表。Args: sql, params。"""
        del sql, params
        return list(self._rows)

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """返回预设列定义映射。Args: object_names。"""
        return {name: {"device_id": "nvarchar"} for name in object_names}


async def test_source_reader_handles_mixed_case_columns_and_captions() -> None:
    """验证外库读取器兼容混合大小写列名与说明字段。"""
    source = _MixedCaseSqlSource(
        rows=[
            {
                "Ct": datetime.fromisoformat("2026-06-01T08:00:00"),
                "Workshop_Temp_Avg": 24.5,
                "FAN_FREQUENCY": 50.0,
            }
        ]
    )
    reader = AcSourceReader(source=source, timezone="Asia/Shanghai")
    start = datetime(2026, 6, 1, 0, 0, tzinfo=UTC)
    rows = await reader.fetch_samples(
        source_object="KT_01",
        columns=["workshop_temp_avg", "fan_frequency"],
        window=TimeWindow(start=start, end=start + timedelta(hours=1)),
        row_limit=10,
    )
    assert len(rows) == 1
    assert rows[0].ts == datetime(2026, 6, 1, 0, 0, tzinfo=UTC)
    assert rows[0].values == {
        "workshop_temp_avg": 24.5,
        "fan_frequency": 50.0,
    }

    caption_reader = AcSourceReader(
        source=_MixedCaseSqlSource(
            rows=[{"DEVICE_ID": "K01 ", "caption": " 东区一号\r"}]
        ),
        timezone="Asia/Shanghai",
    )
    assert await caption_reader.list_captions() == {"K01": "东区一号"}


async def test_both_mode_rejects_identical_startup_and_shutdown_versions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证双向模式拒绝复用同一工作流版本。Args: monkeypatch。"""
    version_id = uuid.uuid4()
    room_id = uuid.uuid4()
    with pytest.raises(ValidationError, match="不能采用同一个工作流版本"):
        AcModelCreateIn(
            room_id=room_id,
            name="both-model",
            prediction_mode="both",
            serving_sets=[["AC-1"]],
            startup_workflow_version_id=version_id,
            shutdown_workflow_version_id=version_id,
        )

    bypassed = AcModelCreateIn.model_construct(
        room_id=room_id,
        name="both-model",
        prediction_mode="both",
        serving_sets=[["AC-1"]],
        startup_workflow_version_id=version_id,
        shutdown_workflow_version_id=version_id,
    )
    model = AcModel(id=uuid.uuid4(), room_id=room_id, created_by="tester")
    monkeypatch.setattr(
        adoption, "load_configuration", AsyncMock(return_value=object())
    )
    monkeypatch.setattr(
        adoption,
        "adopt_version",
        AsyncMock(
            return_value=MagicMock(
                kind="hvac_startup", model_version_id=version_id
            )
        ),
    )
    async with AsyncSession() as session:
        with pytest.raises(ModelConfigInvalid, match="用途不一致"):
            await adoption.apply_versions(
                session, model, bypassed, "Asia/Shanghai"
            )


def _observed_setup(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[
    ObservedRoom,
    observed.ObservedPublisher,
    FakeNodeWriter,
    AsyncMock,
    list[uuid.UUID],
]:
    """装配观测发布器单元测试依赖并返回句柄。Args: monkeypatch。"""
    spec = ObservedRoom(
        name="房间",
        model=uuid.uuid4(),
        instance=uuid.uuid4(),
        room=uuid.uuid4(),
        nodes=tuple(
            ObservedNode(id=uuid.uuid4(), group=group, identifier=group)
            for group in ("A", "B")
        ),
    )
    session = AsyncMock()

    @asynccontextmanager
    async def transaction() -> AsyncGenerator[AsyncSession]:
        """提供模拟异步会话上下文。"""
        yield session

    database = MagicMock()
    database.session = transaction
    session.get.return_value = AcModel(id=spec.model)
    publication = AcModelPublication(
        is_enabled=True, opcua_instance_id=spec.instance
    )
    view = PublicationView(publication, [], ("A",), spec.room)
    monkeypatch.setattr(observed, "get_view", AsyncMock(return_value=view))
    nodes = FakeNodeWriter()
    publisher = observed.ObservedPublisher(
        database, MagicMock(timezone="UTC"), nodes, MagicMock()
    )
    monkeypatch.setattr(
        publisher.coverage,
        "counts",
        AsyncMock(return_value=Counter({"A": 60, "B": 30})),
    )
    monkeypatch.setattr(
        observed.ac_model_crud,
        "lock",
        AsyncMock(return_value=session.get.return_value),
    )
    claim_ids = [uuid.uuid4()]
    monkeypatch.setattr(
        observed.ac_model_set_binding_crud,
        "claim",
        AsyncMock(return_value={spec.nodes[1].id: claim_ids[0]}),
    )
    release_mock = AsyncMock()
    monkeypatch.setattr(
        observed.ac_model_set_binding_crud, "release", release_mock
    )
    monkeypatch.setattr(
        observed,
        "read_live",
        AsyncMock(side_effect=ModelConfigInvalid("no readings")),
    )
    return spec, publisher, nodes, release_mock, claim_ids


async def test_observed_publisher_releases_claims_on_opcua_failure_and_partial(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证写入部分失败或不可达时释放占用的租约。Args: monkeypatch。"""
    spec, publisher, nodes, release_mock, claim_ids = _observed_setup(
        monkeypatch
    )
    nodes.write_errors[spec.nodes[1].id] = "offline"
    with pytest.raises(OpcuaCallFailed):
        await publisher.publish_room(spec)
    assert release_mock.await_count == 1
    assert release_mock.await_args is not None
    assert release_mock.await_args.args[1] == claim_ids

    release_mock.reset_mock()
    monkeypatch.setattr(
        nodes, "write", AsyncMock(side_effect=OpcuaCallFailed("unreachable"))
    )
    with pytest.raises(OpcuaCallFailed):
        await publisher.publish_room(spec)
    assert release_mock.await_count == 1
    assert release_mock.await_args is not None
    assert release_mock.await_args.args[1] == claim_ids


async def test_observed_publisher_keeps_claim_on_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证写入超时时保留占用的租约不予释放。Args: monkeypatch。"""
    spec, publisher, nodes, release_mock, _claim_ids = _observed_setup(
        monkeypatch
    )
    monkeypatch.setattr(nodes, "write", AsyncMock(side_effect=TimeoutError()))
    with pytest.raises(TimeoutError):
        await publisher.publish_room(spec)
    release_mock.assert_not_awaited()
