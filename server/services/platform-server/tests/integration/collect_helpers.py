"""提供采集面集成用例共用的建源、建点与响应解析辅助函数。"""

from typing import Any

import httpx

SOURCES = "/api/v1/platform/collect-sources"  # 采集源接口路径
POINTS = "/api/v1/platform/collect-points"  # 采集点位接口路径
HISTORIES = "/api/v1/platform/point-histories"  # 点位历史接口路径
PLAN = "/internal/v1/platform/collect-plan"  # 内部采集计划接口路径


def envelope(response: httpx.Response) -> dict[str, Any]:
    """读取响应信封内容。Args: response。"""
    body: dict[str, Any] = response.json()
    return body


def payload(response: httpx.Response) -> dict[str, Any]:
    """提取响应信封中的 `data` 字段。Args: response。"""
    data: dict[str, Any] = envelope(response)["data"]
    return data


def source_body(**overrides: Any) -> dict[str, Any]:
    """构造合法的数据源请求体。Args: overrides。"""
    body: dict[str, Any] = {
        "name": "一号线 PLC",
        "code": "line-1",
        "protocol": "opcua",
        "endpoint": "opc.tcp://10.0.0.9:4840",
        "read_mode": "subscribe",
        "poll_interval_ms": 1000,
        "is_enabled": True,
    }
    body.update(overrides)
    return body


def point_item(code: str = "outlet_temp", **overrides: Any) -> dict[str, Any]:
    """构造合法的点位创建项。Args: code, overrides。"""
    item: dict[str, Any] = {
        "code": code,
        "name": "出口温度",
        "address": f"ns=2;s={code}",
        "data_type": "float",
        "unit": "℃",
        "sampling_interval_ms": 1000,
    }
    item.update(overrides)
    return item


async def create_source(
    client: httpx.AsyncClient, **overrides: Any
) -> dict[str, Any]:
    """创建数据源并返回其对外形态。Args: client, overrides。"""
    response = await client.post(SOURCES, json=source_body(**overrides))
    assert response.status_code == 201, response.text
    return payload(response)


async def create_points(
    client: httpx.AsyncClient, source_id: str, *items: dict[str, Any]
) -> dict[str, Any]:
    """为指定数据源批量创建点位。Args: client, source_id, items。"""
    response = await client.post(
        POINTS,
        json={"source_id": source_id, "items": list(items) or [point_item()]},
    )
    assert response.status_code == 201, response.text
    return payload(response)
