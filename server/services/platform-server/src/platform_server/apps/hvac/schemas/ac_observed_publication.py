"""部署提供的额外组合映射及每轮发布回执。"""

from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID

from pydantic import BaseModel, Field, TypeAdapter, field_validator

from platform_server.apps.hvac.modeling.evaluation import set_key


class ObservedNode(BaseModel, frozen=True):
    """表示单个额外组合对应的发布点位映射。"""

    id: UUID
    group: str
    identifier: str = Field(min_length=1)

    @field_validator("group")
    @classmethod
    def canonical_group(cls, value: str) -> str:
        """校验与样本统计共用的组合键。Args: value。"""
        members = value.split("+")
        if (
            any(not s or s.strip() != s for s in members)
            or set_key(sorted(set(members))) != value
        ):
            raise ValueError("额外组合须为不重复、已排序的空调序号")
        return value


class ObservedRoom(BaseModel, frozen=True):
    """表示单个房间的额外组合发布点位配置。"""

    name: str = Field(min_length=1)
    room: UUID
    model: UUID
    instance: UUID
    nodes: tuple[ObservedNode, ...] = Field(min_length=1)


def load_observed_rooms(path: Path) -> tuple[ObservedRoom, ...]:
    """启动时读取并核对部署点位映射。Args: path。"""
    rooms = TypeAdapter(tuple[ObservedRoom, ...]).validate_json(
        path.read_bytes()
    )
    owners = [(s.instance, n.id) for s in rooms for n in s.nodes]
    groups = [(s.room, n.group) for s in rooms for n in s.nodes]
    if (
        not rooms
        or len(set(owners)) != len(owners)
        or len(set(groups)) != len(groups)
    ):
        raise ValueError("额外组合映射为空或含重复点位、组合")
    return rooms


@dataclass(frozen=True)
class ObservedReceipt:
    """表示单个房间的额外组合发布回执。"""

    room: str
    model_id: str
    minutes: dict[str, float] = field(default_factory=dict[str, float])
    predicted: int = 0
    written: int = 0
    error: str | None = None
    as_of: str | None = None
    is_paused: bool = False
