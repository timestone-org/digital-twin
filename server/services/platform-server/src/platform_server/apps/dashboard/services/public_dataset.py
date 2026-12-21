"""提供公开票据限定的台账绑定最新值查询能力。"""

from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from pydantic import JsonValue, TypeAdapter
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from lib.logging import get_logger
from platform_server.apps.dashboard.errors import DashboardNotPublished
from platform_server.apps.dashboard.models import DashboardBinding
from platform_server.apps.dashboard.schemas.share import (
    PublicDatasetLatestItemOut,
    PublicDatasetLatestOut,
)
from platform_server.apps.dashboard.services.share_service import (
    find_by_public_token,
)
from platform_server.apps.dashboard.services.state import load_state
from platform_server.apps.dataset.services import (
    DatasetLatestCache,
    record_read,
)

_logger = get_logger("platform.dashboard.public_dataset")
UNAVAILABLE_MESSAGE = "台账绑定暂不可用"  # 台账不可用默认提示
REFRESH_TOLERANCE_MS = 60_000  # 刷新陈旧容差毫秒数
DATASET_KEY_PARTS = 3  # 台账键标准分段数
DISABLED_DEADLINE = datetime(1970, 1, 1, tzinfo=UTC)  # 禁用态陈旧截止时刻


async def read_public_dataset_latest(
    session: AsyncSession,
    *,
    public_token: str,
    cache: DatasetLatestCache | None = None,
) -> PublicDatasetLatestOut:
    """按公开票据读取本屏台账绑定的最新值。

    Args: session, public_token, cache。
    """
    dashboard = await find_by_public_token(session, public_token)
    if dashboard is None:
        raise DashboardNotPublished("公开链接无效或已被撤回")
    state = await load_state(session, dashboard.id)
    groups: dict[str, list[tuple[str, str]]] = defaultdict(list)
    found: dict[str, PublicDatasetLatestItemOut] = {}
    for key in _dataset_keys(state.bindings):
        parts = key.split(":")
        if (
            len(parts) != DATASET_KEY_PARTS
            or parts[0] != "ds"
            or not all(parts[1:])
        ):
            found[key] = _failure(key)
        else:
            groups[parts[1]].append((key, parts[2]))
    for code, wanted in sorted(groups.items()):
        for item in await _read_table(
            session, code=code, wanted=wanted, cache=cache
        ):
            found[item.dataset_key] = item
    return PublicDatasetLatestOut(items=[found[key] for key in sorted(found)])


def _dataset_keys(bindings: Sequence[DashboardBinding]) -> list[str]:
    """提取本屏台账绑定的唯一键列表。Args: bindings。"""
    keys: set[str] = set()
    for binding in bindings:
        if binding.source_kind != "dataset":
            continue
        key = (binding.detail_json or {}).get("dataset_key")
        if isinstance(key, str) and key:
            keys.add(key)
    return sorted(keys)


async def _read_table(
    session: AsyncSession,
    *,
    code: str,
    wanted: list[tuple[str, str]],
    cache: DatasetLatestCache | None = None,
) -> list[PublicDatasetLatestItemOut]:
    """读取单张台账表的目标列最新值并隔离单表故障。

    Args: session, code, wanted, cache。
    """
    try:
        async with session.begin_nested():
            latest = await record_read.read_latest_by_code(
                session, code=code, cache=cache
            )
            return [
                _value_of(key, column=column, latest=latest)
                for key, column in wanted
            ]
    except (AppError, SQLAlchemyError, ValueError, TypeError) as error:
        _logger.warning(
            "public_dataset_latest_unavailable",
            "公开大屏的一组台账绑定暂不可用",
            error_type=type(error).__name__,
        )
        return [_failure(key) for key, _column in wanted]


def _value_of(
    key: str, *, column: str, latest: record_read.LatestByCode | None
) -> PublicDatasetLatestItemOut:
    """将台账最新记录的指定列投影为公开响应条目。Args: key, column, latest。"""
    if latest is None or column not in latest.column_keys:
        return _failure(key)
    if latest.ts is None:
        return PublicDatasetLatestItemOut(dataset_key=key, status="ok")
    raw_value = latest.values.get(column)
    value = (
        None
        if raw_value is None
        else TypeAdapter[JsonValue](JsonValue).validate_python(raw_value)
    )
    return PublicDatasetLatestItemOut(
        dataset_key=key,
        status="ok",
        value=value,
        ts=latest.ts,
        stale_at=_stale_at(latest),
    )


def _stale_at(latest: record_read.LatestByCode) -> datetime | None:
    """计算台账最新值的陈旧判定截止时刻。Args: latest。"""
    if latest.ts is None or latest.collect_mode != "aggregate":
        return None
    if not latest.is_enabled:
        return DISABLED_DEADLINE
    return latest.ts + timedelta(
        milliseconds=latest.collect_interval_ms * 2 + REFRESH_TOLERANCE_MS
    )


def _failure(key: str) -> PublicDatasetLatestItemOut:
    """构造表示台账绑定暂不可用的失败条目。

    Args: key。
    """
    return PublicDatasetLatestItemOut(
        dataset_key=key, status="error", message=UNAVAILABLE_MESSAGE
    )
