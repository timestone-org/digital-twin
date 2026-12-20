"""批量将点位标识解析为包含名称、编码、单位与所属数据源的可读信息。"""

import asyncio
import uuid
from typing import Any, cast

from ai_assistant.upstream import PlatformClient

MAX_KEYS = 50  # 单次最大解析点位数
MAX_IN_FLIGHT = 8  # 上游并发查询上限


async def resolve_points(
    platform: PlatformClient, headers: dict[str, str], given: object
) -> dict[str, Any]:
    """批量解析点位标识并返回已识别与未识别列表。

    Args: platform, headers, given。
    """
    asked = _keys_of(given)
    wanted = asked[:MAX_KEYS]
    found = await _find_all(platform, headers, wanted)
    names = (
        await _source_names(platform, headers) if any(found.values()) else {}
    )
    return {
        "points": [
            _resolved_of(key, row, names)
            for key, row in found.items()
            if row is not None
        ],
        "unknown": [key for key, row in found.items() if row is None],
        "note": _note(len(wanted), len(asked)),
    }


async def _find_all(
    platform: PlatformClient, headers: dict[str, str], keys: list[str]
) -> dict[str, object | None]:
    """按输入顺序批量查询多个点位详情。Args: platform, headers, keys。"""
    found: dict[str, object | None] = {}
    for start in range(0, len(keys), MAX_IN_FLIGHT):
        batch = keys[start : start + MAX_IN_FLIGHT]
        rows = await asyncio.gather(
            *(_find_one(platform, headers, one) for one in batch)
        )
        found.update(zip(batch, rows, strict=True))
    return found


async def _find_one(
    platform: PlatformClient, headers: dict[str, str], node_key: str
) -> object | None:
    """查询单个点位标识对应的点位信息。Args: platform, headers, node_key。"""
    parts = split_node_key(node_key)
    if parts is None:
        return None
    source_id, code = parts
    return await platform.find_point(headers, source_id=source_id, code=code)


def split_node_key(node_key: str) -> tuple[str, str] | None:
    """将点位标识拆分为数据源标识与点位编码。Args: node_key。"""
    source_id, _, code = node_key.partition(":")
    if not code or not _is_uuid(source_id):
        return None
    return source_id, code


def _is_uuid(given: str) -> bool:
    """判断字符串是否为合法 UUID。Args: given。"""
    try:
        uuid.UUID(given)
    except ValueError:
        return False
    return True


async def _source_names(
    platform: PlatformClient, headers: dict[str, str]
) -> dict[str, str]:
    """查询数据源标识到名称的映射。Args: platform, headers。"""
    found: dict[str, str] = {}
    for row in await platform.list_sources(headers):
        body = _as_body(row)
        source_id = body.get("id")
        name = body.get("name")
        if isinstance(source_id, str) and isinstance(name, str):
            found[source_id] = name
    return found


def _resolved_of(
    node_key: str, row: object, names: dict[str, str]
) -> dict[str, Any]:
    """组装单个已解析点位的对外信息。Args: node_key, row, names。"""
    body = _as_body(row)
    return {
        "node_key": node_key,
        "name": body.get("name"),
        "code": body.get("code"),
        "unit": body.get("unit"),
        "data_type": body.get("data_type"),
        "source_name": names.get(str(body.get("source_id") or "")),
    }


def _keys_of(given: object) -> list[str]:
    """提取去空去重且保序的点位标识列表。Args: given。"""
    if not isinstance(given, list):
        return []
    found: list[str] = []
    for one in cast("list[object]", given):
        key = one.strip() if isinstance(one, str) else ""
        if key and key not in found:
            found.append(key)
    return found


def _note(shown: int, asked: int) -> str:
    """生成解析结果的汇总说明。Args: shown, asked。"""
    if asked > shown:
        return (
            f"一次最多认 {MAX_KEYS} 个，你给了 {asked} 个，只认了前 {shown} 个"
            "——余下的分批再问一次"
        )
    if shown == 0:
        return "没给 node_key"
    return f"共 {shown} 个；unknown 里的是库里真的没有的点位，不要当成有"


def _as_body(row: object) -> dict[str, object]:
    """将上游记录收窄为字符串键字典。Args: row。"""
    if not isinstance(row, dict):
        return {}
    return cast("dict[str, object]", row)
