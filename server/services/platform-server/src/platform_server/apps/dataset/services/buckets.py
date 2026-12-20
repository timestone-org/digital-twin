"""提供台账时间桶起点计算、分桶表达式与采集行标识生成能力。"""

import uuid
from datetime import datetime, timedelta

from lib.utils.timeutils import to_utc
from platform_server.apps.dataset.services.bucket_grid import (
    BUCKET_ORIGIN as WALL_ORIGIN,
)
from platform_server.apps.dataset.services.bucket_grid import BucketGrid

BUCKET_ORIGIN = WALL_ORIGIN  # 墙钟桶网格原点

# 采集行标识派生命名空间
ROW_NAMESPACE = uuid.uuid5(
    uuid.NAMESPACE_URL, "https://digitaltwin.local/dataset/collect"
)
COLLECT_SOURCE = "collect"  # 采集行来源标识


def bucket_interval(interval_ms: int) -> timedelta:
    """将台账周期毫秒数转换为时间间隔对象。

    Args: interval_ms。
    """
    return timedelta(milliseconds=interval_ms)


def build_bucket_expression() -> str:
    """返回用于按业务时区分桶的 SQL 表达式。"""
    return (
        "time_bucket(CAST(:bucket_width AS interval),"
        " ts AT TIME ZONE :bucket_timezone) AT TIME ZONE :bucket_timezone"
    )


def bucket_start(
    moment: datetime, *, interval: timedelta, timezone: str
) -> datetime:
    """计算指定时刻所属的时间桶身份。

    Args: moment, interval, timezone。
    """
    return BucketGrid(interval, timezone).align(moment)


def shift_bucket(
    bucket: datetime, *, steps: int, interval: timedelta, timezone: str
) -> datetime:
    """在可达桶序列中前后移动指定步数。

    Args: bucket, steps, interval, timezone。
    """
    return BucketGrid(interval, timezone).shift(bucket, steps)


def resume_bucket(
    watermark: datetime, *, interval: timedelta, timezone: str
) -> datetime:
    """将持久化水位映射到当前网格上的有效桶身份。

    Args: watermark, interval, timezone。
    """
    return BucketGrid(interval, timezone).resume(watermark)


def bucket_sequence(
    first: datetime, last: datetime, *, interval: timedelta, timezone: str
) -> tuple[datetime, ...]:
    """返回闭区间内的升序可达桶身份序列。

    Args: first, last, interval, timezone。
    """
    return BucketGrid(interval, timezone).sequence(first, last)


def last_closed_bucket(
    now: datetime, *, interval: timedelta, timezone: str
) -> datetime:
    """获取指定时刻之前的最后一个已关闭桶身份。

    Args: now, interval, timezone。
    """
    return BucketGrid(interval, timezone).last_closed(now)


def collected_row_id(table_id: uuid.UUID, bucket: datetime) -> uuid.UUID:
    """根据台账标识与桶身份生成稳定的采集行标识。

    Args: table_id, bucket。
    """
    stamp = to_utc(bucket).isoformat()
    return uuid.uuid5(ROW_NAMESPACE, f"{table_id}|{stamp}|{COLLECT_SOURCE}")
