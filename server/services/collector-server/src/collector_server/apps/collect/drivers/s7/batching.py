"""将同区域/同 DB 的 S7 点位合并为受单次读取上限约束的只读批次。"""

from dataclasses import dataclass

from collector_server.apps.collect.drivers.s7.address import (
    S7AddressInvalid,
    S7Point,
)
from collectwire.s7 import S7ProtocolArea


@dataclass(frozen=True)
class ReadBatch:
    """一次 S7 读请求及其覆盖的点位集合。"""

    area: S7ProtocolArea
    db_number: int
    offset: int
    size: int
    points: tuple[S7Point, ...]


def build_batches(
    points: list[S7Point],
    *,
    max_bytes: int,
    max_gap_bytes: int = 0,
) -> tuple[ReadBatch, ...]:
    """合并同一区域/DB 内相邻、重叠或间隙不超限的点位。

    Args: points, max_bytes, max_gap_bytes。
    """
    ordered = sorted(
        points,
        key=lambda item: (
            item.protocol_area,
            item.protocol_db_number,
            item.byte_offset,
            item.bit_offset or 0,
        ),
    )
    batches: list[ReadBatch] = []
    current: list[S7Point] = []
    end = 0
    for point in ordered:
        if point.byte_size > max_bytes:
            raise S7AddressInvalid("点位字节宽度超过单次 PDU 读取上限")
        point_end = point.byte_offset + point.byte_size
        if current and _fits(
            current[0],
            point,
            end,
            max_bytes=max_bytes,
            max_gap_bytes=max_gap_bytes,
        ):
            current.append(point)
            end = max(end, point_end)
            continue
        if current:
            batches.append(_batch(current, end))
        current = [point]
        end = point_end
    if current:
        batches.append(_batch(current, end))
    return tuple(batches)


def _fits(
    first: S7Point,
    point: S7Point,
    end: int,
    *,
    max_bytes: int,
    max_gap_bytes: int,
) -> bool:
    """判断点位能否并入当前批次而不超过间隙与字节上限。

    Args: first, point, end, max_bytes, max_gap_bytes。
    """
    return (
        first.protocol_area == point.protocol_area
        and first.protocol_db_number == point.protocol_db_number
        and point.byte_offset <= end + max_gap_bytes
        and max(end, point.byte_offset + point.byte_size) - first.byte_offset
        <= max_bytes
    )


def _batch(points: list[S7Point], end: int) -> ReadBatch:
    """根据点位列表与结束字节偏移构建只读批次。

    Args: points, end。
    """
    first = points[0]
    return ReadBatch(
        area=first.protocol_area,
        db_number=first.protocol_db_number,
        offset=first.byte_offset,
        size=end - first.byte_offset,
        points=tuple(points),
    )
