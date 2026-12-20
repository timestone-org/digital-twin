"""定义协议无关的采集计划线形（ADR-0001、ADR-0011）。"""

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from collectwire.datatypes import DataType

READ_MODE_SUBSCRIBE = "subscribe"  # 订阅读取模式
READ_MODE_POLL = "poll"  # 轮询读取模式
READ_MODES = (READ_MODE_SUBSCRIBE, READ_MODE_POLL)  # 支持的读取模式
MIN_SAMPLING_INTERVAL_MS = 50  # 最小采样周期（毫秒）
_WIRE = ConfigDict(frozen=True, extra="ignore")  # 线形模型通用配置


class PlanPoint(BaseModel):
    """描述采集计划中的单个点位配置。"""

    model_config = _WIRE

    point_code: str = Field(min_length=1)
    address: str = Field(min_length=1)
    data_type: DataType | None = None
    sampling_interval_ms: int = Field(ge=MIN_SAMPLING_INTERVAL_MS)
    archive_enabled: bool = True
    deadband: float = Field(default=0.0, ge=0)
    archive_max_interval_ms: int = Field(default=0, ge=0)


class PlanSource(BaseModel):
    """描述采集计划中的单个数据源配置。"""

    model_config = _WIRE

    source_id: UUID
    code: str = Field(min_length=1)
    protocol: str = Field(min_length=1)
    endpoint: str = Field(min_length=1)
    read_mode: str = READ_MODE_SUBSCRIBE
    poll_interval_ms: int = Field(default=1000, ge=MIN_SAMPLING_INTERVAL_MS)
    options: dict[str, str] = Field(default_factory=dict[str, str])
    username: str | None = None
    password: str | None = Field(default=None, repr=False)
    points: tuple[PlanPoint, ...] = ()


class CollectPlan(BaseModel):
    """描述一次全量下发的采集计划及稀疏运行参数覆盖（ADR-0001）。"""

    model_config = _WIRE

    version: str = Field(min_length=1)
    sources: tuple[PlanSource, ...] = ()
    params: dict[str, dict[str, bool | int | float]] = Field(
        default_factory=dict[str, dict[str, bool | int | float]]
    )

    def source_ids(self) -> frozenset[UUID]:
        """返回计划中全部数据源的标识集合。"""
        return frozenset(source.source_id for source in self.sources)
